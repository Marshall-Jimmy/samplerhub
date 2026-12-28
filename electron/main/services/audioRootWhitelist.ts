import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.wav', '.mp3', '.flac', '.ogg', '.aiff', '.aif',
  '.m4a', '.aac', '.wma', '.opus', '.webm', '.mp4',
]);

export const ALLOWED_MIDI_EXTENSIONS = new Set(['.mid', '.midi']);

export const ALLOWED_MEDIA_EXTENSIONS = new Set([
  ...ALLOWED_AUDIO_EXTENSIONS,
  ...ALLOWED_MIDI_EXTENSIONS,
]);

// local-audio 协议白名单根目录缓存（TTL 5s，目录增删时立即失效）
let allowedAudioRootsCache: { roots: string[]; rawRoots: string[]; expiresAt: number } | null = null;

export function invalidateAllowedAudioRoots(): void {
  allowedAudioRootsCache = null;
}

export function isUncOrDevicePath(p: string): boolean {
  if (typeof p !== 'string' || !p) return true;
  if (p.includes('\0')) return true;
  // Block Windows UNC (\\server\share, //server/share) and device namespaces (\\?\, \\.\)
  if (/^(\\\\|\/\/)/.test(p)) return true;
  return false;
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isPathWithinRoot(root: string, candidate: string): boolean {
  const normRoot = normalizeForCompare(root);
  const normCandidate = normalizeForCompare(candidate);
  const relative = path.relative(normRoot, normCandidate);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

async function getRawAndRealWatchedRoots(): Promise<{ roots: string[]; rawRoots: string[] }> {
  const now = Date.now();
  if (allowedAudioRootsCache && allowedAudioRootsCache.expiresAt > now) {
    return { roots: allowedAudioRootsCache.roots, rawRoots: allowedAudioRootsCache.rawRoots };
  }
  const { getDatabase } = await import('./database');
  const db = getDatabase();
  const { watchedFolders } = await import('../../../drizzle/schema');
  const folders = db.select().from(watchedFolders).all() as Array<{ path: string }>;
  const rawRoots = folders
    .map((f) => (typeof f?.path === 'string' ? f.path : ''))
    .filter((p) => p.length > 0 && !isUncOrDevicePath(p))
    .map((p) => path.resolve(p));
  const roots = (await Promise.all(rawRoots.map(async (folderPath) => {
    try {
      return await fs.promises.realpath(folderPath);
    } catch {
      return null;
    }
  }))).filter((root): root is string => root !== null);
  allowedAudioRootsCache = { roots, rawRoots, expiresAt: Date.now() + 5000 };
  return { roots, rawRoots };
}

export async function getAllowedAudioRoots(): Promise<string[]> {
  const { roots } = await getRawAndRealWatchedRoots();
  return roots;
}

async function getAppAudioStagingRoots(): Promise<{ raw: string[]; real: string[] }> {
  let userData = '';
  try {
    const { app } = await import('electron');
    if (app && typeof app.getPath === 'function') {
      userData = app.getPath('userData');
    }
  } catch {
    return { raw: [], real: [] };
  }
  if (!userData) return { raw: [], real: [] };
  const subdirs = ['stacks-recordings', 'online-drag-cache'];
  const raw = subdirs.map((d) => path.resolve(path.join(userData, d)));
  const real = (await Promise.all(raw.map(async (dir) => {
    try {
      return await fs.promises.realpath(dir);
    } catch {
      return null;
    }
  }))).filter((r): r is string => r !== null);
  return { raw, real };
}

export interface ResolveAllowedMediaOptions {
  allowedExts?: ReadonlySet<string>;
  includeAppAudioDirs?: boolean;
}

/**
 * 校验并解析受白名单约束的本地音频/MIDI 文件路径：
 * 1. 在触碰文件系统（realpath/stat）前拦截 UNC / 设备路径与非绝对路径（防 Windows NTLMv2 SMB 泄露）；
 * 2. 校验扩展名位于白名单内；
 * 3. 先用 path.resolve 做前缀预检，再调用 realpath 校验符号链接最终目标仍在白名单根目录内。
 */
export async function resolveAllowedMediaPath(
  rawPath: string,
  opts: ResolveAllowedMediaOptions = {},
): Promise<string> {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Bad request: invalid file path');
  }
  if (isUncOrDevicePath(rawPath)) {
    throw new Error('Forbidden: UNC or device paths are not allowed');
  }
  if (!path.isAbsolute(rawPath)) {
    throw new Error('Bad request: an absolute path is required');
  }

  const allowedExts = opts.allowedExts ?? ALLOWED_MEDIA_EXTENSIONS;
  const ext = path.extname(rawPath).toLowerCase();
  if (!allowedExts.has(ext)) {
    throw new Error(`Forbidden: file extension "${ext || '(none)'}" is not allowed`);
  }

  const { roots: realWatchedRoots, rawRoots: rawWatchedRoots } = await getRawAndRealWatchedRoots();
  const appRoots = opts.includeAppAudioDirs ? await getAppAudioStagingRoots() : { raw: [], real: [] };
  const precheckRoots = [...rawWatchedRoots, ...realWatchedRoots, ...appRoots.raw, ...appRoots.real];
  const resolvedCandidate = path.resolve(rawPath);

  if (!precheckRoots.some((root) => isPathWithinRoot(root, resolvedCandidate))) {
    throw new Error('Forbidden: path not in library whitelist');
  }

  const realRequestedPath = await fs.promises.realpath(resolvedCandidate);
  const st = await fs.promises.stat(realRequestedPath);
  if (!st.isFile()) {
    const notFound = new Error('Not found') as NodeJS.ErrnoException;
    notFound.code = 'ENOENT';
    throw notFound;
  }

  const realExt = path.extname(realRequestedPath).toLowerCase();
  if (!allowedExts.has(realExt)) {
    throw new Error(`Forbidden: resolved file extension "${realExt || '(none)'}" is not allowed`);
  }

  const finalRoots = [...realWatchedRoots, ...appRoots.real];
  if (!finalRoots.some((realRoot) => isPathWithinRoot(realRoot, realRequestedPath))) {
    throw new Error('Forbidden: path not in library whitelist');
  }

  return realRequestedPath;
}
