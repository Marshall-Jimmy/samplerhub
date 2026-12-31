/**
 * musicBridge — 渲染端跨窗口联动桥。
 *
 * 支持主窗口（在线采样 Splice / Stacks）与两个独立工具窗口（鼓垫 Pad / 步进音序器 Sequencer）互传指令。
 * 主进程负责离线排队与自动唤起未打开的工具窗口；本模块负责注册接收器（先挂监听再原子 drain）。
 */
import type { GroupRole } from './aiMusicAdvisor';
import { tr } from '../i18n/uiLang';
import type { OnlineSampleItem } from './stacks/stackTypes';
import { ipcClient } from './ipcClient';
import { loadSampleAudioBuffer } from './audio/sampleAudioCache';

export type MusicBridgeTarget = 'main' | 'pad' | 'sequencer';

export type MusicBridgeAction =
  | 'assignSample'
  | 'loadPadPatternToSeq'
  | 'loadSeqPatternToPad'
  | 'importPatternToStacks'
  | 'addSampleToStacks'
  | 'openSettings';

export interface MusicBridgeEnvelope {
  id: string;
  target: MusicBridgeTarget;
  action: string;
  payload: unknown;
  createdAt: number;
}

export interface AssignSamplePayload {
  filePath: string;
  sampleName: string;
  sampleId?: number;
  /** Pad 目标：指定 Pad id 或索引 */
  padId?: string;
  padIndex?: number;
  /** Sequencer 目标：指定轨道 id 或角色提示 */
  trackId?: string;
  roleHint?: string;
}

export interface PatternToStacksTrack {
  key: string;
  name: string;
  sampleName?: string;
  filePath: string;
  stepCount: number;
  steps: boolean[];
  velocity: number;
  pan?: number;
  pitch?: number;
}

export interface PatternToStacksPayload {
  name: string;
  bpm: number;
  sourceLabel: string;
  mode: 'new' | 'merge';
  tracks: PatternToStacksTrack[];
}

export interface PadToSequencerPayload {
  bpm: number;
  steps: number;
  pads: Array<{
    id: string;
    name: string;
    filePath?: string;
    sampleName?: string;
    sampleId?: number;
    volume: number;
    pan: number;
    pitch: number;
  }>;
  tracks: Record<string, Array<{ active: boolean; velocity: number }>>;
}

export interface SequencerToPadPayload {
  bpm: number;
  tracks: Array<{
    id: string;
    name: string;
    filePath?: string;
    sampleName?: string;
    sampleId?: number;
    velocity: number;
    pan: number;
    pitch: number;
    steps: boolean[];
    stepCount: number;
  }>;
}

// ── 发送端 ───────────────────────────────────────────────────────────────────

