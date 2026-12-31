import { app, ipcMain, dialog, BrowserWindow } from 'electron';
import { tr } from '../utils/i18n';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import { registerCustomDragWav } from './onlineDragExport';
import { getSqlite } from './database';
import { resolveChatCompletionsUrl } from '../../../shared/constants/aiEndpointPolicy';
import { createPinnedLookup, resolveSafeAiEndpoint, type SafeAiEndpoint } from './aiEndpointGuard';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ChatCompletionRequest {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
}

const MAX_AI_RESPONSE_BYTES = 4 * 1024 * 1024;

/** 通过已校验 IP 发起请求（lookup 钉住解析结果），保留原始 hostname 用于 TLS SNI / Host 头 */
function fetchPinned(
  safe: SafeAiEndpoint,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; text: string }> {
  const url = new URL(safe.endpoint);
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port ? Number(url.port) : undefined,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': String(Buffer.byteLength(body, 'utf8')),
          Connection: 'close',
        },
        lookup: createPinnedLookup(safe.pinnedIp, safe.family),
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_AI_RESPONSE_BYTES) {
            req.destroy(new Error(tr('AI 接口响应过大（超过 4 MB）', 'AI response too large (over 4 MB)')));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(tr('AI 接口请求超时', 'AI request timed out'))));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function callOpenAiCompatible(req: ChatCompletionRequest, withJsonMode: boolean): Promise<{ content: string; model: string; latencyMs: number }> {
  // 域名字符串 + DNS 解析结果双重校验，并把连接钉在已校验 IP（防 DNS rebinding / SSRF）
  const safe = await resolveSafeAiEndpoint(req.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (req.apiKey && req.apiKey.trim()) {
    headers.Authorization = `Bearer ${req.apiKey.trim()}`;
  }

  const body: Record<string, unknown> = {
    model: req.model.trim(),
    messages: req.messages.map(m => ({ role: m.role, content: m.content })),
    temperature: typeof req.temperature === 'number' ? req.temperature : 0.3,
    max_tokens: Math.min(8192, Math.max(8, Math.round(req.maxTokens ?? 1600))),
    stream: false,
  };
  if (withJsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const timeoutMs = Math.min(180000, Math.max(5000, Math.round(req.timeoutMs ?? 60000)));
  const start = Date.now();
  const response = await fetchPinned(safe, headers, JSON.stringify(body), timeoutMs);
  const latencyMs = Date.now() - start;
  const text = response.text;

  if (response.status >= 300 && response.status < 400) {
    throw new Error(tr(`AI 接口返回 HTTP ${response.status} 重定向，出于安全考虑不跟随（请直接填写最终接口地址）`, `AI endpoint returned HTTP ${response.status} redirect; not followed for security (enter the final URL directly)`));
  }

  if (!response.ok) {
    let detail = text.slice(0, 400);
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message || parsed?.message || detail;
    } catch { /* keep raw text */ }
    const err = new Error(tr(`AI 接口返回 HTTP ${response.status}：${detail}`, `AI endpoint returned HTTP ${response.status}: ${detail}`)) as Error & { status?: number; rawDetail?: string };
    err.status = response.status;
    err.rawDetail = text;
    throw err;
  }

  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(tr('AI 接口返回了非 JSON 格式的响应', 'AI endpoint returned a non-JSON response'));
  }

  const content: string = data?.choices?.[0]?.message?.content ?? data?.output_text ?? '';
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error(tr('AI 接口未返回有效文本内容（请检查模型名称是否正确）', 'AI endpoint returned no valid text content (check the model name)'));
  }

  return { content, model: data?.model || req.model, latencyMs };
}

function validateChatRequest(payload: unknown): ChatCompletionRequest {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid AI request');
  const p = payload as Record<string, unknown>;
  if (typeof p.baseUrl !== 'string' || p.baseUrl.length > 400) throw new Error('Invalid baseUrl');
  resolveChatCompletionsUrl(p.baseUrl);
  if (p.apiKey != null && (typeof p.apiKey !== 'string' || p.apiKey.length > 512)) throw new Error('Invalid apiKey');
  if (typeof p.model !== 'string' || !p.model.trim() || p.model.length > 200) throw new Error(tr('请填写模型名称（Model）', 'Enter a model name'));
  if (!Array.isArray(p.messages) || p.messages.length === 0 || p.messages.length > 30) throw new Error('Invalid messages');
  let totalChars = 0;
  const messages: ChatMessage[] = p.messages.map((m: any) => {
    if (!m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string') {
      throw new Error('Invalid message item');
    }
    totalChars += m.content.length;
    return { role: m.role, content: m.content };
  });
  if (totalChars > 120000) throw new Error(tr('消息内容过长，请精简后重试', 'Message is too long — shorten it and retry'));

  return {
    baseUrl: p.baseUrl,
    apiKey: (p.apiKey as string) || '',
    model: p.model,
    messages,
    temperature: typeof p.temperature === 'number' && p.temperature >= 0 && p.temperature <= 2 ? p.temperature : 0.3,
    maxTokens: typeof p.maxTokens === 'number' ? p.maxTokens : 1600,
    jsonMode: p.jsonMode === true,
    timeoutMs: typeof p.timeoutMs === 'number' ? p.timeoutMs : 60000,
  };
}

