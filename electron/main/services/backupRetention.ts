import fs from 'node:fs'
import path from 'node:path'

/** 两种合法常规备份：手动/设置页备份 `database_*`，以及启动定时自动备份 `samplerhub-*` */
export const BACKUP_FILE_RE = /^(?:database_|samplerhub-)[^/\\]+\.db$/u

/** 从两类备份文件名中解析 ISO 时间戳（秒与毫秒分隔符也写成了 `-`） */
export const BACKUP_TIMESTAMP_RE =
  /^(?:database_|samplerhub-)(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?Z\.db$/u

export interface BackupFileEntry {
  name: string
  size: number
  mtimeMs: number
  mtimeIso: string
}

/** 列出备份目录中的常规备份文件（手动 + 自动），按修改时间最新在前 */
export function listBackupFiles(backupDir: string): BackupFileEntry[] {
  return fs.readdirSync(backupDir)
    .filter(f => BACKUP_FILE_RE.test(f))
    .map(name => {
      const stats = fs.statSync(path.join(backupDir, name))
      return { name, size: stats.size, mtimeMs: stats.mtimeMs, mtimeIso: stats.mtime.toISOString() }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/**
 * 仅保留最近 maxBackups 个常规备份（手动与自动合计），删除其余旧文件。
 * 返回被删除的文件名列表；不会触碰 `pre_optimize_*`、`pre_restore_*` 等安全快照。
 */
export function pruneOldBackupFiles(backupDir: string, maxBackups: number): string[] {
  const files = listBackupFiles(backupDir)
  const removed: string[] = []
  for (let i = Math.max(0, maxBackups); i < files.length; i++) {
    fs.unlinkSync(path.join(backupDir, files[i].name))
    removed.push(files[i].name)
  }
  return removed
}

/** 将文件名内的时间戳还原为 ISO 字符串；解析失败时回退到文件 mtime */
export function resolveBackupCreatedAt(name: string, fallbackIso: string): string {
  const m = name.match(BACKUP_TIMESTAMP_RE)
  if (!m) return fallbackIso
  const fromName = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${(m[7] || '0').padEnd(3, '0')}Z`
  return Number.isNaN(new Date(fromName).getTime()) ? fallbackIso : fromName
}
