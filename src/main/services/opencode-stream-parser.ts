import fs from 'node:fs'
import path from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { normalizeRelPath, pathCompareKey, resolveRealOrLexical } from './safety'
import { parseProposalReport } from '@shared/opencode-proposal'
import { translate, type AppLanguage } from '@shared/i18n'
import type {
  OpenCodeFileChange,
  OpenCodeRun,
  OpenCodeRunStep,
  OpenCodeRunUsage,
  OpenCodeStepKind
} from '@shared/types'

const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g

const SKIP_DIRS = new Set(['.git', 'node_modules', '.obsidian', '.trash', 'raw'])
const MAX_SNAPSHOT_FILE_BYTES = 512 * 1024
const MAX_SNAPSHOT_FILES = 2000
const MAX_DISPLAY_SNAPSHOT_BYTES = 32 * 1024 * 1024
const MAX_DIFF_CHARS = 64 * 1024
const MAX_FILE_CHANGES = 50
const MAX_STEPS = 200

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '')
}

export function toRelativeVaultPath(rawPath: string, vaultRoot: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  if (!path.isAbsolute(trimmed)) {
    return trimmed.split(path.sep).join('/')
  }
  const realRoot = resolveRealOrLexical(vaultRoot)
  const realTarget = resolveRealOrLexical(trimmed)
  const rel = path.relative(realRoot, realTarget)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return path.basename(trimmed) || trimmed
  }
  return rel.split(path.sep).join('/')
}

export function extractReportSummary(markdown: string, maxLen = 140): string {
  if (!markdown.trim()) return ''
  const parsed = parseProposalReport(markdown)
  if (parsed.source === 'structured' && parsed.summary) {
    return parsed.summary.length <= maxLen
      ? parsed.summary
      : `${parsed.summary.slice(0, maxLen).trimEnd()}…`
  }

  const sourceText = parsed.cleanMarkdown
  if (!sourceText.trim()) return ''
  const blocks = sourceText
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)

  for (const block of blocks) {
    // 跳过纯代码块或分隔线
    if (block.startsWith('```') || block.startsWith('~~~') || /^---+$/.test(block)) continue
    const cleaned = block
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .replace(/^[-*+]\s+/gm, '')
      .replace(/^\d+\.\s+/gm, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleaned) continue
    if (cleaned.length <= maxLen) return cleaned
    return `${cleaned.slice(0, maxLen).trimEnd()}…`
  }
  return ''
}

