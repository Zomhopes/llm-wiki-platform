import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { BackupSnapshot, TrashItem } from '@shared/types'
import { buildAugmentedEnv } from './runtime-env'

const execFileAsync = promisify(execFile)
const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'
let idSeq = 0

function pathCompareKey(p: string): string {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p
}

export function writeFileAtomic(filePath: string, content: string | Buffer, mode?: number): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`)
  try {
    fs.writeFileSync(tmpPath, content, typeof content === 'string' ? { encoding: 'utf-8', ...(mode !== undefined ? { mode } : {}) } : mode !== undefined ? { mode } : undefined)
    if (mode !== undefined && process.platform !== 'win32') {
      fs.chmodSync(tmpPath, mode)
    }
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true })
    } catch {
      // ignore cleanup errors
    }
    throw err
  }
}

export function moveFileSafe(src: string, dst: string): void {
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  try {
    fs.renameSync(src, dst)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') {
      throw err
    }
    const tmpDst = path.join(
      path.dirname(dst),
      `.${path.basename(dst)}.move.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
    )
    try {
      fs.copyFileSync(src, tmpDst)
      fs.renameSync(tmpDst, dst)
      fs.unlinkSync(src)
    } catch (copyErr) {
      try {
        if (fs.existsSync(tmpDst)) fs.rmSync(tmpDst, { force: true })
      } catch {
        // ignore cleanup errors
      }
      throw copyErr
    }
  }
}

export function assertSafeEntryId(id: string, label = 'ID'): string {
  const clean = id.trim()
  if (!clean || clean === '.' || clean === '..' || !/^[0-9A-Za-z._-]+$/.test(clean)) {
    throw new Error(`非法的${label}：${id}`)
  }
  return clean
}

