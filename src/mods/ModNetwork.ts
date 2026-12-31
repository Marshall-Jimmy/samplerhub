/**
 * ModNetwork - 模组网络 API 实现
 *
 * 优先通过主进程 Electron net.fetch 发起请求（不受浏览器 CORS 限制，主进程强制校验 network 权限），
 * 在非 Electron 环境（单元测试）自动回退到浏览器 fetch。
 * 兼容多种调用习惯：get(url, options)、get(url, params, options)、get(url, paramsObj)。
 */
import { errMessage } from '@shared/utils/errorMessage';
import type { ModNetwork, ModRequestOptions, ModResponse } from './types';
import { tr } from '../i18n/uiLang';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';

function buildUrl(url: string, params?: Record<string, string>): string {
  if (!params || Object.keys(params).length === 0) return url;
  const searchParams = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) searchParams.set(k, String(v));
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}${searchParams.toString()}`;
}

function isOptionsLike(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  return ('params' in obj || 'timeout' in obj || 'headers' in obj || 'responseType' in obj);
}

function normalizeGetOptions(optionsOrParams?: any, maybeOptions?: ModRequestOptions): ModRequestOptions {
  if (maybeOptions) {
    const params = isOptionsLike(optionsOrParams) && !maybeOptions.params ? optionsOrParams.params : optionsOrParams;
    return { ...maybeOptions, params: maybeOptions.params || params };
  }
  if (!optionsOrParams) return {};
  if (isOptionsLike(optionsOrParams)) return optionsOrParams as ModRequestOptions;
  return { params: optionsOrParams as Record<string, string> };
}

export function createModNetwork(modId?: string, invokeMain?: (channel: string, payload: any) => Promise<any>): ModNetwork {
  async function request(
    method: string,
    url: string,
    data?: any,
    options: ModRequestOptions = {},
  ): Promise<ModResponse> {
    const { headers = {}, params, timeout = 20000, responseType = 'json' } = options;

    let body: string | undefined;
    if (data !== undefined && method !== 'GET' && method !== 'HEAD') {
      body = typeof data === 'string' ? data : JSON.stringify(data);
    }
    const finalHeaders: Record<string, string> = {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    };

    // 主进程网络代理（无 CORS 限制 + 主进程权限校验 + 能力令牌）
    if (typeof window !== 'undefined' && (window as any).electronAPI?.invoke) {
      try {
        const res = await (invokeMain
          ? invokeMain(IPC_CHANNELS.MOD_HTTP, {
              modId, url, method, headers: finalHeaders, body, params, timeout,
              responseType: responseType === 'blob' ? 'arraybuffer' : responseType,
            })
          : (window as any).electronAPI.invoke(IPC_CHANNELS.MOD_HTTP, {
          modId,
          url,
          method,
          headers: finalHeaders,
          body,
          params,
          timeout,
          responseType: responseType === 'blob' ? 'arraybuffer' : responseType,
            }));
        if (res && typeof res === 'object' && 'success' in res) {
          if (!res.success) throw new Error(res.error || 'Network request failed');
          return res.data as ModResponse;
        }
        return res as ModResponse;
      } catch (err: unknown) {
        // 权限错误等直接抛出；若是网络失败也直接抛出让调用方处理（带清晰错误消息）
        throw new Error(errMessage(err));
      }
    }

    // 非 Electron 环境回退（Vitest / 浏览器调试）
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(buildUrl(url, params), {
        method,
        headers: finalHeaders,
        body,
        signal: controller.signal,
      });
      const respHeaders: Record<string, string> = {};
      response.headers.forEach((v, k) => { respHeaders[k] = v; });
      const text = await response.text();
      let parsed: any = text;
      if (responseType !== 'text') { try { parsed = JSON.parse(text); } catch { /* keep text */ } }
      return { ok: response.ok, status: response.status, statusText: response.statusText, headers: respHeaders, data: parsed, url: response.url };
    } finally {
      clearTimeout(tid);
    }
  }

  async function jsonp(_url: string, _callbackParam: string = 'callback', _timeout: number = 30000): Promise<any> {
    throw new Error(tr('api.network.jsonp 已被安全策略禁用（防止向宿主页面注入脚本），请改用 api.network.get', 'api.network.jsonp is disabled by security policy (prevents script injection); use api.network.get instead'));
  }

  return {
    get: (url, optionsOrParams?, maybeOptions?) => request('GET', url, undefined, normalizeGetOptions(optionsOrParams, maybeOptions)),
    post: (url, data, options = {}) => request('POST', url, data, options || {}),
    put: (url, data, options = {}) => request('PUT', url, data, options || {}),
    delete: (url, optionsOrParams = {}) => request('DELETE', url, undefined, normalizeGetOptions(optionsOrParams)),
    fetch: (url, init: any = {}) => {
      const { timeout, headers, method, body, params } = init || {};
      return request(String(method || 'GET').toUpperCase(), url, body, {
        timeout: timeout || 20000,
        headers: (headers as Record<string, string>) || {},
        params,
        responseType: 'json',
      });
    },
    jsonp,
  };
}