export async function sendMusicBridge(
  target: MusicBridgeTarget,
  action: MusicBridgeAction,
  payload: unknown,
): Promise<boolean> {
  try {
    const id = `mb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const res = (await window.electronAPI.invoke('music-bridge:send', {
      id,
      target,
      action,
      payload,
    })) as { success?: boolean } | undefined;
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

// ── 接收端（多组件订阅同一 target 只挂一次原生监听与 drain） ─────────────────────

type BridgeHandler = (action: string, payload: unknown) => void | Promise<void>;

interface TargetSubscription {
  handlers: Set<BridgeHandler>;
  attached: boolean;
}

const subscriptions = new Map<MusicBridgeTarget, TargetSubscription>();
const nativeListeners = new Map<MusicBridgeTarget, () => void>();

function dispatchToTarget(target: MusicBridgeTarget, action: string, payload: unknown): void {
  const sub = subscriptions.get(target);
  if (!sub) return;
  for (const handler of Array.from(sub.handlers)) {
    try {
      void Promise.resolve(handler(action, payload)).catch(() => { /* isolate handler failure */ });
    } catch {
      // ignore sync error from one handler
    }
  }
}

export function registerMusicBridgeHandler(target: MusicBridgeTarget, handler: BridgeHandler): () => void {
  let sub = subscriptions.get(target);
  if (!sub) {
    sub = { handlers: new Set(), attached: false };
    subscriptions.set(target, sub);
  }
  sub.handlers.add(handler);

  if (!sub.attached) {
    sub.attached = true;
    const cleanup = window.electronAPI.on('music-bridge:event', (...args: unknown[]) => {
      const msg = args[0] as MusicBridgeEnvelope | undefined;
      if (!msg || typeof msg.action !== 'string' || msg.target !== target) return;
      dispatchToTarget(target, msg.action, msg.payload);
    });
    nativeListeners.set(target, typeof cleanup === 'function' ? cleanup : () => {});
    // 先挂监听再原子 drain：积压消息与实时消息均不丢
    void (async () => {
      try {
        const res = (await window.electronAPI.invoke('music-bridge:drain', target)) as {
          success?: boolean;
          data?: MusicBridgeEnvelope[];
        };
        for (const item of res?.data || []) {
          if (item && typeof item.action === 'string') {
            dispatchToTarget(target, item.action, item.payload);
          }
        }
      } catch {
        // 忽略初始化失败（下次窗口重开会再次 drain）
      }
    })();
  }

  return () => {
    const cur = subscriptions.get(target);
    if (!cur) return;
    cur.handlers.delete(handler);
    if (cur.handlers.size === 0) {
      subscriptions.delete(target);
      const removeNative = nativeListeners.get(target);
      if (removeNative) {
        try { removeNative(); } catch { /* ignore */ }
        nativeListeners.delete(target);
      }
    }
  };
}

// ── 在线音色与本地音色互转辅助 ─────────────────────────────────────────────────

export function stripAudioExt(name: string): string {
  return (name || '').replace(/\.[^.]+$/, '').trim() || 'Sample';
}

export function inferGroupRoleFromLabel(label: string): GroupRole {
  const s = (label || '').toLowerCase();
  if (/kick|bd|底鼓/.test(s)) return 'kick';
  if (/snare|sd|clap|rim|军鼓|拍手/.test(s)) return 'snare';
  if (/hat|hh|hihat/.test(s)) return 'hat';
  if (/808|sub|bass|贝斯/.test(s) && !/drum/.test(s)) return 'bass';
  if (/vocal|vox|人声/.test(s)) return 'vocal';
  if (/pad|drone|铺底/.test(s)) return 'pad';
  if (/lead|keys|piano|synth|melody|pluck|弦|旋律/.test(s)) return 'melody';
  if (/fx|sfx|riser|impact|sweep|音效/.test(s)) return 'fx';
  return 'perc';
}

/** 将一小节内的步进布尔数组换算成 Stacks 的拍位数组（0~4 拍区间，支持 8/16/32 步均匀网格）。 */
export function stepsToStepBeats(steps: boolean[], stepCount: number): number[] {
  const n = Math.max(1, Math.floor(stepCount || steps.length || 16));
  const beats: number[] = [];
  for (let i = 0; i < Math.min(steps.length, n); i++) {
    if (steps[i]) beats.push(Number(((i * 4) / n).toFixed(5)));
  }
  return beats;
}

/** 根据音频字节魔数识别扩展名（确保 staging 落盘扩展名合法且匹配真实编码格式）。 */
export function detectAudioExtFromBytes(bytes: Uint8Array, fallbackName = ''): string {
  const len = bytes.byteLength;
  if (len >= 12) {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (riff === 'RIFF' && wave === 'WAVE') return '.wav';
  }
  if (len >= 4) {
    const a4 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (a4 === 'fLaC') return '.flac';
    if (a4 === 'OggS') return '.ogg';
  }
  if (len >= 3 && String.fromCharCode(bytes[0], bytes[1], bytes[2]) === 'ID3') return '.mp3';
  if (len >= 3 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return '.mp3';
  const m = /\.(wav|mp3|flac|ogg|m4a|aiff?)$/i.exec(fallbackName || '');
  if (m) return `.${m[1].toLowerCase()}`;
  return '.mp3';
}

/**
 * 把在线采样（Splice / LOS / Freesound 等）的预览音频拉取并持久化到本地应用音频暂存目录。
 * 返回永久的本地文件路径（不依赖 20 分钟过期的内存预览缓存，重启后依然可播）。
 */
export async function persistOnlineSampleAudio(sample: {
  previewUrl?: string;
  downloadUrl?: string;
  source?: string;
  name: string;
}): Promise<string> {
  const rawUrl = sample.previewUrl || sample.downloadUrl || '';
  if (!rawUrl) throw new Error(tr('该采样没有可用的音频地址', 'This sample has no usable audio URL'));
  const { previewUrl } = rawUrl.startsWith('online-preview://')
    ? { previewUrl: rawUrl }
    : await ipcClient.onlineCachePreview(rawUrl, sample.source || 'lotsofsounds', sample.name);
  const rawBytes = await ipcClient.getAudioBuffer(previewUrl);
  const u8 = rawBytes instanceof Uint8Array
    ? new Uint8Array(rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength))
    : new Uint8Array(rawBytes as ArrayBuffer);
  const ext = detectAudioExtFromBytes(u8, sample.name);
  const baseName = `${stripAudioExt(sample.name)}${ext}`;
  const saved = await ipcClient.stacksImportLocalAudio({ data: u8, fileName: baseName });
  // 预热共享解码缓存，目标轨道/Pad 立即加载即可发声
  void loadSampleAudioBuffer(saved.filePath).catch(() => {});
  return saved.filePath;
}

/** 将已存在于本机曲库或其他目录的音频复制进 Stacks 本地音频沙箱（内容哈希去重），供 Stacks 沙箱安全读取。 */
export async function persistLocalFileToStacksAudio(filePath: string, fileName: string): Promise<string> {
  const raw = await ipcClient.getAudioBuffer(filePath);
  const u8 = raw instanceof Uint8Array
    ? new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
    : new Uint8Array(raw as ArrayBuffer);
  const ext = detectAudioExtFromBytes(u8, fileName || filePath);
  const saved = await ipcClient.stacksImportLocalAudio({
    data: u8,
    fileName: `${stripAudioExt(fileName || filePath)}${ext}`,
  });
  return saved.filePath;
}

/** 构造 Stacks 可识别的本地音频采样描述（走现有 recording 沙箱读取，标记 oneshot）。 */
export function buildStacksLocalSample(opts: {
  savedFilePath: string;
  displayName: string;
  duration?: number;
  role: GroupRole;
  tags?: string[];
  originLabel?: string;
}): OnlineSampleItem {
  return {
    id: `local-${opts.savedFilePath}`,
    name: opts.displayName,
    tags: opts.tags || [opts.role],
    duration: opts.duration && opts.duration > 0 ? opts.duration : 0.5,
    previewUrl: '',
    source: 'recording',
    extras: {
      filePath: opts.savedFilePath,
      localFile: '1',
      category: 'oneshot',
      ...(opts.originLabel ? { originLabel: opts.originLabel } : {}),
    },
  };
}

/** 读取当前持久化保存的 9 个鼓垫槽位标签（供主窗口菜单展示最新鼓垫名称，无需鼓垫窗口在线）。 */
export function getPersistedPadSlots(): Array<{ id: string; label: string }> {
  const fallbackNames = ['Kick', 'Snare', 'Hi-Hat C', 'Hi-Hat O', 'Crash', 'Ride', 'Tom Hi', 'Tom Mid', 'Tom Lo'];
  try {
    const raw = localStorage.getItem('samplerhub-pad-state-v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { state?: { pads?: Array<{ key?: string; name?: string; sampleName?: string }> } };
      const pads = parsed?.state?.pads;
      if (Array.isArray(pads) && pads.length >= 9) {
        return Array.from({ length: 9 }, (_, i) => {
          const p = pads[i] || {};
          return {
            id: `pad-${i + 1}`,
            label: `${p.key || fallbackNames[i][0]} · ${p.sampleName || p.name || fallbackNames[i]}`,
          };
        });
      }
    }
  } catch { /* fallback below */ }
  return fallbackNames.map((name, i) => ({ id: `pad-${i + 1}`, label: `${['Q', 'W', 'E', 'A', 'S', 'D', 'Z', 'X', 'C'][i]} · ${name}` }));
}