export function formatDateYYYYMMDD(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function formatTimestampId(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  const ms = String(date.getMilliseconds()).padStart(3, '0')
  idSeq = (idSeq + 1) % 1000
  const seq = String(idSeq).padStart(3, '0')
  const rand = crypto.randomBytes(2).toString('hex')
  return `${y}${m}${d}-${hh}${mm}${ss}-${ms}-${seq}${rand}`
}

export function normalizeRelPath(relPath: string): string {
  return relPath.normalize('NFC').replace(/\\/g, '/').replace(/^\/+/, '')
}

export function resolveRealOrLexical(target: string): string {
  try {
    return typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(target)
      : fs.realpathSync(target)
  } catch {
    const parent = path.dirname(target)
    if (parent === target) return path.resolve(target)
    return path.join(resolveRealOrLexical(parent), path.basename(target))
  }
}

export function assertInsideVault(vaultRoot: string, relOrAbsPath: string): string {
  const rootReal = resolveRealOrLexical(path.resolve(vaultRoot))
  const candidate = path.isAbsolute(relOrAbsPath)
    ? path.resolve(relOrAbsPath)
    : path.resolve(rootReal, normalizeRelPath(relOrAbsPath))
  const candidateReal = resolveRealOrLexical(candidate)
  const rootKey = pathCompareKey(rootReal)
  const candKey = pathCompareKey(candidateReal)
  if (candKey !== rootKey && !candKey.startsWith(rootKey + path.sep)) {
    throw new Error(`权限拒绝：路径越出知识库根目录 (${relOrAbsPath})`)
  }
  return candidateReal
}

/**
 * 维护层写入边界校验：仅允许写入 wiki/、index.md、log.md、claude.md、SCHEMA.md、scripts/
 * 严禁任何维护接口修改 raw/ 目录。
 */
export function assertMaintenanceWritable(vaultRoot: string, relPath: string): string {
  const abs = assertInsideVault(vaultRoot, relPath)
  const norm = normalizeRelPath(path.relative(resolveRealOrLexical(vaultRoot), abs))
  const normLower = norm.toLowerCase()
  if (normLower === 'raw' || normLower.startsWith('raw/')) {
    throw new Error(`权限拒绝：raw/ 为只读原始资料层，禁止维护接口写入 (${norm})`)
  }
  const allowedRoots = ['wiki/', 'scripts/']
  const allowedFiles = new Set(
    CASE_INSENSITIVE_FS
      ? ['index.md', 'log.md', 'claude.md', 'schema.md']
      : ['index.md', 'log.md', 'claude.md', 'SCHEMA.md']
  )
  const checkPath = CASE_INSENSITIVE_FS ? normLower : norm
  const isAllowed =
    allowedFiles.has(checkPath) || allowedRoots.some((prefix) => checkPath.startsWith(prefix))
  if (!isAllowed) {
    throw new Error(`权限拒绝：维护层不可写入该路径 (${norm})`)
  }
  return abs
}

export const SYSTEM_IGNORED_RAW_DIRS = ['_attachments']

export const ALLOWED_RAW_ATTACHMENT_EXTS = new Set([
  '.pdf',
  '.docx',
  '.pptx',
  '.xlsx',
  '.html',
  '.htm',
  '.txt'
])

/**
 * Raw 资料层写入边界校验：严格只允许操作 raw/ 下的 .md 文件，禁止路径逃逸与修改 raw/ 根目录或受保护源码目录。
 */
export function assertRawMarkdownPath(
  vaultRoot: string,
  relPath: string,
  ignoredRawDirs: string[] = ['c/linux', 'c/xv6-riscv', '.git', 'node_modules']
): string {
  const abs = assertInsideVault(vaultRoot, relPath)
  const norm = normalizeRelPath(path.relative(resolveRealOrLexical(vaultRoot), abs))
  const normKey = pathCompareKey(norm)
  const rawPrefix = pathCompareKey('raw/')
  if (!normKey.startsWith(rawPrefix) || normKey === rawPrefix) {
    throw new Error(`权限拒绝：仅允许操作 raw/ 子目录下的文件 (${norm})`)
  }
  const subRel = norm.slice('raw/'.length)
  if (!subRel.toLowerCase().endsWith('.md')) {
    throw new Error(`格式限制：当前仅支持 .md 格式源文件（收到：${path.basename(subRel)}）`)
  }
  const subLower = subRel.toLowerCase()
  const segmentsLower = subLower.split('/')
  const effectiveIgnored = [...SYSTEM_IGNORED_RAW_DIRS, ...ignoredRawDirs]
  for (const ig of effectiveIgnored) {
    const cleanIg = normalizeRelPath(ig).replace(/^raw\//i, '').replace(/\/+$/, '').toLowerCase()
    if (!cleanIg) continue
    if (subLower === cleanIg || subLower.startsWith(cleanIg + '/')) {
      throw new Error(`权限拒绝：受保护的忽略目录禁止修改 (${norm})`)
    }
    if (!cleanIg.includes('/') && segmentsLower.includes(cleanIg)) {
      throw new Error(`权限拒绝：受保护的忽略目录禁止修改 (${norm})`)
    }
  }
  return abs
}

/**
 * Raw 原件归档路径校验：严格限定于 raw/_attachments/ 下且扩展名在安全白名单内。
 */
export function assertRawAttachmentPath(vaultRoot: string, relPath: string): string {
  const abs = assertInsideVault(vaultRoot, relPath)
  const norm = normalizeRelPath(path.relative(resolveRealOrLexical(vaultRoot), abs))
  const normKey = pathCompareKey(norm)
  const attachPrefix = pathCompareKey('raw/_attachments/')
  if (!normKey.startsWith(attachPrefix) || normKey === attachPrefix) {
    throw new Error(`权限拒绝：原件归档路径必须位于 raw/_attachments/ 下 (${norm})`)
  }
  const ext = path.extname(norm).toLowerCase()
  if (!ALLOWED_RAW_ATTACHMENT_EXTS.has(ext)) {
    throw new Error(`格式限制：不支持的原件归档扩展名 (${ext || path.basename(norm)})`)
  }
  return abs
}

function getBackupBase(stateDir: string, vaultId: string): string {
  return path.join(stateDir, 'backups', vaultId)
}

function getTrashBase(stateDir: string, vaultId: string): string {
  return path.join(stateDir, 'trash', vaultId)
}

export function createSnapshot(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  relPaths: string[],
  reason: string
): BackupSnapshot {
  const baseDir = getBackupBase(stateDir, vaultId)
  fs.mkdirSync(baseDir, { recursive: true })
  let id = formatTimestampId()
  let snapDir = path.join(baseDir, id)
  while (fs.existsSync(snapDir)) {
    id = formatTimestampId()
    snapDir = path.join(baseDir, id)
  }
  const filesDir = path.join(snapDir, 'files')
  fs.mkdirSync(filesDir, { recursive: true })

  const realRoot = resolveRealOrLexical(vaultRoot)
  const storedFiles: string[] = []
  const uniquePaths = Array.from(new Set(relPaths.map(normalizeRelPath)))
  for (const rel of uniquePaths) {
    try {
      const src = assertInsideVault(realRoot, rel)
      const safeRel = normalizeRelPath(path.relative(realRoot, src))
      if (!safeRel || safeRel.startsWith('..')) continue
      if (fs.existsSync(src) && fs.lstatSync(src).isFile()) {
        const dst = assertInsideVault(filesDir, safeRel)
        fs.mkdirSync(path.dirname(dst), { recursive: true })
        fs.copyFileSync(src, dst)
        storedFiles.push(safeRel)
      }
    } catch {
      // Skip paths outside vault or unreadable files
    }
  }

  const meta: BackupSnapshot = {
    id,
    createdAt: new Date().toISOString(),
    reason,
    status: 'pending',
    files: storedFiles
  }
  writeFileAtomic(path.join(snapDir, 'meta.json'), JSON.stringify(meta, null, 2))
  return meta
}

export function createSnapshotFromBuffers(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  entries: { relPath: string; content: string }[],
  createdRelPaths: string[],
  reason: string,
  maxSnapshots = defaultMaxSnapshots
): BackupSnapshot {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const validatedEntries: { rel: string; content: string }[] = []
  const storedSet = new Set<string>()

  for (const entry of entries) {
    const abs = assertMaintenanceWritable(realRoot, entry.relPath)
    const safeRel = normalizeRelPath(path.relative(realRoot, abs))
    if (!safeRel || safeRel.startsWith('..') || storedSet.has(safeRel)) continue
    validatedEntries.push({ rel: safeRel, content: entry.content })
    storedSet.add(safeRel)
  }

  const createdFiles: string[] = []
  const createdSet = new Set<string>()
  for (const rel of createdRelPaths) {
    const abs = assertMaintenanceWritable(realRoot, rel)
    const safeRel = normalizeRelPath(path.relative(realRoot, abs))
    if (!safeRel || safeRel.startsWith('..') || storedSet.has(safeRel) || createdSet.has(safeRel)) {
      continue
    }
    createdFiles.push(safeRel)
    createdSet.add(safeRel)
  }

  const baseDir = getBackupBase(stateDir, vaultId)
  fs.mkdirSync(baseDir, { recursive: true })
  let id = formatTimestampId()
  let snapDir = path.join(baseDir, id)
  while (fs.existsSync(snapDir)) {
    id = formatTimestampId()
    snapDir = path.join(baseDir, id)
  }
  const filesDir = path.join(snapDir, 'files')

  try {
    fs.mkdirSync(filesDir, { recursive: true })
    const storedFiles: string[] = []
    for (const item of validatedEntries) {
      const dst = assertInsideVault(filesDir, item.rel)
      writeFileAtomic(dst, item.content)
      storedFiles.push(item.rel)
    }

    const meta: BackupSnapshot = {
      id,
      createdAt: new Date().toISOString(),
      reason,
      status: 'committed',
      files: storedFiles,
      ...(createdFiles.length > 0 ? { createdFiles } : {})
    }
    writeFileAtomic(path.join(snapDir, 'meta.json'), JSON.stringify(meta, null, 2))
    pruneSnapshots(stateDir, vaultId, maxSnapshots)
    return meta
  } catch (err) {
    try {
      if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

let defaultMaxSnapshots = 50

export function setDefaultMaxSnapshots(limit: number): void {
  defaultMaxSnapshots = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 50
}

export function pruneSnapshots(stateDir: string, vaultId: string, maxSnapshots = defaultMaxSnapshots): number {
  if (!maxSnapshots || maxSnapshots <= 0) return 0
  const base = getBackupBase(stateDir, vaultId)
  if (!fs.existsSync(base)) return 0
  const finalized = listSnapshots(stateDir, vaultId).filter((s) => s.status !== 'pending')
  if (finalized.length <= maxSnapshots) return 0
  const toDelete = finalized.slice(maxSnapshots)
  let removed = 0
  for (const snap of toDelete) {
    const safeId = assertSafeEntryId(snap.id, '快照 ID')
    const snapDir = assertInsideVault(base, safeId)
    if (fs.existsSync(snapDir)) {
      fs.rmSync(snapDir, { recursive: true, force: true })
      removed++
    }
  }
  return removed
}

export function recordSnapshotCreatedFiles(
  stateDir: string,
  vaultId: string,
  snapshotId: string,
  createdRelPaths: string[]
): void {
  if (createdRelPaths.length === 0) return
  const safeId = assertSafeEntryId(snapshotId, '快照 ID')
  const base = getBackupBase(stateDir, vaultId)
  const snapDir = assertInsideVault(base, safeId)
  const metaPath = path.join(snapDir, 'meta.json')
  if (!fs.existsSync(metaPath)) return
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
  const existingSet = new Set(Array.isArray(meta.files) ? meta.files.map(normalizeRelPath) : [])
  const merged = new Set(Array.isArray(meta.createdFiles) ? meta.createdFiles.map(normalizeRelPath) : [])
  for (const rel of createdRelPaths) {
    const clean = normalizeRelPath(rel)
    if (clean && !existingSet.has(clean)) {
      merged.add(clean)
    }
  }
  meta.createdFiles = Array.from(merged)
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2))
}

export function commitSnapshot(
  stateDir: string,
  vaultId: string,
  snapshotId: string,
  maxSnapshots = defaultMaxSnapshots
): void {
  const safeId = assertSafeEntryId(snapshotId, '快照 ID')
  const base = getBackupBase(stateDir, vaultId)
  const snapDir = assertInsideVault(base, safeId)
  const metaPath = path.join(snapDir, 'meta.json')
  if (!fs.existsSync(metaPath)) return
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
  meta.status = 'committed'
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2))
  pruneSnapshots(stateDir, vaultId, maxSnapshots)
}

export function listSnapshots(stateDir: string, vaultId: string): BackupSnapshot[] {
  const base = getBackupBase(stateDir, vaultId)
  if (!fs.existsSync(base)) return []
  const entries = fs.readdirSync(base, { withFileTypes: true })
  const items: BackupSnapshot[] = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const metaPath = path.join(base, e.name, 'meta.json')
    if (fs.existsSync(metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
        items.push({ ...parsed, id: e.name })
      } catch {
        // ignore corrupted meta
      }
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function findUncommittedSnapshots(stateDir: string, vaultId: string): BackupSnapshot[] {
  return listSnapshots(stateDir, vaultId).filter((s) => s.status === 'pending')
}

export function restoreSnapshot(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  snapshotId: string
): { restored: string[]; removed: string[] } {
  const safeId = assertSafeEntryId(snapshotId, '快照 ID')
  const base = getBackupBase(stateDir, vaultId)
  const snapDir = assertInsideVault(base, safeId)
  const metaPath = path.join(snapDir, 'meta.json')
  if (!fs.existsSync(metaPath)) {
    throw new Error(`快照不存在：${snapshotId}`)
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
  const filesDir = path.join(snapDir, 'files')

  const plan: { rel: string; src: string; dst: string }[] = []
  for (const rel of Array.isArray(meta.files) ? meta.files : []) {
    const src = assertInsideVault(filesDir, rel)
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue
    const dst = assertMaintenanceWritable(vaultRoot, rel)
    plan.push({ rel, src, dst })
  }

  const removePlan: { rel: string; dst: string }[] = []
  const restoredSet = new Set(plan.map((p) => normalizeRelPath(p.rel)))
  for (const rel of Array.isArray(meta.createdFiles) ? meta.createdFiles : []) {
    const clean = normalizeRelPath(rel)
    if (!clean || restoredSet.has(clean)) continue
    try {
      const dst = assertMaintenanceWritable(vaultRoot, clean)
      if (fs.existsSync(dst) && fs.lstatSync(dst).isFile()) {
        removePlan.push({ rel: clean, dst })
      }
    } catch {
      // Skip non-maintenance paths
    }
  }

  const restored: string[] = []
  for (const step of plan) {
    writeFileAtomic(step.dst, fs.readFileSync(step.src))
    restored.push(step.rel)
  }

  const removed: string[] = []
  for (const step of removePlan) {
    try {
      fs.rmSync(step.dst, { force: true })
      removed.push(step.rel)
    } catch {
      // Ignore removal error
    }
  }

  meta.status = 'rolled_back'
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2))
  return { restored, removed }
}

export function softDeleteRawFile(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  rawRelPath: string,
  ignoredRawDirs?: string[],
  opts?: { attachmentRelPath?: string }
): TrashItem {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const abs = assertRawMarkdownPath(realRoot, rawRelPath, ignoredRawDirs)
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`源文件不存在：${rawRelPath}`)
  }
  const normRel = normalizeRelPath(path.relative(realRoot, abs))
  const stat = fs.statSync(abs)
  const trashBase = getTrashBase(stateDir, vaultId)
  fs.mkdirSync(trashBase, { recursive: true })
  let id = formatTimestampId()
  let trashDir = path.join(trashBase, id)
  while (fs.existsSync(trashDir)) {
    id = formatTimestampId()
    trashDir = path.join(trashBase, id)
  }
  const payloadPath = path.join(trashDir, 'payload.md')
  fs.mkdirSync(trashDir, { recursive: true })
  moveFileSafe(abs, payloadPath)

  let archivedAttachmentRel: string | undefined
  let archivedAttachmentSize: number | undefined
  if (opts?.attachmentRelPath) {
    try {
      const attachAbs = assertRawAttachmentPath(realRoot, opts.attachmentRelPath)
      if (fs.existsSync(attachAbs) && fs.statSync(attachAbs).isFile()) {
        archivedAttachmentSize = fs.statSync(attachAbs).size
        archivedAttachmentRel = normalizeRelPath(path.relative(realRoot, attachAbs))
        moveFileSafe(attachAbs, path.join(trashDir, 'attachment.bin'))
      }
    } catch {
      // ignore invalid attachment path during soft delete
    }
  }

  const item: TrashItem = {
    id,
    deletedAt: new Date().toISOString(),
    originalRelPath: normRel,
    size: stat.size,
    ...(archivedAttachmentRel ? { attachmentRelPath: archivedAttachmentRel, attachmentSize: archivedAttachmentSize } : {})
  }
  writeFileAtomic(path.join(trashDir, 'meta.json'), JSON.stringify(item, null, 2))
  return item
}

