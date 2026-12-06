import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { SyncQueueItem, SyncResult } from '@shared/types'
import { extractOutlineHeadings, extractWikiLinks, parseMarkdownDoc, serializeMarkdownDoc } from './markdown-codec'
import {
  isIgnoredRawRel,
  loadRawManifest,
  previewRawDeleteImpact,
  saveRawManifest,
  scanRawMarkdownFiles,
  sha256File
} from './raw-manager'
import {
  assertMaintenanceWritable,
  assertRawMarkdownPath,
  commitSnapshot,
  createSnapshot,
  formatDateYYYYMMDD,
  normalizeRelPath,
  pathCompareKey,
  prependLogEntry,
  recordSnapshotCreatedFiles,
  resolveRealOrLexical,
  writeFileAtomic
} from './safety'
import { listWikiPages, previewIndexSync, runWikiHealthCheck } from './wiki-engine'

export class SingleWriterQueue {
  private tail: Promise<void> = Promise.resolve()

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn)
    this.tail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}

export const globalWriteQueue = new SingleWriterQueue()

function buildSourceSlug(rawRelPath: string): string {
  const base = path.basename(rawRelPath).replace(/\.md$/i, '').normalize('NFC')
  const cleaned = base.replace(/[/:*?"<>|]/g, '-').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `source-${crypto.createHash('sha1').update(rawRelPath).digest('hex').slice(0, 6)}`
  }
  return cleaned
}

function resolveUniqueSourceRel(vaultRoot: string, rawRelPath: string): string {
  const baseSlug = buildSourceSlug(rawRelPath)
  const curLower = normalizeRelPath(rawRelPath).toLowerCase()

  const belongsToCurrentRaw = (absPath: string): boolean => {
    try {
      const prev = parseMarkdownDoc(fs.readFileSync(absPath, 'utf-8'))
      const prevSrcs = Array.isArray(prev.frontmatter.sources)
        ? prev.frontmatter.sources.map((s) => normalizeRelPath(String(s)).toLowerCase())
        : []
      return prevSrcs.includes(curLower)
    } catch {
      return false
    }
  }

  const primaryRel = `wiki/sources/${baseSlug}.md`
  const primaryAbs = assertMaintenanceWritable(vaultRoot, primaryRel)
  if (!fs.existsSync(primaryAbs) || belongsToCurrentRaw(primaryAbs)) {
    return primaryRel
  }

  const hash8 = crypto.createHash('sha1').update(curLower).digest('hex').slice(0, 8)
  for (let suffix = 0; suffix < 20; suffix++) {
    const candRel =
      suffix === 0
        ? `wiki/sources/${baseSlug}-${hash8}.md`
        : `wiki/sources/${baseSlug}-${hash8}-${suffix}.md`
    const candAbs = assertMaintenanceWritable(vaultRoot, candRel)
    if (!fs.existsSync(candAbs) || belongsToCurrentRaw(candAbs)) {
      return candRel
    }
  }
  return `wiki/sources/${baseSlug}-${hash8}.md`
}

function extractLeadSummary(body: string): string[] {
  const withoutCode = body.replace(/```[\s\S]*?```/g, '')
  const lines: string[] = []
  for (const rawLine of withoutCode.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('---') || line.startsWith('<!--')) continue
    const clean = line.replace(/^[-*>]\s+/, '').trim()
    if (clean.length >= 8) {
      lines.push(clean.slice(0, 180))
      if (lines.length >= 4) break
    }
  }
  return lines
}

function countTargetOccurrences(hayLower: string, nameLower: string): number {
  const startsAscii = /^[a-z0-9]/.test(nameLower)
  const endsAscii = /[a-z0-9]$/.test(nameLower)
  if (!startsAscii && !endsAscii) {
    let count = 0
    let idx = 0
    while ((idx = hayLower.indexOf(nameLower, idx)) !== -1) {
      count++
      idx += nameLower.length
      if (count >= 10) break
    }
    return count
  }
  const pattern = `${startsAscii ? '(?<![a-z0-9])' : ''}${escapeRegExp(nameLower)}${endsAscii ? '(?![a-z0-9])' : ''}`
  const re = new RegExp(pattern, 'g')
  let count = 0
  while (re.exec(hayLower) !== null) {
    count++
    if (count >= 10) break
  }
  return count
}