export function registerPitchAiHandlers(): void {
  // Persist user-corrected source musical key for a library sample
  ipcMain.handle(IPC_CHANNELS.PITCH_SET_SAMPLE_KEY, async (_event, data: { id: number; key: string | null }) => {
    try {
      const id = Math.round(Number(data?.id));
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid sample id');
      const key = data?.key == null ? null : String(data.key).slice(0, 24).trim() || null;
      const sqlite = getSqlite();
      sqlite.prepare('UPDATE samples SET key = ? WHERE id = ?').run(key, id);
      try { sqlite.prepare('UPDATE samples_fts SET key = ? WHERE rowid = ?').run(key, id); } catch { /* FTS may not index key */ }
      return { success: true, data: { id, key } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // Register a renderer-rendered pitched WAV into private staging and issue a drag token
  ipcMain.handle(IPC_CHANNELS.PITCH_REGISTER_WAV, async (_event, data: { wavData: unknown; fileName: string }) => {
    try {
      const res = registerCustomDragWav(data?.wavData as any, String(data?.fileName || 'pitched.wav'));
      return { success: true, data: res };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // Save a renderer-rendered pitched WAV to a user-chosen location via native Save As dialog
  ipcMain.handle(IPC_CHANNELS.PITCH_EXPORT_WAV, async (event, data: { wavData: unknown; fileName: string }) => {
    try {
      const res = registerCustomDragWav(data?.wavData as any, String(data?.fileName || 'pitched.wav'));
      const win = BrowserWindow.fromWebContents(event.sender) || undefined;
      const defaultName = res.fileName.replace(/[\\/]/g, '_');
      const saveOpts = {
        title: '导出变调后的采样 WAV',
        defaultPath: path.join(appDownloads(), defaultName),
        filters: [{ name: 'WAV Audio', extensions: ['wav'] }],
      };
      const dialogResult = win ? await dialog.showSaveDialog(win, saveOpts) : await dialog.showSaveDialog(saveOpts);
      if (dialogResult.canceled || !dialogResult.filePath) {
        return { success: true, data: { saved: false } };
      }
      const outPath = dialogResult.filePath.toLowerCase().endsWith('.wav') ? dialogResult.filePath : `${dialogResult.filePath}.wav`;
      fs.copyFileSync(res.filePath, outPath);
      return { success: true, data: { saved: true, filePath: outPath } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  // OpenAI-compatible chat completion proxy (runs in main process: no CORS, supports local Ollama)
  ipcMain.handle(IPC_CHANNELS.AI_CHAT_COMPLETION, async (_event, payload: unknown) => {
    try {
      const req = validateChatRequest(payload);
      try {
        const out = await callOpenAiCompatible(req, req.jsonMode === true);
        return { success: true, data: out };
      } catch (firstErr) {
        // Auto-fallback if provider rejects response_format json_object
        const raw = (firstErr as any)?.rawDetail || (firstErr as Error)?.message || '';
        if (req.jsonMode && (firstErr as any)?.status === 400 && /response_format|json_object/i.test(raw)) {
          const out = await callOpenAiCompatible(req, false);
          return { success: true, data: out };
        }
        throw firstErr;
      }
    } catch (err) {
      const e = err as Error & { code?: string; name?: string };
      const msg = e.name === 'TimeoutError' || e.name === 'AbortError'
        ? 'AI 请求超时，请检查网络连接、接口地址或稍后重试'
        : e.message || tr('AI 请求失败', 'AI request failed');
      return { success: false, error: msg };
    }
  });
}

function appDownloads(): string {
  try {
    // ESM 主进程没有 require；使用顶部已导入的 app（旧实现在这里 require('electron') 必然抛错并被吞掉）
    return app.getPath('downloads');
  } catch {
    return '';
  }
}
