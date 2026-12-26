import fs from 'node:fs';

// local-audio 协议白名单根目录缓存（TTL 5s，目录增删时立即失效）
let allowedAudioRootsCache: { roots: string[]; expiresAt: number } | null = null;

export function invalidateAllowedAudioRoots(): void {
  allowedAudioRootsCache = null;
}

export async function getAllowedAudioRoots(): Promise<string[]> {
  const now = Date.now();
  if (allowedAudioRootsCache && allowedAudioRootsCache.expiresAt > now) {
    return allowedAudioRootsCache.roots;
  }
  const { getDatabase } = await import('./database');
  const db = getDatabase();
  const { watchedFolders } = await import('../../../drizzle/schema');
  const folders = db.select().from(watchedFolders).all() as Array<{ path: string }>;
  const roots = (await Promise.all(folders.map(async (folder) => {
    try {
      return await fs.promises.realpath(folder.path);
    } catch {
      return null;
    }
  }))).filter((root): root is string => root !== null);
  allowedAudioRootsCache = { roots, expiresAt: Date.now() + 5000 };
  return roots;
}