export function listTrash(stateDir: string, vaultId: string): TrashItem[] {
  const base = getTrashBase(stateDir, vaultId)
  if (!fs.existsSync(base)) return []
  const items: TrashItem[] = []
  for (const e of fs.readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const metaPath = path.join(base, e.name, 'meta.json')
    if (fs.existsSync(metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TrashItem
        items.push({ ...parsed, id: e.name })
      } catch {
        // skip
      }
    }
  }
  return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
}

export function peekTrashItem(stateDir: string, vaultId: string, trashId: string): TrashItem | null {
  const safeId = assertSafeEntryId(trashId, '回收站 ID')
  const base = getTrashBase(stateDir, vaultId)
  const trashDir = assertInsideVault(base, safeId)
  const metaPath = path.join(trashDir, 'meta.json')
  if (!fs.existsSync(metaPath)) return null
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TrashItem
  } catch {
    return null
  }
}

export function restoreTrashItem(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  trashId: string,
  ignoredRawDirs?: string[]
): TrashItem {
  const safeId = assertSafeEntryId(trashId, '回收站 ID')
  const base = getTrashBase(stateDir, vaultId)
  const trashDir = assertInsideVault(base, safeId)
  const metaPath = path.join(trashDir, 'meta.json')
  const payloadPath = path.join(trashDir, 'payload.md')
  if (!fs.existsSync(metaPath) || !fs.existsSync(payloadPath)) {
    throw new Error(`回收站记录不存在：${trashId}`)
  }
  const item = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TrashItem
  const dst = assertRawMarkdownPath(vaultRoot, item.originalRelPath, ignoredRawDirs)
  if (fs.existsSync(dst)) {
    throw new Error(`目标位置已存在同名文件：${item.originalRelPath}`)
  }
  moveFileSafe(payloadPath, dst)

  const attachPayload = path.join(trashDir, 'attachment.bin')
  if (item.attachmentRelPath && fs.existsSync(attachPayload)) {
    try {
      const attachDst = assertRawAttachmentPath(vaultRoot, item.attachmentRelPath)
      if (!fs.existsSync(attachDst)) {
        moveFileSafe(attachPayload, attachDst)
      }
    } catch {
      // skip invalid attachment restore path
    }
  }

  fs.rmSync(trashDir, { recursive: true, force: true })
  return item
}