export function formatFriendlyError(raw: string, language: AppLanguage = 'zh-CN'): string {
  const cleaned = stripAnsi(raw).replace(/^\[error\]\s*/i, '').trim()
  if (!cleaned) {
    return translate(language, 'ocParser.friendlyError.default')
  }
  const lower = cleaned.toLowerCase()
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('invalid api key') || lower.includes('authentication')) {
    return translate(language, 'ocParser.friendlyError.auth', { detail: cleaned })
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return translate(language, 'ocParser.friendlyError.rateLimit', { detail: cleaned })
  }
  if (lower.includes('model not found') || lower.includes('unknown model') || lower.includes('does not exist')) {
    return translate(language, 'ocParser.friendlyError.modelNotFound', { detail: cleaned })
  }
  if (lower.includes('econnrefused') || lower.includes('enotfound') || lower.includes('etimedout') || lower.includes('network') || lower.includes('timeout')) {
    return translate(language, 'ocParser.friendlyError.network', { detail: cleaned })
  }
  return cleaned
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function asNumber(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function mapToolToStep(
  part: Record<string, unknown>,
  vaultRoot: string,
  language: AppLanguage = 'zh-CN'
): OpenCodeRunStep | null {
  const id = asString(part.id) || asString(part.partID) || `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const rawTool = asString(part.tool).toLowerCase() || 'other'
  const state = asRecord(part.state) ?? {}
  const rawStatus = asString(state.status)
  const status: OpenCodeRunStep['status'] =
    rawStatus === 'error' ? 'error' : rawStatus === 'running' || rawStatus === 'streaming' ? 'running' : 'completed'
  const input = asRecord(state.input) ?? {}
  const time = asRecord(state.time) ?? {}
  const start = asNumber(time.start)
  const end = asNumber(time.end)
  const durationMs = start > 0 && end >= start ? end - start : undefined
  const errorText = status === 'error' ? formatFriendlyError(asString(state.error), language) : undefined

  const rawFilePath = asString(input.filePath) || asString(input.path) || asString(input.file_path)
  const relTarget = rawFilePath ? toRelativeVaultPath(rawFilePath, vaultRoot) : ''

  let kind: OpenCodeStepKind = 'other'
  let label = translate(language, 'ocParser.step.default')
  let target: string | undefined = relTarget || undefined

  switch (rawTool) {
    case 'read':
      kind = 'read'
      label = translate(language, 'ocParser.step.read')
      break
    case 'edit':
    case 'patch':
    case 'apply_patch':
      kind = 'write'
      label = translate(language, 'ocParser.step.write')
      break
    case 'write':
      kind = 'write'
      label = translate(language, 'ocParser.step.create')
      break
    case 'glob':
    case 'list':
      kind = 'search'
      label = translate(language, 'ocParser.step.list')
      target = asString(input.pattern) || relTarget || translate(language, 'ocParser.step.listTargetDefault')
      break
    case 'grep':
      kind = 'search'
      label = translate(language, 'ocParser.step.search')
      target = asString(input.pattern) || asString(input.query) || relTarget || undefined
      break
    case 'shell':
    case 'bash':
      kind = 'command'
      label = translate(language, 'ocParser.step.command')
      // 严禁把原始 shell 命令行直接作为主文案展示
      target = asString(input.description) || translate(language, 'ocParser.step.commandTargetDefault')
      break
    case 'webfetch':
    case 'websearch':
      kind = 'web'
      label = translate(language, 'ocParser.step.web')
      target = asString(input.query) || asString(input.url) || undefined
      break
    case 'subagent':
    case 'task':
      kind = 'task'
      label = translate(language, 'ocParser.step.task')
      target = asString(input.description) || asString(input.agent) || undefined
      break
    case 'todowrite':
      kind = 'think'
      label = translate(language, 'ocParser.step.todo')
      target = undefined
      break
    default:
      kind = 'other'
      label = translate(language, 'ocParser.step.default')
      target = rawTool !== 'other' ? rawTool : undefined
      break
  }

  return {
    id,
    kind,
    label,
    target,
    status,
    durationMs,
    error: errorText
  }
}

export interface ParsedRunSnapshot {
  reportMarkdown: string
  summary: string
  steps: OpenCodeRunStep[]
  activeStepText: string
  usage: OpenCodeRunUsage
  errorMessage?: string
}

const MAX_LOG_LINES = 200
const MAX_TOTAL_DIFF_CHARS = 256 * 1024
const MAINTENANCE_ROOT_FILES = ['index.md', 'log.md', 'claude.md', 'SCHEMA.md']

export interface VaultTextSnapshotEntry {
  content: string
  mtimeMs: number
  size: number
}

export class OpenCodeJsonStreamParser {
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private fallbackLines: string[] = []
  private stderrLines: string[] = []
  private textSegments: { partId?: string; text: string }[] = []
  private steps: OpenCodeRunStep[] = []
  private stepIndexById = new Map<string, number>()
  private usage: OpenCodeRunUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cost: 0
  }
  private activeStepText: string
  private errorMessage: string | undefined

  constructor(
    private vaultRoot: string,
    private language: AppLanguage = 'zh-CN'
  ) {
    this.activeStepText = translate(language, 'ocParser.active.starting')
  }

  feedStdout(chunk: string): boolean {
    if (!chunk) return false
    this.stdoutBuffer += chunk
    let changed = false
    while (true) {
      const nlIdx = this.stdoutBuffer.indexOf('\n')
      if (nlIdx === -1) break
      const line = this.stdoutBuffer.slice(0, nlIdx).replace(/\r$/, '')
      this.stdoutBuffer = this.stdoutBuffer.slice(nlIdx + 1)
      if (this.processLine(line)) {
        changed = true
      }
    }
    return changed
  }

  feedStderr(chunk: string): boolean {
    if (!chunk) return false
    this.stderrBuffer += chunk
    let changed = false
    while (true) {
      const nlIdx = this.stderrBuffer.indexOf('\n')
      if (nlIdx === -1) break
      const line = stripAnsi(this.stderrBuffer.slice(0, nlIdx).replace(/\r$/, '')).trim()
      this.stderrBuffer = this.stderrBuffer.slice(nlIdx + 1)
      if (line) {
        this.pushBounded(this.stderrLines, line)
        changed = true
      }
    }
    return changed
  }

  flush(): boolean {
    let changed = false
    if (this.stdoutBuffer.trim()) {
      const rest = this.stdoutBuffer.replace(/\r$/, '')
      this.stdoutBuffer = ''
      if (this.processLine(rest)) {
        changed = true
      }
    }
    if (this.stderrBuffer.trim()) {
      const rest = stripAnsi(this.stderrBuffer.replace(/\r$/, '')).trim()
      this.stderrBuffer = ''
      if (rest) {
        this.pushBounded(this.stderrLines, rest)
        changed = true
      }
    }
    return changed
  }

  private pushBounded(arr: string[], line: string): void {
    arr.push(line)
    if (arr.length > MAX_LOG_LINES) {
      arr.splice(0, arr.length - MAX_LOG_LINES)
    }
  }

  private processLine(rawLine: string): boolean {
    const trimmed = stripAnsi(rawLine).trim()
    if (!trimmed) return false

    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      this.pushBounded(this.fallbackLines, trimmed)
      return true
    }

    const ev = asRecord(parsed)
    if (!ev) return false
    const type = asString(ev.type)
    if (!type) return false

    if (type === 'step_start') {
      this.activeStepText = translate(this.language, 'ocParser.active.planning')
      return true
    }

    if (type === 'tool_use') {
      const part = asRecord(ev.part)
      if (!part) return false
      const step = mapToolToStep(part, this.vaultRoot, this.language)
      if (!step) return false
      const existingIdx = this.stepIndexById.get(step.id)
      if (existingIdx !== undefined) {
        this.steps[existingIdx] = step
      } else if (this.steps.length < MAX_STEPS) {
        this.stepIndexById.set(step.id, this.steps.length)
        this.steps.push(step)
      }
      const targetText = step.target ? ` ${step.target}` : ''
      if (step.status === 'running') {
        this.activeStepText = translate(this.language, 'ocParser.active.runningTool', {
          label: step.label,
          target: targetText
        })
      } else if (step.status === 'error') {
        this.activeStepText = translate(this.language, 'ocParser.active.errorTool', {
          label: step.label,
          target: targetText
        })
      } else {
        this.activeStepText = translate(this.language, 'ocParser.active.doneTool', {
          label: step.label,
          target: targetText
        })
      }
      return true
    }

    if (type === 'text') {
      const part = asRecord(ev.part)
      const textVal = part ? (typeof part.text === 'string' ? part.text : '') : ''
      const partId = part ? asString(part.id) : ''
      if (textVal.trim() || (partId && textVal.length > 0)) {
        const last = this.textSegments[this.textSegments.length - 1]
        if (partId && last && last.partId === partId) {
          last.text += textVal
        } else {
          this.textSegments.push({ partId: partId || undefined, text: textVal })
        }
        this.activeStepText = translate(this.language, 'ocParser.active.writingReport')
        return true
      }
      return false
    }

    if (type === 'reasoning') {
      this.activeStepText = translate(this.language, 'ocParser.active.reasoning')
      return true
    }

    if (type === 'step_finish') {
      const part = asRecord(ev.part)
      if (!part) return false
      const tokens = asRecord(part.tokens)
      if (tokens) {
        this.usage.inputTokens += asNumber(tokens.input)
        this.usage.outputTokens += asNumber(tokens.output)
        const cache = asRecord(tokens.cache)
        if (cache) {
          this.usage.cacheReadTokens += asNumber(cache.read)
        }
      }
      this.usage.cost += asNumber(part.cost)
      return true
    }

    if (type === 'retry') {
      const attempt = asNumber(ev.attempt) || 1
      this.activeStepText = translate(this.language, 'ocParser.active.retrying', { attempt })
      return true
    }

    if (type === 'background_wait') {
      this.activeStepText = translate(this.language, 'ocParser.active.waitingFinish')
      return true
    }

    if (type === 'error') {
      const errObj = asRecord(ev.error)
      const msg =
        (typeof ev.error === 'string' ? ev.error : '') ||
        (errObj ? asString(errObj.message) : '') ||
        asString(ev.message)
      this.errorMessage = formatFriendlyError(msg, this.language)
      return true
    }

    return false
  }

  getSnapshot(isFailed = false): ParsedRunSnapshot {
    const joinedText = this.textSegments
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join('\n\n')
    const fallbackText = this.fallbackLines.join('\n').trim()
    const reportMarkdown = joinedText || (!isFailed ? fallbackText : '')
    const summary = extractReportSummary(reportMarkdown)

    let errorMessage = this.errorMessage
    if (isFailed && !errorMessage) {
      const rawErr = this.stderrLines.join('\n').trim() || fallbackText
      errorMessage = formatFriendlyError(rawErr, this.language)
    }

    return {
      reportMarkdown,
      summary,
      steps: this.steps.map((s) => ({ ...s })),
      activeStepText: this.activeStepText,
      usage: { ...this.usage },
      errorMessage
    }
  }
}

interface MaintenanceFile {
  relPath: string
  absPath: string
  mtimeMs: number
  size: number
  mode: number
}

function collectMaintenanceFiles(vaultRoot: string, rejectLinks = false): MaintenanceFile[] {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const items: MaintenanceFile[] = []
  const addFile = (absPath: string) => {
    const stat = fs.lstatSync(absPath, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink() && rejectLinks) throw new Error('Cannot back up linked maintenance path ' + absPath)
    if (stat?.isFile()) {
      items.push({
        relPath: normalizeRelPath(path.relative(realRoot, absPath)),
        absPath, mtimeMs: stat.mtimeMs, size: stat.size, mode: stat.mode & 0o777
      })
    }
  }
  const walk = (dir: string, markdownOnly: boolean) => {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink() && rejectLinks) throw new Error('Cannot back up linked maintenance directory ' + dir)
    if (!stat?.isDirectory()) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      if (SKIP_DIRS.has(entry.name.toLowerCase())) continue
      const abs = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        if (!rejectLinks) continue
        const targetStat = fs.statSync(abs, { throwIfNoEntry: false })
        if (markdownOnly && !targetStat?.isDirectory() && !/\.md$/i.test(entry.name)) {
          continue
        }
        throw new Error('Cannot back up linked maintenance path ' + abs)
      }
      if (entry.isDirectory()) {
        walk(abs, markdownOnly)
      } else if (entry.isFile() && (!markdownOnly || /\.md$/i.test(entry.name))) {
        addFile(abs)
      }
    }
  }

  // Confirm the root was readable, even if the maintenance directories were empty.
  fs.statSync(realRoot)
  for (const name of MAINTENANCE_ROOT_FILES) addFile(path.join(realRoot, name))
  walk(path.join(realRoot, 'wiki'), true)
  walk(path.join(realRoot, 'scripts'), false)
  return items.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

type DisplaySnapshot<T> = Map<string, T> & { existingPaths?: Map<string, MaintenanceFile> }

export function captureVaultTextSnapshot(vaultRoot: string): DisplaySnapshot<string> {
  const snapshot = captureVaultMetaSnapshot(vaultRoot)
  const text: DisplaySnapshot<string> = new Map([...snapshot].map(([rel, entry]) => [rel, entry.content]))
  text.existingPaths = snapshot.existingPaths
  return text
}

export function captureVaultMetaSnapshot(vaultRoot: string): DisplaySnapshot<VaultTextSnapshotEntry> {
  const result: DisplaySnapshot<VaultTextSnapshotEntry> = new Map()
  const files = collectMaintenanceFiles(vaultRoot)
  result.existingPaths = new Map(files.map((file) => [pathCompareKey(file.relPath), file]))
  let remainingBytes = MAX_DISPLAY_SNAPSHOT_BYTES
  for (const file of files) {
    if (result.size >= MAX_SNAPSHOT_FILES) break
    if (file.size > MAX_SNAPSHOT_FILE_BYTES || file.size > remainingBytes) continue
    const content = fs.readFileSync(file.absPath)
    if (content.length > remainingBytes || content.length > MAX_SNAPSHOT_FILE_BYTES) continue
    remainingBytes -= content.length
    result.set(file.relPath, { content: content.toString('utf8'), mtimeMs: file.mtimeMs, size: file.size })
  }
  return result
}

type BackupBaseline = Map<string, MaintenanceFile & { content: Buffer }>

export function captureMaintenanceBackupBaseline(vaultRoot: string): BackupBaseline {
  const files = collectMaintenanceFiles(vaultRoot, true)
  const maxBytes = 256 * 1024 * 1024
  let remainingBytes = maxBytes
  const baseline: BackupBaseline = new Map()
  for (const file of files) {
    if (file.size > remainingBytes) throw new Error(`Backup baseline exceeds ${maxBytes} bytes`)
    const content = fs.readFileSync(file.absPath)
    remainingBytes -= content.length
    if (remainingBytes < 0) throw new Error(`Backup baseline exceeds ${maxBytes} bytes`)
    baseline.set(pathCompareKey(file.relPath), { ...file, content })
  }
  return baseline
}

function buildWholeFileDiff(relPath: string, text: string, kind: 'added' | 'deleted'): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const count = lines.length
  const prefix = kind === 'added' ? '+' : '-'
  const hunk = kind === 'added' ? `@@ -0,0 +1,${count} @@` : `@@ -1,${count} +0,0 @@`
  const header = `Index: ${relPath}\n===================================================================\n--- ${relPath}\t修改前\n+++ ${relPath}\t修改后\n${hunk}`
  const body = lines.map((l) => `${prefix}${l}`).join('\n')
  return count > 0 ? `${header}\n${body}\n` : `${header}\n`
}

export function countDiffChanges(unifiedDiff: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  let inHunk = false
  for (const line of unifiedDiff.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

function truncateDiff(diffText: string, maxChars = MAX_DIFF_CHARS): string {
  if (diffText.length <= maxChars) return diffText
  return `${diffText.slice(0, maxChars)}\n\n...（差异内容过长，已截断显示）`
}

export function diffVaultSnapshots(
  before: DisplaySnapshot<string> | DisplaySnapshot<VaultTextSnapshotEntry>,
  vaultRoot: string
): OpenCodeFileChange[] {
  const afterMeta = collectMaintenanceFiles(vaultRoot)
  const afterMap = new Map(afterMeta.map((file) => [pathCompareKey(file.relPath), file]))
  const beforeEntries = new Map([...before].map(([rel, entry]) => [pathCompareKey(rel), { rel, entry }]))
  const paths = [...new Set([...beforeEntries.keys(), ...(before.existingPaths?.keys() ?? []), ...afterMap.keys()])].sort()
  const changes: OpenCodeFileChange[] = []
  let totalDiffChars = 0

  for (const key of paths) {
    if (changes.length >= MAX_FILE_CHANGES) break
    const entry = beforeEntries.get(key)
    const prevRaw = entry?.entry
    const afterFile = afterMap.get(key)
    const original = before.existingPaths?.get(key)
    const relPath = afterFile?.relPath ?? original?.relPath ?? entry?.rel
    if (!relPath) continue
    const prevContent = typeof prevRaw === 'string' ? prevRaw : prevRaw?.content
    const prevMeta = original ?? (typeof prevRaw === 'string' ? undefined : prevRaw)
    if (prevMeta && afterFile && prevMeta.mtimeMs === afterFile.mtimeMs && prevMeta.size === afterFile.size &&
      (!original || original.mode === afterFile.mode)) continue
    if ((afterFile && afterFile.size > MAX_SNAPSHOT_FILE_BYTES) || (original && prevContent === undefined)) {
      const kind = !afterFile ? 'deleted' : original || entry ? 'modified' : 'added'
      changes.push({ relPath, kind, additions: 0, deletions: 0, unifiedDiff: '' })
      continue
    }

    let nextContent: string | undefined
    if (afterFile) {
      try {
        nextContent = fs.readFileSync(afterFile.absPath, 'utf-8')
      } catch {
        continue
      }
    }

    const remainingBudget = Math.max(0, MAX_TOTAL_DIFF_CHARS - totalDiffChars)
    const perFileLimit = Math.min(MAX_DIFF_CHARS, remainingBudget)

    if (prevContent === undefined && nextContent !== undefined) {
      const rawDiff = buildWholeFileDiff(relPath, nextContent, 'added')
      const { additions, deletions } = countDiffChanges(rawDiff)
      const unifiedDiff = perFileLimit > 0 ? truncateDiff(rawDiff, perFileLimit) : '...（本任务总差异体量过大，已省略该文件详情）'
      totalDiffChars += unifiedDiff.length
      changes.push({ relPath, kind: 'added', additions, deletions, unifiedDiff })
    } else if (prevContent !== undefined && nextContent === undefined) {
      const rawDiff = buildWholeFileDiff(relPath, prevContent, 'deleted')
      const { additions, deletions } = countDiffChanges(rawDiff)
      const unifiedDiff = perFileLimit > 0 ? truncateDiff(rawDiff, perFileLimit) : '...（本任务总差异体量过大，已省略该文件详情）'
      totalDiffChars += unifiedDiff.length
      changes.push({ relPath, kind: 'deleted', additions, deletions, unifiedDiff })
    } else if (prevContent !== undefined && nextContent !== undefined && prevContent !== nextContent) {
      let rawDiff: string | undefined
      try {
        rawDiff = createTwoFilesPatch(relPath, relPath, prevContent, nextContent, '修改前', '修改后', {
          context: 3,
          timeout: 400,
          maxEditLength: 4000
        } as Parameters<typeof createTwoFilesPatch>[6])
      } catch {
        rawDiff = undefined
      }
      if (!rawDiff) {
        const prevLines = prevContent.split('\n').length
        const nextLines = nextContent.split('\n').length
        const fallback = `--- ${relPath}\t修改前\n+++ ${relPath}\t修改后\n@@ -1,${prevLines} +1,${nextLines} @@\n（文件变更体量较大，已自动降级省略逐行对比：原 ${prevLines} 行 → 现 ${nextLines} 行）`
        totalDiffChars += fallback.length
        changes.push({
          relPath,
          kind: 'modified',
          additions: Math.max(0, nextLines - prevLines),
          deletions: Math.max(0, prevLines - nextLines),
          unifiedDiff: fallback
        })
      } else {
        const { additions, deletions } = countDiffChanges(rawDiff)
        const unifiedDiff = perFileLimit > 0 ? truncateDiff(rawDiff, perFileLimit) : '...（本任务总差异体量过大，已省略该文件详情）'
        totalDiffChars += unifiedDiff.length
        changes.push({ relPath, kind: 'modified', additions, deletions, unifiedDiff })
      }
    }
  }

  return changes
}

export function collectMaintenanceSnapshotDelta(
  before: DisplaySnapshot<string> | DisplaySnapshot<VaultTextSnapshotEntry>,
  vaultRoot: string,
  fullBaseline?: BackupBaseline
): { modifiedOrDeleted: { relPath: string; content: string | Buffer; mode?: number }[]; added: string[] } {
  if (fullBaseline) {
    const afterFiles = collectMaintenanceFiles(vaultRoot, true)
    const after = new Map(afterFiles.map((file) => [pathCompareKey(file.relPath), file]))
    const modifiedOrDeleted = [...fullBaseline].flatMap(([key, original]) => {
      const current = after.get(key)
      if (current && current.mode === original.mode && current.size === original.size &&
        fs.readFileSync(current.absPath).equals(original.content)) return []
      return [{ relPath: current?.relPath ?? original.relPath, content: original.content, mode: original.mode }]
    })
    const added = afterFiles.filter((file) => !fullBaseline.has(pathCompareKey(file.relPath))).map((file) => file.relPath)
    return { modifiedOrDeleted, added }
  }
  const afterMeta = collectMaintenanceFiles(vaultRoot).filter((file) => file.size <= MAX_SNAPSHOT_FILE_BYTES).slice(0, MAX_SNAPSHOT_FILES)
  const afterMap = new Map(afterMeta.map((f) => [f.relPath, f]))
  const allPaths = Array.from(new Set([...before.keys(), ...afterMap.keys()])).sort()

  const modifiedOrDeleted: { relPath: string; content: string }[] = []
  const added: string[] = []

  for (const relPath of allPaths) {
    const prevRaw = before.get(relPath)
    const afterFile = afterMap.get(relPath)

    const prevContent =
      prevRaw === undefined ? undefined : typeof prevRaw === 'string' ? prevRaw : prevRaw.content
    const prevMeta = prevRaw !== undefined && typeof prevRaw !== 'string' ? prevRaw : null

    if (prevMeta && afterFile && prevMeta.mtimeMs === afterFile.mtimeMs && prevMeta.size === afterFile.size) {
      continue
    }

    if (prevContent === undefined && afterFile) {
      if (!before.existingPaths?.has(pathCompareKey(relPath))) added.push(relPath)
      continue
    }

    if (prevContent !== undefined && !afterFile) {
      modifiedOrDeleted.push({ relPath, content: prevContent })
      continue
    }

    if (prevContent !== undefined && afterFile) {
      try {
        const nextContent = fs.readFileSync(afterFile.absPath, 'utf-8')
        if (nextContent !== prevContent) {
          modifiedOrDeleted.push({ relPath, content: prevContent })
        }
      } catch {
        // ignore unreadable
      }
    }
  }

  return { modifiedOrDeleted, added }
}

export function normalizeLegacyRun(run: OpenCodeRun): OpenCodeRun {
  if (run.reportMarkdown !== undefined || run.steps !== undefined) {
    return run
  }
  const cleanedLines = stripAnsi(run.output || '')
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim()
      if (!t) return true
      if (/^\$\s+.+run\s+--standalone/.test(t)) return false
      if (t.startsWith('[cwd] ') || t.startsWith('[config] ')) return false
      if (/^\[done\]\s+exit code\s+/i.test(t)) return false
      if (t.startsWith('[cancelled] ')) return false
      return true
    })

  const errorLines: string[] = []
  const bodyLines: string[] = []
  for (const line of cleanedLines) {
    if (line.trim().startsWith('[error] ')) {
      errorLines.push(line.trim().replace(/^\[error\]\s*/, ''))
    } else {
      bodyLines.push(line)
    }
  }

  const rawBody = bodyLines.join('\n').trim()
  const errorMessage =
    run.status === 'error'
      ? formatFriendlyError(errorLines.join('\n') || rawBody)
      : undefined
  const reportMarkdown =
    run.status === 'error' && errorLines.length === 0 && errorMessage ? '' : rawBody

  return {
    ...run,
    reportMarkdown,
    summary: extractReportSummary(reportMarkdown),
    steps: [],
    fileChanges: [],
    errorMessage
  }
}