function findMatchingWikiTargets(
  vaultRoot: string,
  textToSearch: string,
  excludeCategories = new Set(['sources', 'maps', 'root'])
): { name: string; relPath: string }[] {
  const pages = listWikiPages(vaultRoot)
  const hay = textToSearch.normalize('NFC').toLowerCase()
  const scored: { name: string; relPath: string; score: number }[] = []

  const candidates = pages.filter(
    (p) => !p.archived && !excludeCategories.has(p.category) && p.name.length >= 2
  )

  for (const p of candidates) {
    const nameLower = p.name.normalize('NFC').toLowerCase()
    const hits = countTargetOccurrences(hay, nameLower)
    if (hits > 0) {
      scored.push({
        name: p.name,
        relPath: p.relPath,
        score: hits * 2 + Math.min(nameLower.length, 10)
      })
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ name, relPath }) => ({ name, relPath }))
}

function extractCandidateConcepts(body: string, existingNamesLower: Set<string>): string[] {
  const headings = extractOutlineHeadings(body).map((h) => h.text.trim())
  const candidates = new Set<string>()
  for (const h of headings) {
    const clean = h.replace(/^[0-9.、\s]+/, '').trim()
    if (clean.length >= 2 && clean.length <= 28 && !existingNamesLower.has(clean.toLowerCase())) {
      candidates.add(clean)
    }
  }
  return Array.from(candidates).slice(0, 6)
}

function upsertAnchorBlock(content: string, rawRelPath: string, blockInner: string): string {
  const normBody = content.replace(/\r\n/g, '\n')
  const startTag = `<!-- src:${rawRelPath} -->`
  const endTag = `<!-- /src:${rawRelPath} -->`
  const wrapped = `${startTag}\n${blockInner.trimEnd()}\n${endTag}`
  const re = new RegExp(
    `<!--\\s*src:${escapeRegExp(rawRelPath)}\\s*-->[\\s\\S]*?<!--\\s*/src:${escapeRegExp(rawRelPath)}\\s*-->`,
    'gi'
  )
  if (re.test(normBody)) {
    return normBody.replace(re, () => wrapped)
  }
  const sep = normBody.endsWith('\n\n') ? '' : normBody.endsWith('\n') ? '\n' : '\n\n'
  return `${normBody}${sep}${wrapped}\n`
}