export function emptyTrash(stateDir: string, vaultId: string): { removedCount: number; freedBytes: number } {
  const base = getTrashBase(stateDir, vaultId)
  if (!fs.existsSync(base)) return { removedCount: 0, freedBytes: 0 }
  let removedCount = 0
  let freedBytes = 0
  for (const e of fs.readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const trashDir = path.join(base, e.name)
    const metaPath = path.join(trashDir, 'meta.json')
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TrashItem
        freedBytes += (meta.size ?? 0) + (meta.attachmentSize ?? 0)
      } catch {
        // ignore broken meta
      }
    }
    fs.rmSync(trashDir, { recursive: true, force: true })
    removedCount++
  }
  return { removedCount, freedBytes }
}

/**
 * 铁律 2：log.md 新条目插在 header 的分隔线之后、第一条日期条目之前，严格保持日期倒序。
 * 锚定 regex: /\n---\s*\n+(?=## \[\d{4}-)/
 */
export function prependLogEntry(
  vaultRoot: string,
  opType: string,
  title: string,
  bullets: string[],
  affectedCount: number,
  dateStr = formatDateYYYYMMDD()
): string {
  const logPath = assertMaintenanceWritable(vaultRoot, 'log.md')
  const bulletPart = bullets.length > 0 ? `${bullets.map((b) => `- ${b}`).join('\n')}\n` : ''
  const entry = `## [${dateStr}] ${opType} | ${title}\n\n${bulletPart}- 影响页面数：${affectedCount}\n\n`

  if (!fs.existsSync(logPath)) {
    const initial = `---\ntitle: LLM Wiki Log\ndescription: Append-only chronological record of wiki operations.\n---\n\n${entry}`
    writeFileAtomic(logPath, initial)
    return entry.trim()
  }

  const content = fs.readFileSync(logPath, 'utf-8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const fmMatch = /^---\n(?:[\s\S]*?\n)?---(?:[ \t]*\n|$)/.exec(content)
  const fmEndPos = fmMatch ? fmMatch[0].length : 0
  const afterFm = content.slice(fmEndPos)

  const anchor = /\n---\s*\n+(?=## \[\d{4}-)/.exec(afterFm)
  const firstEntryMatch = /^## \[\d{4}-/m.exec(afterFm)

  let updated: string
  if (anchor && (!firstEntryMatch || anchor.index < firstEntryMatch.index)) {
    const insertPos = fmEndPos + anchor.index + anchor[0].length
    updated = content.slice(0, insertPos) + entry + content.slice(insertPos)
  } else if (firstEntryMatch) {
    const insertPos = fmEndPos + firstEntryMatch.index
    const prefix = content.slice(0, insertPos).replace(/\n*$/, '\n\n')
    updated = prefix + entry + content.slice(insertPos)
  } else {
    const headerDivider = /\n---[ \t]*(?:\n|$)/.exec(afterFm)
    if (headerDivider) {
      const insertPos = fmEndPos + headerDivider.index + headerDivider[0].length
      const prefix = content.slice(0, insertPos).replace(/\n*$/, '\n\n')
      const rest = content.slice(insertPos).replace(/^\n+/, '')
      updated = prefix + entry + rest
    } else if (/^\s*#\s+/.test(afterFm)) {
      const trimmed = content.replace(/\n*$/, '')
      updated = `${trimmed}\n\n${entry}`
    } else if (fmEndPos > 0) {
      const prefix = content.slice(0, fmEndPos).replace(/\n*$/, '\n\n')
      const rest = afterFm.replace(/^\n+/, '')
      updated = prefix + entry + rest
    } else {
      updated = entry + content
    }
  }
  writeFileAtomic(logPath, updated)
  return entry.trim()
}

export async function getGitStatus(
  vaultRoot: string
): Promise<{ isGitRepo: boolean; changedFiles: number; summary: string[] }> {
  if (!fs.existsSync(path.join(vaultRoot, '.git'))) {
    return { isGitRepo: false, changedFiles: 0, summary: [] }
  }
  try {
    const { stdout } = await execFileAsync('git', ['status', '--short'], {
      cwd: vaultRoot,
      env: buildAugmentedEnv()
    })
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean)
    return {
      isGitRepo: true,
      changedFiles: lines.length,
      summary: lines.slice(0, 30)
    }
  } catch {
    return { isGitRepo: false, changedFiles: 0, summary: [] }
  }
}

export async function manualGitCommit(
  vaultRoot: string,
  message: string
): Promise<{ committed: boolean; output: string }> {
  const cleanMsg = message.trim() || `Update wiki (${formatDateYYYYMMDD()})`
  const status = await getGitStatus(vaultRoot)
  if (!status.isGitRepo) {
    throw new Error('当前知识库未初始化 Git 仓库')
  }
  if (status.changedFiles === 0) {
    return { committed: false, output: '工作区干净，没有需要提交的变更' }
  }
  const gitEnv = buildAugmentedEnv()
  await execFileAsync('git', ['add', '-A'], { cwd: vaultRoot, env: gitEnv })
  const { stdout, stderr } = await execFileAsync('git', ['commit', '-m', cleanMsg], {
    cwd: vaultRoot,
    env: gitEnv
  })
  return { committed: true, output: (stdout + '\n' + stderr).trim() }
}
