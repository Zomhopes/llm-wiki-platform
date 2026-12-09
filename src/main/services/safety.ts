import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { maskCodeBlocks } from '@shared/markdown-syntax'
import type { BackupSnapshot, TrashItem } from '@shared/types'
import { tMain } from './main-i18n'
import { buildAugmentedEnv } from './runtime-env'

const execFileAsync = promisify(execFile)
const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'
let idSeq = 0

export function pathCompareKey(p: string): string {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p
}

export function renameReplacingFile(src: string, dst: string): void {
  let waitMs = 15
  for (;;) {
    try {
      fs.renameSync(src, dst)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || waitMs > 60) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs)
      waitMs *= 2
    }
  }
}

export function writeFileAtomic(filePath: string, content: string | Buffer, mode?: number): void {
  const existingStat = fs.statSync(filePath, { throwIfNoEntry: false })
  mode ??= existingStat?.mode
  if (mode !== undefined) mode &= 0o777
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`)
  const winReadOnly = process.platform === 'win32' && mode !== undefined && (mode & 0o200) === 0
  const writeMode = winReadOnly ? (mode! | 0o200) : mode
  let clearedDstReadOnly = false
  try {
    fs.writeFileSync(
      tmpPath,
      content,
      typeof content === 'string'
        ? { encoding: 'utf-8', ...(writeMode !== undefined ? { mode: writeMode } : {}) }
        : writeMode !== undefined
          ? { mode: writeMode }
          : undefined
    )
    if (mode !== undefined && process.platform !== 'win32') {
      fs.chmodSync(tmpPath, mode)
    }
    if (process.platform === 'win32' && existingStat && (existingStat.mode & 0o200) === 0) {
      try {
        fs.chmodSync(filePath, (existingStat.mode & 0o777) | 0o200)
        clearedDstReadOnly = true
      } catch {
        // let rename report the error if chmod fails
      }
    }
    renameReplacingFile(tmpPath, filePath)
    if (winReadOnly && mode !== undefined) {
      try {
        fs.chmodSync(filePath, mode)
      } catch {
        // ignore chmod restore failure on win32
      }
    }
  } catch (err) {
    if (clearedDstReadOnly && existingStat) {
      try {
        fs.chmodSync(filePath, existingStat.mode & 0o777)
      } catch {
        // ignore restore error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        if (process.platform === 'win32') {
          try {
            fs.chmodSync(tmpPath, 0o666)
          } catch {
            // ignore
          }
        }
        fs.rmSync(tmpPath, { force: true })
      }
    } catch {
      // ignore cleanup errors
    }
    throw err
  }
}

export function moveFileSafe(src: string, dst: string): void {
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  if (fs.existsSync(dst)) {
    throw new Error(tMain('err.safety.destinationFileExists', { path: path.basename(dst) }))
  }
  try {
    renameReplacingFile(src, dst)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') {
      throw err
    }
    const tmpDst = path.join(
      path.dirname(dst),
      `.${path.basename(dst)}.move.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
    )
    let installed = false
    try {
      if (fs.existsSync(dst)) throw new Error(tMain('err.safety.destinationFileExists', { path: path.basename(dst) }))
      fs.copyFileSync(src, tmpDst)
      renameReplacingFile(tmpDst, dst)
      installed = true
      fs.unlinkSync(src)
    } catch (copyErr) {
      try {
        fs.rmSync(installed ? dst : tmpDst, { force: true })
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
    throw new Error(tMain('err.safety.invalidId', { label, id }))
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
  if (candKey !== rootKey && !candKey.startsWith((rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep))) {
    throw new Error(tMain('err.safety.pathOutsideVault', { path: relOrAbsPath }))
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
    throw new Error(tMain('err.safety.rawReadOnly', { path: norm }))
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
    throw new Error(tMain('err.safety.maintenanceWriteDenied', { path: norm }))
  }
  return abs
}

function assertSnapshotTarget(vaultRoot: string, relPath: string): string {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const relative = normalizeRelPath(relPath)
  const dest = assertMaintenanceWritable(realRoot, relative)
  if (pathCompareKey(normalizeRelPath(path.relative(realRoot, dest))) !== pathCompareKey(relative)) {
    throw new Error('Snapshot path points to another file: ' + relative)
  }
  return dest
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
    throw new Error(tMain('err.safety.rawPathRequired', { path: norm }))
  }
  const subRel = norm.slice('raw/'.length)
  if (!subRel.toLowerCase().endsWith('.md')) {
    throw new Error(tMain('err.safety.rawMarkdownRequired', { name: path.basename(subRel) }))
  }
  const subLower = subRel.toLowerCase()
  const segmentsLower = subLower.split('/')
  const effectiveIgnored = [...SYSTEM_IGNORED_RAW_DIRS, ...ignoredRawDirs]
  for (const ig of effectiveIgnored) {
    const cleanIg = normalizeRelPath(ig).replace(/^raw\//i, '').replace(/\/+$/, '').toLowerCase()
    if (!cleanIg) continue
    if (subLower === cleanIg || subLower.startsWith(cleanIg + '/')) {
      throw new Error(tMain('err.safety.ignoredDirectory', { path: norm }))
    }
    if (!cleanIg.includes('/') && segmentsLower.includes(cleanIg)) {
      throw new Error(tMain('err.safety.ignoredDirectory', { path: norm }))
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
    throw new Error(tMain('err.safety.attachmentPathRequired', { path: norm }))
  }
  const ext = path.extname(norm).toLowerCase()
  if (!ALLOWED_RAW_ATTACHMENT_EXTS.has(ext)) {
    throw new Error(tMain('err.safety.unsupportedAttachmentExtension', { type: ext || path.basename(norm) }))
  }
  return abs
}

function getWorkspaceStateBase(stateDir: string, directory: string, vaultId: string): string {
  const id = assertSafeEntryId(vaultId, tMain('err.safety.workspaceIdLabel'))
  const base = assertInsideVault(stateDir, directory)
  const workspaceBase = assertInsideVault(base, id)
  if (pathCompareKey(workspaceBase) !== pathCompareKey(path.join(base, id))) {
    throw new Error(tMain('err.safety.invalidWorkspaceDirectory', { id }))
  }
  return workspaceBase
}

function getBackupBase(stateDir: string, vaultId: string): string {
  return getWorkspaceStateBase(stateDir, 'backups', vaultId)
}

function getTrashBase(stateDir: string, vaultId: string): string {
  return getWorkspaceStateBase(stateDir, 'trash', vaultId)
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
  try {
    fs.mkdirSync(filesDir, { recursive: true })
    const realRoot = resolveRealOrLexical(vaultRoot)
    const storedFiles = new Map<string, string>()
    for (const rel of relPaths.map(normalizeRelPath)) {
      const src = assertMaintenanceWritable(realRoot, rel)
      const safeRel = normalizeRelPath(path.relative(realRoot, src))
      const key = pathCompareKey(safeRel)
      if (storedFiles.has(key)) continue
      const stat = fs.statSync(src, { throwIfNoEntry: false })
      if (!stat) continue
      if (!stat.isFile()) throw new Error(tMain('err.safety.backupRequiresFile', { path: safeRel }))
      const dst = assertInsideVault(filesDir, safeRel)
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      fs.copyFileSync(src, dst)
      storedFiles.set(key, safeRel)
    }
    const meta: BackupSnapshot = {
      id,
      createdAt: new Date().toISOString(),
      reason,
      status: 'pending',
      files: [...storedFiles.values()]
    }
    writeFileAtomic(path.join(snapDir, 'meta.json'), JSON.stringify(meta, null, 2))
    return meta
  } catch (err) {
    fs.rmSync(snapDir, { recursive: true, force: true })
    throw err
  }
}

export function createSnapshotFromBuffers(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  entries: { relPath: string; content: string | Buffer; mode?: number }[],
  createdRelPaths: string[],
  reason: string,
  maxSnapshots = defaultMaxSnapshots
): BackupSnapshot {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const validatedEntries: { rel: string; content: string | Buffer; mode?: number }[] = []
  const storedSet = new Set<string>()

  for (const entry of entries) {
    const abs = assertSnapshotTarget(realRoot, entry.relPath)
    const safeRel = normalizeRelPath(path.relative(realRoot, abs))
    if (!safeRel || safeRel.startsWith('..') || storedSet.has(pathCompareKey(safeRel))) continue
    validatedEntries.push({ rel: safeRel, content: entry.content, mode: entry.mode })
    storedSet.add(pathCompareKey(safeRel))
  }

  const createdFiles: string[] = []
  const createdSet = new Set<string>()
  for (const rel of createdRelPaths) {
    const abs = assertSnapshotTarget(realRoot, rel)
    const safeRel = normalizeRelPath(path.relative(realRoot, abs))
    if (!safeRel || safeRel.startsWith('..') || storedSet.has(pathCompareKey(safeRel)) || createdSet.has(pathCompareKey(safeRel))) {
      continue
    }
    createdFiles.push(safeRel)
    createdSet.add(pathCompareKey(safeRel))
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

  let meta: BackupSnapshot
  try {
    fs.mkdirSync(filesDir, { recursive: true })
    const storedFiles: string[] = []
    for (const item of validatedEntries) {
      const dst = assertInsideVault(filesDir, item.rel)
      writeFileAtomic(dst, item.content, item.mode)
      storedFiles.push(item.rel)
    }

    meta = {
      id,
      createdAt: new Date().toISOString(),
      reason,
      status: 'committed',
      files: storedFiles,
      ...(createdFiles.length > 0 ? { createdFiles } : {})
    }
    writeFileAtomic(path.join(snapDir, 'meta.json'), JSON.stringify(meta, null, 2))
  } catch (err) {
    try {
      if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
  try {
    pruneSnapshots(stateDir, vaultId, maxSnapshots, meta.id)
  } catch (err) {
    console.warn('[snapshot] Could not prune old snapshots:', err)
  }
  return meta
}

let defaultMaxSnapshots = 50

export function setDefaultMaxSnapshots(limit: number): void {
  defaultMaxSnapshots = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 50
}

export function pruneSnapshots(stateDir: string, vaultId: string, maxSnapshots = defaultMaxSnapshots, keepId?: string): number {
  if (!maxSnapshots || maxSnapshots <= 0) return 0
  const base = getBackupBase(stateDir, vaultId)
  if (!fs.existsSync(base)) return 0
  const finalized = listSnapshots(stateDir, vaultId).filter((s) => s.status !== 'pending')
  if (finalized.length <= maxSnapshots) return 0
  const toDelete = finalized.filter((snap) => snap.id !== keepId).slice(keepId ? maxSnapshots - 1 : maxSnapshots)
  let removed = 0
  for (const snap of toDelete) {
    const safeId = assertSafeEntryId(snap.id, tMain('err.safety.snapshotIdLabel'))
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
  const safeId = assertSafeEntryId(snapshotId, tMain('err.safety.snapshotIdLabel'))
  const base = getBackupBase(stateDir, vaultId)
  const snapDir = assertInsideVault(base, safeId)
  const metaPath = path.join(snapDir, 'meta.json')
  if (!fs.existsSync(metaPath)) return
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
  const existingSet = new Set((meta.files ?? []).map((rel) => pathCompareKey(normalizeRelPath(rel))))
  const merged = new Map<string, string>()
  for (const rel of [...(meta.createdFiles ?? []), ...createdRelPaths]) {
    const clean = normalizeRelPath(rel)
    const key = pathCompareKey(clean)
    if (clean && !existingSet.has(key) && !merged.has(key)) merged.set(key, clean)
  }
  meta.createdFiles = [...merged.values()]
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2))
}

export function commitSnapshot(
  stateDir: string,
  vaultId: string,
  snapshotId: string,
  maxSnapshots = defaultMaxSnapshots
): void {
  const safeId = assertSafeEntryId(snapshotId, tMain('err.safety.snapshotIdLabel'))
  const base = getBackupBase(stateDir, vaultId)
  const snapDir = assertInsideVault(base, safeId)
  const metaPath = path.join(snapDir, 'meta.json')
  if (!fs.existsSync(metaPath)) return
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
  meta.status = 'committed'
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2))
  try {
    pruneSnapshots(stateDir, vaultId, maxSnapshots, safeId)
  } catch (err) {
    console.warn('[safety] Failed to prune old snapshots after commit:', err)
  }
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
  const safeId = assertSafeEntryId(snapshotId, tMain('err.safety.snapshotIdLabel'))
  const base = getBackupBase(stateDir, vaultId)
  const snapDir = assertInsideVault(base, safeId)
  const metaPath = path.join(snapDir, 'meta.json')
  if (!fs.existsSync(metaPath)) {
    throw new Error(tMain('err.safety.snapshotMissing', { id: snapshotId }))
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as BackupSnapshot
  const filesDir = path.join(snapDir, 'files')

  const errors: unknown[] = []
  const plan = new Map<string, { rel: string; src: string; dst: string }>()
  for (const rel of meta.files ?? []) {
    try {
      const src = assertInsideVault(filesDir, rel)
      if (!fs.statSync(src, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(tMain('err.safety.snapshotFileMissing', { path: rel }))
      }
      const dst = assertSnapshotTarget(vaultRoot, rel)
      const dstStat = fs.lstatSync(dst, { throwIfNoEntry: false })
      if (dstStat && !dstStat.isFile()) {
        throw new Error(tMain('err.safety.overwriteRequiresFile', { path: rel }))
      }
      plan.set(pathCompareKey(dst), { rel, src, dst })
    } catch (err) {
      errors.push(err)
    }
  }

  const removePlan = new Map<string, { rel: string; dst: string }>()
  for (const rel of meta.createdFiles ?? []) {
    try {
      const dst = assertSnapshotTarget(vaultRoot, rel)
      const key = pathCompareKey(dst)
      if (plan.has(key)) continue
      const stat = fs.lstatSync(dst, { throwIfNoEntry: false })
      if (!stat) continue
      if (!stat.isFile()) throw new Error(tMain('err.safety.removeRequiresFile', { path: rel }))
      removePlan.set(key, { rel, dst })
    } catch (err) {
      errors.push(err)
    }
  }

  const assertNoErrors = () => {
    if (errors.length > 0) throw new AggregateError(errors, errors.map(String).join('\n'))
  }
  assertNoErrors()

  const restored: string[] = []
  for (const step of plan.values()) {
    try {
      writeFileAtomic(step.dst, fs.readFileSync(step.src), fs.statSync(step.src).mode & 0o777)
      restored.push(step.rel)
    } catch (err) {
      errors.push(err)
    }
  }
  assertNoErrors()

  const removed: string[] = []
  for (const step of removePlan.values()) {
    try {
      fs.rmSync(step.dst, { force: true })
      removed.push(step.rel)
    } catch (err) {
      errors.push(err)
    }
  }
  assertNoErrors()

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
    throw new Error(tMain('err.safety.sourceMissing', { path: rawRelPath }))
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
  const attachmentTrashPath = path.join(trashDir, 'attachment.bin')
  fs.mkdirSync(trashDir, { recursive: true })
  moveFileSafe(abs, payloadPath)

  let archivedAttachmentRel: string | undefined
  let archivedAttachmentSize: number | undefined
  let movedAttachFrom: string | undefined
  if (opts?.attachmentRelPath) {
    try {
      const attachAbs = assertRawAttachmentPath(realRoot, opts.attachmentRelPath)
      if (fs.existsSync(attachAbs) && fs.statSync(attachAbs).isFile()) {
        const attachSize = fs.statSync(attachAbs).size
        const attachRel = normalizeRelPath(path.relative(realRoot, attachAbs))
        moveFileSafe(attachAbs, attachmentTrashPath)
        archivedAttachmentSize = attachSize
        archivedAttachmentRel = attachRel
        movedAttachFrom = attachAbs
      }
    } catch {
      // ignore invalid or locked attachment during soft delete without recording false metadata
    }
  }

  const item: TrashItem = {
    id,
    deletedAt: new Date().toISOString(),
    originalRelPath: normRel,
    size: stat.size,
    ...(archivedAttachmentRel ? { attachmentRelPath: archivedAttachmentRel, attachmentSize: archivedAttachmentSize } : {})
  }
  try {
    writeFileAtomic(path.join(trashDir, 'meta.json'), JSON.stringify(item, null, 2))
  } catch (err) {
    try {
      if (movedAttachFrom && fs.existsSync(attachmentTrashPath)) {
        moveFileSafe(attachmentTrashPath, movedAttachFrom)
      }
      if (fs.existsSync(payloadPath)) {
        moveFileSafe(payloadPath, abs)
      }
      fs.rmSync(trashDir, { recursive: true, force: true })
    } catch {
      // best-effort rollback
    }
    throw err
  }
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
  const safeId = assertSafeEntryId(trashId, tMain('err.safety.trashIdLabel'))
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
  const safeId = assertSafeEntryId(trashId, tMain('err.safety.trashIdLabel'))
  const base = getTrashBase(stateDir, vaultId)
  const trashDir = assertInsideVault(base, safeId)
  const metaPath = path.join(trashDir, 'meta.json')
  const payloadPath = path.join(trashDir, 'payload.md')
  if (!fs.existsSync(metaPath) || !fs.existsSync(payloadPath)) {
    throw new Error(tMain('err.safety.trashItemMissing', { id: trashId }))
  }
  const item = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TrashItem
  const dst = assertRawMarkdownPath(vaultRoot, item.originalRelPath, ignoredRawDirs)
  if (fs.existsSync(dst)) {
    throw new Error(tMain('err.safety.destinationFileExists', { path: item.originalRelPath }))
  }
  const attachPayload = path.join(trashDir, 'attachment.bin')
  let attachDst: string | undefined
  if (item.attachmentRelPath && fs.existsSync(attachPayload)) {
    attachDst = assertRawAttachmentPath(vaultRoot, item.attachmentRelPath)
    if (fs.existsSync(attachDst)) {
      throw new Error(tMain('err.safety.destinationAttachmentExists', { path: item.attachmentRelPath }))
    }
  }

  moveFileSafe(payloadPath, dst)
  try {
    if (attachDst) moveFileSafe(attachPayload, attachDst)
  } catch (err) {
    try {
      moveFileSafe(dst, payloadPath)
    } catch (rollbackError) {
      throw new AggregateError([err, rollbackError], `${err}\n${rollbackError}`)
    }
    throw err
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

  const visible = maskCodeBlocks(afterFm)
  const anchor = /\n---\s*\n+(?=## \[\d{4}-)/.exec(visible)
  const firstEntryMatch = /^## \[\d{4}-/m.exec(visible)

  let updated: string
  if (anchor && (!firstEntryMatch || anchor.index < firstEntryMatch.index)) {
    const insertPos = fmEndPos + anchor.index + anchor[0].length
    updated = content.slice(0, insertPos) + entry + content.slice(insertPos)
  } else if (firstEntryMatch) {
    const insertPos = fmEndPos + firstEntryMatch.index
    const prefix = content.slice(0, insertPos).replace(/\n*$/, '\n\n')
    updated = prefix + entry + content.slice(insertPos)
  } else {
    const headerDivider = /\n---[ \t]*(?:\n|$)/.exec(visible)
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
    throw new Error(tMain('err.safety.gitRepositoryMissing'))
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