function removeAnchorBlock(content: string, rawRelPath: string): { next: string; removed: boolean } {
  const normBody = content.replace(/\r\n/g, '\n')
  const re = new RegExp(
    `(?:\\r?\\n)*<!--\\s*src:${escapeRegExp(rawRelPath)}\\s*-->[\\s\\S]*?<!--\\s*/src:${escapeRegExp(rawRelPath)}\\s*-->(?:\\r?\\n)*`,
    'gi'
  )
  const next = normBody.replace(re, '\n\n')
  return { next: next.replace(/\n{3,}/g, '\n\n'), removed: next !== normBody }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function processAddedOrModifiedRaw(
  vaultRoot: string,
  rawRelPath: string,
  kind: 'added' | 'modified',
  createdSources: string[],
  updatedPages: string[],
  candidateConcepts: string[],
  ignoredRawDirs?: string[],
  onBeforeWriteWiki?: (relPath: string) => void
): void {
  const absRaw = assertRawMarkdownPath(vaultRoot, rawRelPath, ignoredRawDirs)
  if (!fs.existsSync(absRaw) || !fs.statSync(absRaw).isFile()) return
  const rawContent = fs.readFileSync(absRaw, 'utf-8')
  const { frontmatter: rawFm, body: rawBody } = parseMarkdownDoc(rawContent)
  const today = formatDateYYYYMMDD()

  const sourceRel = resolveUniqueSourceRel(vaultRoot, rawRelPath)
  const slug = path.basename(sourceRel).replace(/\.md$/i, '')
  const title = String(rawFm.title ?? buildSourceSlug(rawRelPath))
  const headings = extractOutlineHeadings(rawBody)
  const leads = extractLeadSummary(rawBody)
  const matchedTargets = findMatchingWikiTargets(vaultRoot, `${title}\n${rawBody}`)
  const existingNames = new Set(listWikiPages(vaultRoot).map((p) => p.name.toLowerCase()))
  const candidates = extractCandidateConcepts(rawBody, existingNames)
  candidateConcepts.push(...candidates)

  const sourceAbs = assertMaintenanceWritable(vaultRoot, sourceRel)
  const existedBefore = fs.existsSync(sourceAbs)
  let existingCreated = today
  if (existedBefore) {
    const prev = parseMarkdownDoc(fs.readFileSync(sourceAbs, 'utf-8'))
    if (prev.frontmatter.created) existingCreated = String(prev.frontmatter.created)
  }

  const outlineMd =
    headings.length > 0
      ? headings.slice(0, 12).map((h) => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`).join('\n')
      : '- （正文无分节标题）'
  const leadsMd =
    leads.length > 0
      ? leads.map((l) => `- ${l}`).join('\n')
      : '- （正文暂无可抽取段落，可调用 OpenCode 深度精修）'
  const linksMd =
    matchedTargets.length > 0
      ? matchedTargets.map((t) => `- [[${t.name}]]`).join('\n')
      : '- （暂未命中已有实体/概念页）'
  const candMd =
    candidates.length > 0
      ? `\n## 候选概念（按自下而上原则暂不建独立页）\n\n${candidates.map((c) => `- ${c}`).join('\n')}\n`
      : ''

  const sourceBody = `# ${title}

> 原始资料：[[${rawRelPath.replace(/\.md$/i, '')}]] · 自动编译整理（可随时使用 OpenCode 深度融合精修）

## 结构大纲

${outlineMd}

## 核心摘要

${leadsMd}

## 关联已有页面

${linksMd}
${candMd}`

  const tags = Array.isArray(rawFm.tags) ? rawFm.tags.filter((t) => t !== 'clippings') : []
  const sourceDoc = serializeMarkdownDoc(
    {
      title,
      type: 'source',
      tags: Array.from(new Set(['wiki/source', ...tags])),
      sources: [rawRelPath],
      created: existingCreated,
      updated: today,
      confidence: 'medium'
    },
    sourceBody
  )
  onBeforeWriteWiki?.(sourceRel)
  writeFileAtomic(sourceAbs, sourceDoc)
  if (existedBefore) updatedPages.push(sourceRel)
  else createdSources.push(sourceRel)

  // Upsert anchored citation block in matched existing entity/concept pages (never create new entity pages!)
  const snippet = leads[0] ?? title
  const topMatched = matchedTargets.slice(0, 4)
  const topMatchedRels = new Set(topMatched.map((t) => t.relPath))
  for (const target of topMatched) {
    const targetAbs = assertMaintenanceWritable(vaultRoot, target.relPath)
    const rawTarget = fs.readFileSync(targetAbs, 'utf-8')
    const parsed = parseMarkdownDoc(rawTarget)
    const srcs = Array.isArray(parsed.frontmatter.sources) ? [...parsed.frontmatter.sources] : []
    if (!srcs.includes(slug) && !srcs.includes(rawRelPath)) {
      srcs.push(slug)
    }
    parsed.frontmatter.sources = srcs
    parsed.frontmatter.updated = today

    const blockInner = `### 来源补充：[[${slug}]]（${today}）\n\n- ${snippet}`
    const nextBody = upsertAnchorBlock(parsed.body, rawRelPath, blockInner)
    onBeforeWriteWiki?.(target.relPath)
    writeFileAtomic(targetAbs, serializeMarkdownDoc(parsed.frontmatter, nextBody))
    if (!updatedPages.includes(target.relPath)) updatedPages.push(target.relPath)
  }

  // On modification, reclaim stale anchor blocks from pages that no longer match this raw file
  if (kind === 'modified') {
    const allWiki = listWikiPages(vaultRoot)
    for (const p of allWiki) {
      if (p.relPath === sourceRel || topMatchedRels.has(p.relPath)) continue
      const abs = assertMaintenanceWritable(vaultRoot, p.relPath)
      const raw = fs.readFileSync(abs, 'utf-8')
      const parsed = parseMarkdownDoc(raw)
      const anchorRes = removeAnchorBlock(parsed.body, rawRelPath)
      if (anchorRes.removed) {
        const sourceKeys = new Set([slug.toLowerCase(), rawRelPath.toLowerCase()])
        if (Array.isArray(parsed.frontmatter.sources)) {
          parsed.frontmatter.sources = parsed.frontmatter.sources.filter((source) =>
            !sourceKeys.has(normalizeRelPath(source).toLowerCase())
          )
        }
        parsed.frontmatter.updated = today
        onBeforeWriteWiki?.(p.relPath)
        writeFileAtomic(abs, serializeMarkdownDoc(parsed.frontmatter, anchorRes.next))
        if (!updatedPages.includes(p.relPath)) updatedPages.push(p.relPath)
      }
    }
  }
}

function processDeletedRaw(
  vaultRoot: string,
  rawRelPath: string,
  deletedSources: string[],
  updatedPages: string[],
  legacyFlaggedPages: string[],
  onBeforeWriteWiki?: (relPath: string) => void,
  ignoredRawDirs?: string[]
): void {
  const impact = previewRawDeleteImpact(vaultRoot, rawRelPath, ignoredRawDirs)
  const today = formatDateYYYYMMDD()

  // Option A: delete wiki/sources/ pages originating solely from this raw file
  const deletedSourceNames = new Set<string>()
  for (const sp of impact.sourcePagesToDelete) {
    const abs = assertMaintenanceWritable(vaultRoot, sp.relPath)
    if (fs.existsSync(abs)) {
      onBeforeWriteWiki?.(sp.relPath)
      fs.unlinkSync(abs)
      deletedSources.push(sp.relPath)
      deletedSourceNames.add(sp.name.toLowerCase())
    }
  }

  // Strip anchor blocks and dead links from all remaining wiki pages
  const remaining = listWikiPages(vaultRoot)
  const rawBaseNoExt = path.basename(rawRelPath).replace(/\.md$/i, '').toLowerCase()
  const otherSameNameExists = scanRawMarkdownFiles(vaultRoot, ignoredRawDirs).some(
    (f) =>
      f.relPath.toLowerCase() !== rawRelPath.toLowerCase() &&
      path.basename(f.relPath).replace(/\.md$/i, '').toLowerCase() === rawBaseNoExt
  )

  for (const p of remaining) {
    const abs = assertMaintenanceWritable(vaultRoot, p.relPath)
    const raw = fs.readFileSync(abs, 'utf-8')
    const parsed = parseMarkdownDoc(raw)
    let body = parsed.body
    let changed = false

    const anchorRes = removeAnchorBlock(body, rawRelPath)
    if (anchorRes.removed) {
      body = anchorRes.next
      changed = true
    }

    // Remove direct raw wikilinks pointing to the deleted raw file
    const rawNoExt = rawRelPath.replace(/\.md$/i, '')
    const rawLinkRe = new RegExp(`\\[\\[${escapeRegExp(rawNoExt)}(?:\\.md)?(?:\\|([^\\]]*))?\\]\\]`, 'gi')
    if (rawLinkRe.test(body)) {
      body = body.replace(rawLinkRe, (_m, alias) => alias || `${rawBaseNoExt}（已移除）`)
      changed = true
    }

    if (Array.isArray(parsed.frontmatter.sources)) {
      const nextSrcs = parsed.frontmatter.sources.filter((s) => {
        const sl = normalizeRelPath(s).toLowerCase()
        return (
          sl !== rawRelPath.toLowerCase() &&
          sl !== rawNoExt.toLowerCase() &&
          (otherSameNameExists || sl !== rawBaseNoExt) &&
          !deletedSourceNames.has(sl)
        )
      })
      if (nextSrcs.length !== parsed.frontmatter.sources.length) {
        parsed.frontmatter.sources = nextSrcs
        changed = true
      }
    }

    // Never blindly delete unanchored legacy sentences in body; flag them for OpenCode cleanup
    const remainingLinks = extractWikiLinks(serializeMarkdownDoc(parsed.frontmatter, body)).map((l) => l.toLowerCase())
    const stillReferencesDeletedSource = remainingLinks.some((l) => deletedSourceNames.has(l))

    if (changed) {
      parsed.frontmatter.updated = today
      onBeforeWriteWiki?.(p.relPath)
      writeFileAtomic(abs, serializeMarkdownDoc(parsed.frontmatter, body))
      updatedPages.push(p.relPath)
    }
    if (
      stillReferencesDeletedSource ||
      (!anchorRes.removed && impact.legacyNoAnchorPages.some((lp) => lp.relPath === p.relPath))
    ) {
      if (!legacyFlaggedPages.includes(p.relPath)) {
        legacyFlaggedPages.push(p.relPath)
      }
    }
  }
}

export async function executeL1SyncBatch(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  items: SyncQueueItem[],
  ignoredRawDirs?: string[],
  onBeforeWriteWiki?: (relPath: string) => void
): Promise<SyncResult> {
  return globalWriteQueue.run(async () => {
    const manifest = loadRawManifest(stateDir, vaultId)

    // Determine files to snapshot before mutating wiki/
    const toBackup = ['index.md', 'log.md']
    for (const p of listWikiPages(vaultRoot)) {
      toBackup.push(p.relPath)
    }
    const snap = createSnapshot(
      stateDir,
      vaultId,
      vaultRoot,
      toBackup,
      `Raw 联动同步 (${items.length} 项变更)`
    )

    const createdSources: string[] = []
    const updatedPages: string[] = []
    const deletedSources: string[] = []
    const legacyFlaggedPages: string[] = []
    const candidateConcepts: string[] = []

    const newRootFiles = ['index.md', 'log.md']
      .filter((rel) => !fs.existsSync(assertMaintenanceWritable(vaultRoot, rel)))
    try {
      for (const item of items) {
        const rel = normalizeRelPath(item.rawRelPath)
        if (!rel.toLowerCase().startsWith('raw/') || !rel.toLowerCase().endsWith('.md')) continue
        if (isIgnoredRawRel(rel, ignoredRawDirs)) continue
        if (item.kind === 'deleted') {
          processDeletedRaw(
            vaultRoot,
            rel,
            deletedSources,
            updatedPages,
            legacyFlaggedPages,
            onBeforeWriteWiki,
            ignoredRawDirs
          )
          for (const mk of Object.keys(manifest)) {
            if (mk.toLowerCase() === rel.toLowerCase()) delete manifest[mk]
          }
        } else {
          processAddedOrModifiedRaw(
            vaultRoot,
            rel,
            item.kind,
            createdSources,
            updatedPages,
            candidateConcepts,
            ignoredRawDirs,
            onBeforeWriteWiki
          )
          const abs = assertRawMarkdownPath(vaultRoot, rel, ignoredRawDirs)
          if (fs.existsSync(abs)) {
            const stat = fs.statSync(abs)
            for (const mk of Object.keys(manifest)) {
              if (mk !== rel && mk.toLowerCase() === rel.toLowerCase()) delete manifest[mk]
            }
            manifest[rel] = { size: stat.size, mtimeMs: stat.mtimeMs, sha256: sha256File(abs) }
          }
        }
      }

      // Sync index.md
      const indexPreview = previewIndexSync(vaultRoot)
      if (!indexPreview.inSync) {
        const indexAbs = assertMaintenanceWritable(vaultRoot, 'index.md')
        onBeforeWriteWiki?.('index.md')
        writeFileAtomic(indexAbs, indexPreview.proposedContent)
      }

      // Write log.md entry per Iron Rule 2
      const bullets: string[] = []
      if (createdSources.length > 0) bullets.push(`新增来源页 (${createdSources.length})：${createdSources.join(', ')}`)
      if (updatedPages.length > 0) bullets.push(`更新关联页 (${updatedPages.length})：${updatedPages.slice(0, 6).join(', ')}`)
      if (deletedSources.length > 0) bullets.push(`方案 A 级联删除来源页 (${deletedSources.length})：${deletedSources.join(', ')}`)
      if (legacyFlaggedPages.length > 0) bullets.push(`待 OpenCode 精修残句的老页 (${legacyFlaggedPages.length})：${legacyFlaggedPages.join(', ')}`)
      bullets.push('自动同步 index.md，未修改 `raw/` 任何文件')

      const affected = createdSources.length + updatedPages.length + deletedSources.length + 1
      const op = deletedSources.length > 0 && createdSources.length === 0 ? 'update' : 'ingest'
      onBeforeWriteWiki?.('log.md')
      prependLogEntry(
        vaultRoot,
        op,
        `Raw 变更自动联动 (${items.length} 项)`,
        bullets,
        affected
      )

      saveRawManifest(stateDir, vaultId, manifest)
    } finally {
      recordSnapshotCreatedFiles(stateDir, vaultId, snap.id, [
        ...createdSources,
        ...newRootFiles.filter((rel) => fs.existsSync(assertMaintenanceWritable(vaultRoot, rel)))
      ])
    }
    commitSnapshot(stateDir, vaultId, snap.id)

    const health = runWikiHealthCheck(vaultRoot, ignoredRawDirs)
    return {
      timestamp: new Date().toISOString(),
      processed: items,
      createdSources,
      updatedPages: Array.from(new Set(updatedPages)),
      deletedSources,
      legacyFlaggedPages: Array.from(new Set(legacyFlaggedPages)),
      candidateConcepts: Array.from(new Set(candidateConcepts)),
      snapshotId: snap.id,
      healthSummary: {
        broken: health.brokenLinks.maintainedBroken.length,
        errors: health.issues.length,
        orphans: health.orphans.length
      }
    }
  })
}

export class RawWatcherManager {
  private watchers: fs.FSWatcher[] = []
  private suppressed = new Map<string, number>()
  private pending = new Map<string, SyncQueueItem>()
  private settleTimers = new Map<string, NodeJS.Timeout>()
  private knownRawPaths = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private dirScanTimer: NodeJS.Timeout | null = null
  private currentVaultId: string | null = null
  private currentVaultRoot: string | null = null
  private ignoredDirs: string[] = []
  private stopped = true
  private startEpoch = 0
  private flushing = false
  private flushRequestedWhileBusy = false
  private manualFlushRequested = false
  private autoFlushPauseCount = 0
  private watchingRaw = false
  private watchingWiki = false
  private watcherRetries = new Map<'raw' | 'wiki', NodeJS.Timeout>()

  constructor(
    private stateDir: string,
    private getDebounceMs: () => number,
    private getSyncMode: () => 'auto' | 'queue',
    private onQueueUpdate: (queue: SyncQueueItem[]) => void,
    private onAutoSynced: (result: SyncResult) => void,
    private onOverflowPause: (count: number) => void,
    private onExternalWikiChange: (relPath: string, mtimeMs: number) => void,
    private settleMs = 400,
    private getOverflowThreshold: () => number = () => 20
  ) {}

  isWatchingWorkspace(vaultId: string): boolean {
    return !this.stopped && this.currentVaultId === vaultId
  }

  suppressPath(relPath: string, ttlMs = 3000): void {
    this.suppressed.set(normalizeRelPath(relPath).toLowerCase(), Date.now() + ttlMs)
  }

  private isSuppressed(relPath: string): boolean {
    const key = normalizeRelPath(relPath).toLowerCase()
    const exp = this.suppressed.get(key)
    if (!exp) return false
    if (Date.now() > exp) {
      this.suppressed.delete(key)
      return false
    }
    return true
  }

  getQueue(): SyncQueueItem[] {
    return Array.from(this.pending.values())
  }

  clearQueue(): void {
    this.pending.clear()
    if (this.timer) clearTimeout(this.timer)
    this.onQueueUpdate([])
  }

  async flushQueue(): Promise<SyncResult | null> {
    if (this.autoFlushPauseCount > 0 || !this.currentVaultId || !this.currentVaultRoot || this.pending.size === 0) return null
    if (this.flushing) {
      this.flushRequestedWhileBusy = true
      this.manualFlushRequested = true
      return null
    }
    this.flushing = true
    const vaultId = this.currentVaultId
    const vaultRoot = this.currentVaultRoot
    const epoch = this.startEpoch
    const batchEntries = Array.from(this.pending.entries())
    const items = batchEntries.map(([, item]) => item)
    for (const [k, item] of batchEntries) {
      if (this.pending.get(k) === item) {
        this.pending.delete(k)
      }
    }
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.onQueueUpdate(this.getQueue())

    let res: SyncResult | null = null
    try {
      res = await executeL1SyncBatch(
        this.stateDir,
        vaultId,
        vaultRoot,
        items,
        this.ignoredDirs,
        (wikiRel) => { if (epoch === this.startEpoch && !this.stopped) this.suppressPath(wikiRel) }
      )
      if (!this.stopped && epoch === this.startEpoch) {
        this.onQueueUpdate(this.getQueue())
        this.onAutoSynced(res)
      }
      return res
    } catch (err) {
      // Roll back items into pending if watcher is still on the same epoch and no newer item overwrote them
      if (!this.stopped && epoch === this.startEpoch) {
        for (const [k, item] of batchEntries) {
          if (!this.pending.has(k)) {
            this.pending.set(k, item)
          }
        }
        this.onQueueUpdate(this.getQueue())
      }
      throw err
    } finally {
      this.flushing = false
      const requested = this.flushRequestedWhileBusy
      const manual = this.manualFlushRequested
      this.flushRequestedWhileBusy = false
      this.manualFlushRequested = false
      if (requested && !this.stopped && this.autoFlushPauseCount === 0 && this.pending.size > 0) {
        if (manual) {
          void this.flushQueue().catch((err) => console.error('[raw-sync] Follow-up flush failed:', err))
        } else if (this.getSyncMode() === 'auto') {
          this.handleSyncPolicyChange()
        }
      }
    }
  }

  pauseAutoFlush(): void {
    this.autoFlushPauseCount++
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  resumeAutoFlush(): void {
    this.autoFlushPauseCount = Math.max(0, this.autoFlushPauseCount - 1)
    this.handleSyncPolicyChange()
  }

  handleSyncPolicyChange(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.stopped || this.autoFlushPauseCount > 0 || this.getSyncMode() !== 'auto' || !this.pending.size) return
    if (this.pending.size > Math.max(1, this.getOverflowThreshold())) {
      this.onOverflowPause(this.pending.size)
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.stopped || this.autoFlushPauseCount > 0 || this.getSyncMode() !== 'auto') return
      void this.flushQueue().catch((err) => {
        console.error('[raw-sync] flushQueue failed:', err)
      })
    }, this.getDebounceMs())
  }

  enqueue(relPath: string, kind: 'added' | 'modified' | 'deleted'): void {
    const norm = normalizeRelPath(relPath)
    if (kind === 'deleted') this.knownRawPaths.delete(norm)
    else this.knownRawPaths.add(norm)
    this.pending.set(norm, { rawRelPath: norm, kind, detectedAt: new Date().toISOString() })
    this.onQueueUpdate(this.getQueue())
    this.handleSyncPolicyChange()
  }

  private scheduleDirDiffScan(): void {
    if (this.dirScanTimer) clearTimeout(this.dirScanTimer)
    const epoch = this.startEpoch
    this.dirScanTimer = setTimeout(() => {
      this.dirScanTimer = null
      if (this.stopped || epoch !== this.startEpoch || !this.currentVaultRoot) return
      const currentFiles = scanRawMarkdownFiles(this.currentVaultRoot, this.ignoredDirs)
      const currentSet = new Set(currentFiles.map((f) => f.relPath))
      const currentKeySet = new Set(currentFiles.map((f) => pathCompareKey(f.relPath)))
      const knownKeySet = new Set(Array.from(this.knownRawPaths).map((p) => pathCompareKey(p)))
      for (const f of currentFiles) {
        if (!this.knownRawPaths.has(f.relPath) && !this.isSuppressed(f.relPath)) {
          const isCaseOnlyRename = knownKeySet.has(pathCompareKey(f.relPath))
          this.knownRawPaths.add(f.relPath)
          if (!isCaseOnlyRename) {
            this.enqueue(f.relPath, 'added')
          }
        }
      }
      for (const oldRel of Array.from(this.knownRawPaths)) {
        if (!currentSet.has(oldRel) && !this.isSuppressed(oldRel)) {
          this.knownRawPaths.delete(oldRel)
          if (!currentKeySet.has(pathCompareKey(oldRel))) {
            this.enqueue(oldRel, 'deleted')
          }
        }
      }
    }, this.settleMs)
  }

  private watchTarget(targetDir: string, prefix: 'raw' | 'wiki', myEpoch: number): void {
    if (!fs.existsSync(targetDir)) {
      this.retryWatch(targetDir, prefix, myEpoch)
      return
    }
    if (prefix === 'raw' && this.watchingRaw) return
    if (prefix === 'wiki' && this.watchingWiki) return

    const watcher = fs.watch(
      targetDir,
      { recursive: true, persistent: false },
      (_eventType, filename) => {
        if (this.stopped || myEpoch !== this.startEpoch) return
        if (!filename || filename === '.') {
          if (prefix === 'raw') this.scheduleDirDiffScan()
          return
        }
        const rawName = filename
        const subRel = normalizeRelPath(rawName)
        if (!subRel || subRel === '.') return
        const rel = `${prefix}/${subRel}`
        const segments = rel.split('/')
        if (segments.some((s) => s === '.git' || s === 'node_modules' || s.startsWith('.'))) return
        if (prefix === 'raw' && isIgnoredRawRel(subRel, this.ignoredDirs)) return
        const absPath = path.join(targetDir, rawName)
        let stat: fs.Stats | undefined
        try {
          stat = fs.lstatSync(absPath, { throwIfNoEntry: false })
        } catch {
          return
        }
        if (stat?.isDirectory() || !rel.toLowerCase().endsWith('.md')) {
          if (prefix === 'raw' && (!stat || stat.isDirectory())) this.scheduleDirDiffScan()
          return
        }
        if (this.isSuppressed(rel)) return

        const existingTimer = this.settleTimers.get(rel)
        if (existingTimer) clearTimeout(existingTimer)

        const timer = setTimeout(() => {
          this.settleTimers.delete(rel)
          if (this.stopped || myEpoch !== this.startEpoch || this.isSuppressed(rel)) return

          if (prefix === 'raw') {
            let isFile = false
            try {
              isFile = fs.lstatSync(absPath).isFile()
            } catch {
              isFile = false
            }
            if (isFile) {
              const kind = this.knownRawPaths.has(rel) ? 'modified' : 'added'
              this.knownRawPaths.add(rel)
              this.enqueue(rel, kind)
            } else if (this.knownRawPaths.has(rel)) {
              this.enqueue(rel, 'deleted')
            }
          } else {
            try {
              const stat = fs.statSync(absPath)
              if (stat.isFile()) {
                this.onExternalWikiChange(rel, stat.mtimeMs)
              }
            } catch {
              // file removed
            }
          }
        }, this.settleMs)

        this.settleTimers.set(rel, timer)
      }
    )
    watcher.on('error', () => {
      watcher.close()
      this.watchers = this.watchers.filter((entry) => entry !== watcher)
      if (this.stopped || myEpoch !== this.startEpoch) return
      if (prefix === 'raw') this.watchingRaw = false
      else this.watchingWiki = false
      this.retryWatch(targetDir, prefix, myEpoch)
    })
    this.watchers.push(watcher)
    if (prefix === 'raw') this.watchingRaw = true
    else this.watchingWiki = true
  }

  private retryWatch(targetDir: string, prefix: 'raw' | 'wiki', epoch: number): void {
    if (this.watcherRetries.has(prefix)) return
    const timer = setTimeout(() => {
      this.watcherRetries.delete(prefix)
      if (this.stopped || epoch !== this.startEpoch) return
      try {
        this.watchTarget(targetDir, prefix, epoch)
      } catch {
        this.retryWatch(targetDir, prefix, epoch)
        return
      }
      if (prefix === 'raw') this.scheduleDirDiffScan()
      if (!(prefix === 'raw' ? this.watchingRaw : this.watchingWiki)) this.retryWatch(targetDir, prefix, epoch)
    }, 1000)
    timer.unref()
    this.watcherRetries.set(prefix, timer)
  }

  ensureRawWatcher(): void {
    if (this.stopped || !this.currentVaultRoot || this.watchingRaw) return
    this.watchTarget(path.join(this.currentVaultRoot, 'raw'), 'raw', this.startEpoch)
  }

  async start(vaultId: string, vaultRoot: string, ignoredRawDirs: string[]): Promise<void> {
    const myEpoch = ++this.startEpoch
    await this.stop()
    if (myEpoch !== this.startEpoch) return
    this.stopped = false
    this.currentVaultId = vaultId
    const realRoot = resolveRealOrLexical(vaultRoot)
    this.currentVaultRoot = realRoot
    this.ignoredDirs = ignoredRawDirs

    for (const f of scanRawMarkdownFiles(vaultRoot, ignoredRawDirs)) {
      this.knownRawPaths.add(f.relPath)
    }

    this.watchTarget(path.join(realRoot, 'raw'), 'raw', myEpoch)
    this.watchTarget(path.join(realRoot, 'wiki'), 'wiki', myEpoch)
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.watchingRaw = false
    this.watchingWiki = false
    this.flushRequestedWhileBusy = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.dirScanTimer) clearTimeout(this.dirScanTimer)
    this.dirScanTimer = null
    for (const t of this.settleTimers.values()) {
      clearTimeout(t)
    }
    this.settleTimers.clear()
    for (const timer of this.watcherRetries.values()) clearTimeout(timer)
    this.watcherRetries.clear()
    this.pending.clear()
    this.knownRawPaths.clear()
    this.suppressed.clear()
    for (const w of this.watchers) {
      try {
        w.close()
      } catch {
        // Ignore close errors during shutdown
      }
    }
    this.watchers = []
    this.onQueueUpdate([])
  }
}
