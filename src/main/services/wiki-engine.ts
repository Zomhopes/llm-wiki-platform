import fs from 'node:fs'
import path from 'node:path'
import { createTwoFilesPatch } from 'diff'
import type {
  AppendLogInput,
  AppLanguage,
  BlindSpotItem,
  BrokenLinkItem,
  BrokenLinkReport,
  CategoryBreakdown,
  HealthIssue,
  HealthReport,
  IndexSyncPreview,
  LogDocumentData,
  LogEntry,
  OverviewStats,
  SearchHit,
  SynonymCandidate,
  WikiPageDetail,
  WikiPageSummary,
  WorkspaceInfo
} from '@shared/types'
import {
  extractWikiLinks,
  parseMarkdownDoc,
  restoreSyntaxFromCrepe,
  serializeMarkdownDoc
} from './markdown-codec'
import { isIgnoredRawRel } from './raw-manager'
import { getCategoryLabel, translate } from '@shared/i18n'
import { tMain } from './main-i18n'
import {
  assertInsideVault,
  assertMaintenanceWritable,
  commitSnapshot,
  createSnapshot,
  findUncommittedSnapshots,
  formatDateYYYYMMDD,
  getGitStatus,
  normalizeRelPath,
  prependLogEntry,
  recordSnapshotCreatedFiles,
  resolveRealOrLexical,
  writeFileAtomic
} from './safety'

const DIR_TO_TYPE: Record<string, string> = {
  entities: 'entity',
  concepts: 'concept',
  sources: 'source',
  comparisons: 'comparison',
  synthesis: 'synthesis',
  queries: 'query',
  maps: 'internal',
  '': 'internal'
}

const FOLDED_SOURCE_SUBDIRS = new Set(['wechat', 'csuft', 'frozen', 'c-language'])
const REQUIRED_FM_FIELDS = ['type', 'tags', 'created', 'updated'] as const
const PLACEHOLDER_TOKENS = ['...', 'XXX', '图片名', '对话记录-XXX']
const PLACEHOLDER_EXACT = new Set(['wikilink', '双链', '标题', '页面'])
const ASSET_EXTS = ['.md', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico', '.pdf', '.mp4', '.webm', '.mp3', '.wav', '']

function normNFC(s: string): string {
  return s.normalize('NFC').trim()
}

function normKey(s: string): string {
  return normNFC(s).toLowerCase()
}

function stripMdExt(s: string): string {
  return s.toLowerCase().endsWith('.md') ? s.slice(0, -3) : s
}

function walkMarkdownFiles(dir: string, ignoreDirs: Set<string> = new Set(['.git', '.obsidian', 'node_modules'])): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  const stack = [dir]
  while (stack.length > 0) {
    const cur = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!ignoreDirs.has(e.name)) {
          stack.push(path.join(cur, e.name))
        }
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
        out.push(path.join(cur, e.name))
      }
    }
  }
  return out.sort()
}

export function listWikiPages(vaultRoot: string): WikiPageSummary[] {
  const wikiDir = path.join(vaultRoot, 'wiki')
  if (!fs.existsSync(wikiDir)) return []
  const files = walkMarkdownFiles(wikiDir)
  return files.map((abs) => {
    const relFromWiki = normalizeRelPath(path.relative(wikiDir, abs))
    const parts = relFromWiki.split('/')
    const topdir = parts.length > 1 ? parts[0] : ''
    const subdir = parts.length > 2 ? parts[1] : ''
    const name = normNFC(path.basename(abs).replace(/\.md$/i, ''))
    const raw = fs.readFileSync(abs, 'utf-8')
    const { frontmatter } = parseMarkdownDoc(raw)
    const archived = frontmatter.archived === true
    const folded = topdir === 'sources' && FOLDED_SOURCE_SUBDIRS.has(subdir) && !archived
    return {
      name,
      relPath: normalizeRelPath(path.relative(vaultRoot, abs)),
      category: topdir || 'root',
      subdir,
      type: String(frontmatter.type ?? DIR_TO_TYPE[topdir] ?? ''),
      tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
      updated: String(frontmatter.updated ?? ''),
      created: String(frontmatter.created ?? ''),
      confidence: String(frontmatter.confidence ?? ''),
      archived,
      folded
    }
  })
}

function buildLinkResolver(_vaultRoot: string, pages: WikiPageSummary[]) {
  const byName = new Map<string, WikiPageSummary[]>()
  const byRel = new Map<string, WikiPageSummary>()
  const byWikiRel = new Map<string, WikiPageSummary>()

  for (const p of pages) {
    const k = normKey(p.name)
    const list = byName.get(k) ?? []
    list.push(p)
    byName.set(k, list)
    const relNoExt = normKey(stripMdExt(p.relPath))
    byRel.set(relNoExt, p)
    const wikiRel = relNoExt.startsWith('wiki/') ? relNoExt.slice('wiki/'.length) : relNoExt
    if (!byWikiRel.has(wikiRel)) byWikiRel.set(wikiRel, p)
  }

  const resolveAll = (rawTarget: string): WikiPageSummary[] => {
    const t = rawTarget.trim()
    if (!t || t.startsWith('#')) return []

    const tryLookup = (cand: string): WikiPageSummary[] => {
      const clean = normKey(stripMdExt(cand.replace(/\\/g, '/').replace(/^\/+/, '')))
      if (!clean) return []
      if (!clean.includes('/')) {
        return byName.get(clean) ?? []
      }
      const exact = byRel.get(clean) ?? byWikiRel.get(clean)
      return exact ? [exact] : []
    }

    // 1. 完整原文优先（保护 " #N" 后缀）
    const exact = tryLookup(t)
    if (exact.length > 0) return exact

    // 2. 锚点切分兜底
    if (t.includes('#')) {
      const head = t.split('#')[0].trim()
      if (head) {
        const headHit = tryLookup(head)
        if (headHit.length > 0) return headHit
      }
    }

    return []
  }

  const resolveOne = (rawTarget: string): WikiPageSummary | null => {
    const hits = resolveAll(rawTarget)
    return hits.length > 0 ? hits[0] : null
  }

  return { resolveOne, resolveAll }
}

export function readWikiPage(vaultRoot: string, relPath: string): WikiPageDetail {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const abs = assertInsideVault(realRoot, relPath)
  const cleanRel = normalizeRelPath(path.relative(realRoot, abs))
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(tMain('err.wiki.pageMissing', { path: cleanRel }))
  }
  const stat = fs.statSync(abs)
  const rawContent = fs.readFileSync(abs, 'utf-8')
  const { frontmatter, body } = parseMarkdownDoc(rawContent)

  const pages = listWikiPages(vaultRoot)
  const { resolveOne, resolveAll } = buildLinkResolver(vaultRoot, pages)

  const name = normNFC(path.basename(abs).replace(/\.md$/i, ''))
  const selfKey = normKey(name)

  // Outbound links
  const outboundNames = Array.from(new Set(extractWikiLinks(rawContent)))
  const outboundLinks = outboundNames.map((target) => {
    const found = resolveOne(target)
    return {
      name: target,
      relPath: found ? found.relPath : null
    }
  })

  // Inbound links across wiki/
  const inboundLinks: { name: string; relPath: string }[] = []
  for (const p of pages) {
    if (p.relPath === cleanRel) continue
    const content = fs.readFileSync(path.join(vaultRoot, p.relPath), 'utf-8')
    const links = extractWikiLinks(content)
    if (
      links.some((l) => {
        const resolved = resolveAll(l)
        if (resolved.length > 0) {
          return resolved.some((r) => r.relPath === cleanRel)
        }
        return !l.includes('/') && normKey(stripMdExt(l.split('#')[0])) === selfKey
      })
    ) {
      inboundLinks.push({ name: p.name, relPath: p.relPath })
    }
  }

  const wikiDir = resolveRealOrLexical(path.join(realRoot, 'wiki'))
  const relFromWiki = normalizeRelPath(path.relative(wikiDir, abs))
  const inWikiSubtree = !relFromWiki.startsWith('..') && relFromWiki !== '.'
  const parts = inWikiSubtree ? relFromWiki.split('/') : []
  const topdir = parts.length > 1 ? parts[0] : ''
  const subdir = parts.length > 2 ? parts[1] : ''

  return {
    name,
    relPath: cleanRel,
    category: topdir || 'root',
    subdir,
    type: String(frontmatter.type ?? DIR_TO_TYPE[topdir] ?? ''),
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
    updated: String(frontmatter.updated ?? ''),
    created: String(frontmatter.created ?? ''),
    confidence: String(frontmatter.confidence ?? ''),
    archived: frontmatter.archived === true,
    folded: topdir === 'sources' && FOLDED_SOURCE_SUBDIRS.has(subdir) && frontmatter.archived !== true,
    frontmatter,
    body,
    rawContent,
    inboundLinks,
    outboundLinks,
    diskMtimeMs: stat.mtimeMs
  }
}

export function saveWikiPage(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  relPath: string,
  contentOrParts: { rawContent?: string; frontmatter?: Record<string, unknown>; body?: string; fromCrepe?: boolean }
): WikiPageDetail {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const abs = assertMaintenanceWritable(realRoot, relPath)
  const cleanRel = normalizeRelPath(path.relative(realRoot, abs))
  const snap = createSnapshot(stateDir, vaultId, vaultRoot, [cleanRel], `编辑页面 ${cleanRel}`)

  let finalContent: string
  if (contentOrParts.rawContent !== undefined) {
    finalContent = contentOrParts.rawContent
  } else {
    const fm = { ...(contentOrParts.frontmatter ?? {}) }
    fm.updated = formatDateYYYYMMDD()
    const body = contentOrParts.fromCrepe
      ? restoreSyntaxFromCrepe(contentOrParts.body ?? '')
      : (contentOrParts.body ?? '')
    finalContent = serializeMarkdownDoc(fm, body)
  }

  writeFileAtomic(abs, finalContent)
  if (snap.files.length === 0) recordSnapshotCreatedFiles(stateDir, vaultId, snap.id, [cleanRel])
  commitSnapshot(stateDir, vaultId, snap.id)
  return readWikiPage(vaultRoot, cleanRel)
}

export function archiveWikiPage(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  relPath: string
): WikiPageDetail {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const abs = assertMaintenanceWritable(realRoot, relPath)
  const cleanRel = normalizeRelPath(path.relative(realRoot, abs))
  const snap = createSnapshot(stateDir, vaultId, vaultRoot, [cleanRel, 'log.md'], `归档页面 ${cleanRel}`)

  const raw = fs.readFileSync(abs, 'utf-8')
  const { frontmatter, body } = parseMarkdownDoc(raw)
  frontmatter.archived = true
  frontmatter.updated = formatDateYYYYMMDD()
  writeFileAtomic(abs, serializeMarkdownDoc(frontmatter, body))

  const pageName = path.basename(abs).replace(/\.md$/i, '')
  prependLogEntry(
    vaultRoot,
    'archive',
    `归档页面 ${pageName}`,
    [`为 \`${cleanRel}\` 标记 \`archived: true\`（保留历史记录不删除）`, '未修改 `raw/` 任何文件'],
    1
  )
  if (!snap.files.some((file) => file.toLowerCase() === 'log.md')) {
    recordSnapshotCreatedFiles(stateDir, vaultId, snap.id, ['log.md'])
  }
  commitSnapshot(stateDir, vaultId, snap.id)
  return readWikiPage(vaultRoot, cleanRel)
}

/**
 * 断链检测（忠实实现仓库 broken-link-detector.py v5 四重防护）
 */
export function runBrokenLinkDetector(vaultRoot: string): BrokenLinkReport {
  const vaultParent = path.dirname(vaultRoot)
  const basenameIndex = new Map<string, string>()

  const indexDir = (rootDir: string) => {
    for (const abs of walkMarkdownFiles(rootDir)) {
      const key = normKey(stripMdExt(path.basename(abs)))
      if (!basenameIndex.has(key)) {
        basenameIndex.set(key, abs)
      }
    }
  }
  const hasParentObsidian = fs.existsSync(path.join(vaultParent, '.obsidian'))
  indexDir(vaultRoot)
  if (hasParentObsidian) {
    indexDir(vaultParent)
  }

  const roots = hasParentObsidian ? [vaultRoot, vaultParent] : [vaultRoot]
  const wikiRoot = path.join(vaultRoot, 'wiki')

  const tryPathInRoot = (root: string, relCandidate: string): boolean => {
    const clean = normNFC(relCandidate).replace(/\\/g, '/').replace(/^\/+/, '')
    if (!clean) return false
    for (const ext of ASSET_EXTS) {
      try {
        const candidate = assertInsideVault(root, clean + ext)
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return true
      } catch {
        // ignore path traversal or invalid candidate
      }
    }
    return false
  }

  const tryPath = (t: string): boolean => {
    const nt = normNFC(t)
    if (!nt) return false
    for (const root of roots) {
      if (tryPathInRoot(root, nt)) return true
    }
    if (fs.existsSync(wikiRoot) && tryPathInRoot(wikiRoot, nt)) return true
    return false
  }

  const resolves = (rawTarget: string): boolean => {
    const t = rawTarget.trim()
    if (!t) return false
    // 0. 同页标题锚点（如 [[#核心结论]]）视为有效
    if (t.startsWith('#')) return true
    // 1. 完整原文优先（保护 " #N" 后缀）
    if (!t.includes('/') && basenameIndex.has(normKey(stripMdExt(t)))) {
      return true
    }
    if (tryPath(t)) return true
    // 2. 锚点切分兜底
    if (t.includes('#')) {
      const head = t.split('#')[0].trim()
      if (!head) return true
      if (!head.includes('/') && basenameIndex.has(normKey(stripMdExt(head)))) {
        return true
      }
      if (tryPath(head)) return true
    }
    return false
  }

  const maintainedBroken: BrokenLinkItem[] = []
  const exemptBroken: BrokenLinkItem[] = []
  let checked = 0

  const allFiles = walkMarkdownFiles(vaultRoot)
  for (const abs of allFiles) {
    const rel = normalizeRelPath(path.relative(vaultRoot, abs))
    if (rel === 'raw' || rel.startsWith('raw/')) continue
    const raw = fs.readFileSync(abs, 'utf-8')
    const links = extractWikiLinks(raw)
    for (const target of links) {
      if (
        PLACEHOLDER_TOKENS.some((p) => target.includes(p)) ||
        PLACEHOLDER_EXACT.has(normKey(target))
      ) {
        continue
      }
      checked++
      if (!resolves(target)) {
        if (rel === 'log.md') {
          exemptBroken.push({ file: rel, target, exempt: true })
        } else {
          maintainedBroken.push({ file: rel, target, exempt: false })
        }
      }
    }
  }

  return { checked, maintainedBroken, exemptBroken }
}

function parseIndexCatalog(indexText: string, resolvePage: (target: string) => WikiPageSummary | null): {
  counts: Map<string, number>
  declaredTotal: number | null
  sections: Map<string, string[]>
} {
  const normalized = indexText.replace(/\r\n/g, '\n')
  const start = normalized.indexOf('## 👤 Entities')
  const end = normalized.indexOf('## 📈 运维日志')
  const catalog = start >= 0 ? normalized.slice(start, end > start ? end : undefined) : normalized
  const counts = new Map<string, number>()
  const sections = new Map<string, string[]>()
  let curSection = 'unknown'

  const sectionHeaders: [string, string][] = [
    ['## 👤 Entities', 'entities'],
    ['## 🔬 Concepts', 'concepts'],
    ['## 🗺️ Maps', 'maps'],
    ['## 📚 Sources', 'sources'],
    ['## ⚖️ Comparisons', 'comparisons'],
    ['## 🧠 Synthesis', 'synthesis'],
    ['## 💬 Queries', 'queries'],
    ['## 📦 Archived', 'archived'],
    ['## 📂 Other', 'other']
  ]

  for (const line of catalog.split('\n')) {
    const matchedHdr = sectionHeaders.find(([prefix]) => line.startsWith(prefix))
    if (matchedHdr) {
      curSection = matchedHdr[1]
      if (!sections.has(curSection)) sections.set(curSection, [])
      continue
    }
    const m = /^- \[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(line)
    if (m) {
      const target = m[1].trim().replace(/\\/g, '/')
      const page = resolvePage(target)
      const k = normKey(page?.name ?? m[2]?.trim() ?? stripMdExt(path.posix.basename(target)))
      counts.set(k, (counts.get(k) ?? 0) + 1)
      const list = sections.get(curSection) ?? []
      list.push(k)
      sections.set(curSection, list)
    }
  }
  const tm = /\|\s*\*\*总计\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|/.exec(normalized)
  return {
    counts,
    declaredTotal: tm ? Number(tm[1]) : null,
    sections
  }
}

export function runWikiHealthCheck(
  vaultRoot: string,
  ignoredRawDirs?: string[],
  language: AppLanguage = 'zh-CN'
): HealthReport {
  const brokenLinks = runBrokenLinkDetector(vaultRoot)
  const pages = listWikiPages(vaultRoot)
  const { resolveAll } = buildLinkResolver(vaultRoot, pages)
  const issues: HealthIssue[] = []
  const inboundCount = new Map<string, number>()
  const pageLinksMap = new Map<string, Set<string>>()

  for (const p of pages) {
    const abs = path.join(vaultRoot, p.relPath)
    const raw = fs.readFileSync(abs, 'utf-8')
    const { frontmatter, hasFrontmatter, body } = parseMarkdownDoc(raw)

    if (!hasFrontmatter) {
      issues.push({
        kind: 'fm_missing',
        relPath: p.relPath,
        message: translate(language, 'engine.issue.fmMissing')
      })
    } else {
      const missing = REQUIRED_FM_FIELDS.filter((f) => !frontmatter[f])
      if (missing.length > 0) {
        issues.push({
          kind: 'fm_fields',
          relPath: p.relPath,
          message: translate(language, 'engine.issue.fmFields', { fields: missing.join(', ') })
        })
      }
      const topdir = p.category === 'root' ? '' : p.category
      const expected = DIR_TO_TYPE[topdir] ?? ''
      if (expected && frontmatter.type && String(frontmatter.type) !== expected) {
        issues.push({
          kind: 'type_mismatch',
          relPath: p.relPath,
          message: translate(language, 'engine.issue.typeMismatch', {
            actual: String(frontmatter.type),
            expected
          })
        })
      }
    }

    if (!p.archived) {
      for (const line of body.split('\n')) {
        if (line.trimStart().startsWith('>') && (line.includes('到期') || line.includes('已过期'))) {
          issues.push({
            kind: 'expiring',
            relPath: p.relPath,
            message: line.trim().slice(0, 90)
          })
          break
        }
      }
    }

    const targets = new Set<string>()
    for (const rawLink of extractWikiLinks(raw)) {
      const hits = resolveAll(rawLink)
      if (hits.length > 0) {
        for (const hit of hits) {
          if (hit.relPath !== p.relPath) targets.add(hit.relPath)
        }
      } else if (!rawLink.trim().startsWith('#')) {
        const cleanKey = normKey(stripMdExt(rawLink.split('#')[0]))
        if (cleanKey && cleanKey !== normKey(p.name)) targets.add(cleanKey)
      }
    }
    pageLinksMap.set(p.relPath, targets)
    for (const t of targets) {
      inboundCount.set(t, (inboundCount.get(t) ?? 0) + 1)
    }
  }

  // index.md sync checks
  const indexPath = path.join(vaultRoot, 'index.md')
  if (fs.existsSync(indexPath)) {
    const idxText = fs.readFileSync(indexPath, 'utf-8')
    const { counts, declaredTotal } = parseIndexCatalog(idxText, buildLinkResolver(vaultRoot, pages).resolveOne)
    const expectedNonFoldedCounts = new Map<string, number>()
    for (const p of pages) {
      if (!p.folded) {
        const k = normKey(p.name)
        expectedNonFoldedCounts.set(k, (expectedNonFoldedCounts.get(k) ?? 0) + 1)
      }
    }
    for (const [k, c] of counts.entries()) {
      const exp = expectedNonFoldedCounts.get(k) ?? 1
      if (c > exp) {
        issues.push({
          kind: 'fm_fields',
          relPath: 'index.md',
          message: translate(language, 'engine.issue.indexDuplicate', { key: k, count: c })
        })
      }
    }
    for (const p of pages) {
      if (!p.folded && !counts.has(normKey(p.name))) {
        issues.push({
          kind: 'fm_fields',
          relPath: p.relPath,
          message: translate(language, 'engine.issue.indexMissing')
        })
      }
    }
    if (declaredTotal !== null && declaredTotal !== pages.length) {
      issues.push({
        kind: 'fm_fields',
        relPath: 'index.md',
        message: translate(language, 'engine.issue.indexTotalMismatch', {
          declared: declaredTotal,
          actual: pages.length
        })
      })
    }
  }

  const orphans: { name: string; relPath: string }[] = []
  for (const p of pages) {
    if (p.archived || p.type === 'internal') continue
    if (p.category === 'sources' || p.type === 'source') continue
    if (p.category === 'maps' || p.type === 'map') continue
    const hits = (inboundCount.get(p.relPath) ?? 0) + (inboundCount.get(normKey(p.name)) ?? 0)
    if (hits === 0) {
      orphans.push({ name: p.name, relPath: p.relPath })
    }
  }

  const synonymCandidates = findSynonymCandidates(pages, pageLinksMap, language)
  const blindSpots = findCoverageBlindSpots(vaultRoot, pages, ignoredRawDirs, language)

  const archivedCount = pages.filter((p) => p.archived).length
  return {
    timestamp: new Date().toISOString(),
    wikiTotal: pages.length,
    activeCount: pages.length - archivedCount,
    archivedCount,
    brokenLinks,
    issues,
    orphans,
    synonymCandidates,
    blindSpots
  }
}

function charBigrams(s: string): Set<string> {
  const clean = normKey(s).replace(/[\s\-_./\\()（）《》「」]/g, '')
  const set = new Set<string>()
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2))
  }
  if (set.size === 0 && clean) set.add(clean)
  return set
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const x of a) {
    if (b.has(x)) inter++
  }
  return inter / (a.size + b.size - inter)
}

function stripVersionSuffix(name: string): { stem: string; version: string } {
  const norm = normKey(name)
  const m = /^(.*?)(?:[\s/_-]*v?(\d+(?:\.\d+)*))$/.exec(norm)
  if (!m || !m[1].trim()) return { stem: norm, version: '' }
  return { stem: m[1].replace(/[\s/_-]+$/, ''), version: m[2] }
}

function isVersionVariantPair(nameA: string, nameB: string): boolean {
  const a = stripVersionSuffix(nameA)
  const b = stripVersionSuffix(nameB)
  if (a.stem.length < 2) return false
  return a.stem === b.stem && a.version !== b.version
}

export function findSynonymCandidates(
  pages: WikiPageSummary[],
  linksMap: Map<string, Set<string>>,
  language: AppLanguage = 'zh-CN'
): SynonymCandidate[] {
  const active = pages.filter((p) => !p.archived && (p.category === 'concepts' || p.category === 'entities'))
  const out: SynonymCandidate[] = []

  // Precompute bigrams & normalized names once (avoid O(N^2) repeated work)
  const bigramCache = new Map<string, Set<string>>()
  const normNameCache = new Map<string, string>()
  for (const p of active) {
    bigramCache.set(p.relPath, charBigrams(p.name))
    normNameCache.set(p.relPath, normKey(p.name))
  }

  for (let i = 0; i < active.length; i++) {
    const a = active[i]
    const bgA = bigramCache.get(a.relPath)!
    const normA = normNameCache.get(a.relPath)!
    const linkA = linksMap.get(a.relPath) ?? new Set<string>()
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j]
      if (a.category !== b.category) continue
      if (isVersionVariantPair(a.name, b.name)) continue

      const bgB = bigramCache.get(b.relPath)!
      const normB = normNameCache.get(b.relPath)!
      const titleSim = jaccard(bgA, bgB)
      const linkB = linksMap.get(b.relPath) ?? new Set<string>()
      let sharedLinks = 0
      for (const x of linkA) {
        if (linkB.has(x)) sharedLinks++
      }
      const linkSim = linkA.size === 0 || linkB.size === 0 ? 0 : sharedLinks / (linkA.size + linkB.size - sharedLinks)

      const minLen = Math.min(normA.length, normB.length)
      const maxLen = Math.max(normA.length, normB.length)
      const oneContainsOther =
        minLen >= 3 &&
        maxLen > 0 &&
        minLen / maxLen >= 0.55 &&
        (normA.includes(normB) || normB.includes(normA))

      let score = titleSim * 0.7 + linkSim * 0.3 + (oneContainsOther ? 0.12 : 0)
      // Cross-language / alias synonym recall via strong link overlap
      const strongLinkOverlap = linkA.size >= 3 && linkB.size >= 3 && sharedLinks >= 2 && linkSim >= 0.65
      if (strongLinkOverlap) {
        score = Math.max(score, 0.55 + linkSim * 0.3)
      }

      if (score >= 0.52) {
        const reasons: string[] = []
        if (titleSim >= 0.45 || oneContainsOther) {
          reasons.push(translate(language, 'engine.synonym.titleSim', { pct: Math.round(titleSim * 100) }))
        }
        if (linkSim >= 0.25) {
          reasons.push(translate(language, 'engine.synonym.linkSim', { pct: Math.round(linkSim * 100) }))
        }
        out.push({
          pageA: { name: a.name, relPath: a.relPath },
          pageB: { name: b.name, relPath: b.relPath },
          score: Math.min(0.99, Number(score.toFixed(2))),
          reasons
        })
      }
    }
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 12)
}

export function findCoverageBlindSpots(
  vaultRoot: string,
  pages: WikiPageSummary[],
  ignoredRawDirs?: string[],
  language: AppLanguage = 'zh-CN'
): BlindSpotItem[] {
  const spots: BlindSpotItem[] = []
  const rawDir = path.join(vaultRoot, 'raw')

  if (fs.existsSync(rawDir)) {
    for (const entry of fs.readdirSync(rawDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (isIgnoredRawRel(entry.name, ignoredRawDirs)) continue
      const subFiles = walkMarkdownFiles(path.join(rawDir, entry.name)).filter((abs) => {
        const subRel = normalizeRelPath(path.relative(rawDir, abs))
        return !isIgnoredRawRel(subRel, ignoredRawDirs)
      })
      if (subFiles.length >= 5) {
        const key = normKey(entry.name)
        const hasConceptOrEntity = pages.some(
          (p) =>
            !p.archived &&
            (p.category === 'concepts' || p.category === 'entities') &&
            (normKey(p.name).includes(key) ||
              (Array.isArray(p.tags) && p.tags.some((t) => normKey(t).includes(key))))
        )
        const matchingSources = pages.filter(
          (p) => p.category === 'sources' && normKey(p.relPath + p.name).includes(key)
        ).length
        if (!hasConceptOrEntity && matchingSources <= 3) {
          spots.push({
            area: `raw/${entry.name}/`,
            kind: 'raw_uncovered',
            detail: translate(language, 'engine.blindSpot.rawUncoveredDetail', {
              dir: entry.name,
              count: subFiles.length
            }),
            suggestedAction: translate(language, 'engine.blindSpot.rawUncoveredAction', {
              dir: entry.name
            })
          })
        }
      }
    }
  }

  // Thin pages in concepts/entities (< 120 chars body)
  for (const p of pages) {
    if (p.archived || (p.category !== 'concepts' && p.category !== 'entities')) continue
    const abs = path.join(vaultRoot, p.relPath)
    const { body } = parseMarkdownDoc(fs.readFileSync(abs, 'utf-8'))
    if (body.trim().length < 100) {
      spots.push({
        area: p.relPath,
        kind: 'thin_page',
        detail: translate(language, 'engine.blindSpot.thinPageDetail', {
          name: p.name,
          chars: body.trim().length
        }),
        suggestedAction: translate(language, 'engine.blindSpot.thinPageAction')
      })
    }
  }

  return spots.slice(0, 15)
}

interface IndexedDoc {
  relPath: string
  name: string
  category: string
  mtimeMs: number
  size: number
  body: string
  dl: number
  tf: Map<string, number>
}

interface VaultBm25Cache {
  docs: Map<string, IndexedDoc>
  lastScannedAt: number | null
}

const bm25IndexCache = new Map<string, VaultBm25Cache>()

export function invalidateVaultBm25Cache(vaultRoot?: string): void {
  if (vaultRoot !== undefined) {
    const cached = bm25IndexCache.get(resolveRealOrLexical(vaultRoot))
    if (cached) cached.lastScannedAt = null
    return
  }
  for (const cached of bm25IndexCache.values()) {
    cached.lastScannedAt = null
  }
}

function tokenizeWithStats(text: string): { tf: Map<string, number>; dl: number } {
  const norm = normKey(text)
  const tf = new Map<string, number>()
  let dl = 0
  const bump = (tok: string, weight = 1) => {
    tf.set(tok, (tf.get(tok) ?? 0) + weight)
  }

  // Keep technical symbols like C++, C#, F# alongside alphanumeric / compound words
  const words = norm.match(/[a-z0-9]+[+#]+|[a-z0-9]+(?:[._-][a-z0-9]+)*/g) ?? []
  for (const w of words) {
    bump(w, 1)
    dl += 1
    if (w.includes('-') || w.includes('.') || w.includes('_')) {
      for (const part of w.split(/[._-]+/)) {
        if (part && part !== w) bump(part, 0.5)
      }
    }
  }

  const cjk = norm.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const seg of cjk) {
    dl += seg.length
    for (let i = 0; i < seg.length; i++) {
      bump(seg[i], 1)
      if (i < seg.length - 1) {
        bump(seg.slice(i, i + 2), 1)
      }
    }
  }
  return { tf, dl }
}

function tokenizeQueryWeighted(query: string): { token: string; weight: number }[] {
  const norm = normKey(query)
  const weights = new Map<string, number>()
  const setMax = (tok: string, w: number) => {
    const prev = weights.get(tok) ?? 0
    if (w > prev) weights.set(tok, w)
  }

  const words = norm.match(/[a-z0-9]+[+#]+|[a-z0-9]+(?:[._-][a-z0-9]+)*/g) ?? []
  for (const w of words) {
    setMax(w, 1.0)
    if (w.includes('-') || w.includes('.') || w.includes('_')) {
      for (const part of w.split(/[._-]+/)) {
        if (part && part !== w) setMax(part, 0.45)
      }
    }
  }

  const cjk = norm.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const seg of cjk) {
    if (seg.length === 1) {
      setMax(seg, 1.0)
    } else {
      for (let i = 0; i < seg.length; i++) {
        setMax(seg[i], 0.2)
        if (i < seg.length - 1) {
          setMax(seg.slice(i, i + 2), 1.0)
        }
      }
    }
  }

  return Array.from(weights.entries()).map(([token, weight]) => ({ token, weight }))
}

function getVaultBm25Docs(vaultRoot: string): Map<string, IndexedDoc> {
  const cacheKey = resolveRealOrLexical(vaultRoot)
  const cachedVault = bm25IndexCache.get(cacheKey)
  if (cachedVault && cachedVault.lastScannedAt !== null && Date.now() - cachedVault.lastScannedAt < 30_000) {
    return cachedVault.docs
  }

  const files = walkMarkdownFiles(path.join(cacheKey, 'wiki'))
  const docs = new Map<string, IndexedDoc>()

  for (const abs of files) {
    const rel = normalizeRelPath(path.relative(cacheKey, abs))
    let stat: fs.Stats
    try {
      stat = fs.statSync(abs)
    } catch {
      continue
    }
    const cached = cachedVault?.docs.get(rel)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      docs.set(rel, cached)
      continue
    }
    const raw = fs.readFileSync(abs, 'utf-8')
    const { frontmatter, body } = parseMarkdownDoc(raw)
    const name = stripMdExt(path.basename(abs))
    const parts = rel.split('/')
    const metaText = [
      name,
      typeof frontmatter.title === 'string' ? frontmatter.title : '',
      Array.isArray(frontmatter.tags) ? frontmatter.tags.join(' ') : ''
    ]
      .filter(Boolean)
      .join('\n')
    const { tf, dl } = tokenizeWithStats(`${metaText}\n${body}`)
    docs.set(rel, {
      relPath: rel,
      name,
      category: parts[1] ?? 'wiki',
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      body,
      dl,
      tf
    })
  }

  bm25IndexCache.set(cacheKey, { docs, lastScannedAt: Date.now() })
  return docs
}

export function searchVaultBM25(vaultRoot: string, query: string, limit = 20): SearchHit[] {
  const qTerms = tokenizeQueryWeighted(query)
  if (qTerms.length === 0) return []

  const docs = Array.from(getVaultBm25Docs(vaultRoot).values())

  const N = docs.length
  if (N === 0) return []
  const avgdl = Math.max(1, docs.reduce((s, d) => s + d.dl, 0) / N)

  const df = new Map<string, number>()
  for (const { token } of qTerms) {
    let count = 0
    for (const d of docs) {
      if (d.tf.has(token)) count++
    }
    df.set(token, count)
  }

  const k1 = 1.5
  const b = 0.75
  const scored: SearchHit[] = []
  const qLower = normKey(query)
  const primaryTokens = qTerms.filter((t) => t.weight >= 0.5).map((t) => t.token)
  const snippetTokens = primaryTokens.length > 0 ? primaryTokens : qTerms.map((t) => t.token)

  for (const d of docs) {
    let score = 0
    for (const { token, weight } of qTerms) {
      const freq = d.tf.get(token) ?? 0
      if (freq === 0) continue
      const docFreq = df.get(token) ?? 0
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5))
      score += weight * idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * d.dl) / avgdl)))
    }
    if (normKey(d.name).includes(qLower)) score += 4.5
    if (score > 0) {
      const lines = d.body.split('\n')
      const hitLine =
        lines.find((l) => normKey(l).includes(qLower)) ??
        lines.find((l) => snippetTokens.some((qt) => normKey(l).includes(qt)))
      scored.push({
        relPath: d.relPath,
        name: d.name,
        layer: 'wiki',
        category: d.category,
        score: Number(score.toFixed(2)),
        snippet: (hitLine ?? lines.find((l) => l.trim() && !l.startsWith('---')) ?? '').trim().slice(0, 140)
      })
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit)
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export function parseLogsFromContent(rawText: string, limit = 15): LogEntry[] {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const headerRe = /^## \[(\d{4}-\d{2}-\d{2})\]\s+([^|\n]+?)\s*\|\s*(.+)$/
  const matches: { lineIdx: number; date: string; opType: string; title: string }[] = []

  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fm = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (!fenceChar) {
      if (fm) {
        const marker = fm[1]
        const ch = marker[0] as '`' | '~'
        if (!(ch === '`' && line.slice(fm[0].length).includes(marker))) {
          fenceChar = ch
          fenceLen = marker.length
        }
        continue
      }
      const m = headerRe.exec(line)
      if (m) {
        matches.push({
          lineIdx: i,
          date: m[1].trim(),
          opType: m[2].trim(),
          title: m[3].trim()
        })
      }
    } else if (fm && fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*$/.test(line.slice(fm[0].length))) {
      fenceChar = null
      fenceLen = 0
    }
  }

  const entries: LogEntry[] = []
  const maxCount = limit <= 0 || !Number.isFinite(limit) ? matches.length : Math.min(matches.length, limit)
  for (let i = 0; i < maxCount; i++) {
    const startLine = matches[i].lineIdx
    const endLine = i + 1 < matches.length ? matches[i + 1].lineIdx : lines.length
    const block = lines
      .slice(startLine, endLine)
      .join('\n')
      .replace(/(?:\n\s*---+\s*)+$/, '')
      .trim()
    const bullets: string[] = []
    let affectedCount: number | undefined
    for (const line of block.split('\n').slice(1)) {
      const trimmed = line.trim()
      if (!trimmed || /^---+$/.test(trimmed)) continue
      const listMatch = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(trimmed)
      const bText = listMatch ? listMatch[1].trim() : trimmed
      if (!bText) continue
      const aff = /^影响页面数[：:]\s*(\d+)(.*)$/.exec(bText)
      if (aff) {
        affectedCount = Number(aff[1])
        const extra = aff[2].trim()
        if (extra) bullets.push(`影响页面数：${aff[1]}${extra}`)
      } else {
        bullets.push(bText)
      }
    }
    entries.push({
      date: matches[i].date,
      opType: matches[i].opType,
      title: matches[i].title,
      bullets,
      affectedCount,
      rawBlock: block
    })
  }
  return entries
}

export function parseRecentLogs(vaultRoot: string, limit = 15): LogEntry[] {
  const logPath = path.join(vaultRoot, 'log.md')
  if (!fs.existsSync(logPath)) return []
  return parseLogsFromContent(fs.readFileSync(logPath, 'utf-8'), limit)
}

export function getLogDocument(vaultRoot: string): LogDocumentData {
  const logPath = path.join(vaultRoot, 'log.md')
  const exists = fs.existsSync(logPath)
  const rawContent = exists ? fs.readFileSync(logPath, 'utf-8') : ''
  const entries = exists ? parseLogsFromContent(rawContent, Number.POSITIVE_INFINITY) : []
  const opCounts: Record<string, number> = {}
  const monthSet = new Set<string>()
  for (const entry of entries) {
    opCounts[entry.opType] = (opCounts[entry.opType] ?? 0) + 1
    if (entry.date.length >= 7) {
      monthSet.add(entry.date.slice(0, 7))
    }
  }
  const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a))
  return {
    exists,
    totalCount: entries.length,
    opCounts,
    months,
    entries,
    rawContent
  }
}

export function appendManualLogEntry(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  input: AppendLogInput
): LogDocumentData {
  const cleanTitle = String(input.title ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (!cleanTitle) {
    throw new Error(tMain('err.wiki.logTitleRequired'))
  }
  const cleanOpType =
    String(input.opType ?? '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\|/g, '/')
      .trim() || 'update'
  const rawBullets = Array.isArray(input.bullets) ? input.bullets : []
  const cleanBullets = rawBullets
    .flatMap((b) => String(b ?? '').replace(/\r\n/g, '\n').split('\n'))
    .map((line) => line.replace(/^\s*[-*+]\s+/, '').trim())
    .filter(Boolean)
    .map((line) => (line.startsWith('## [') ? `\\${line}` : line))
  if (cleanBullets.length === 0) {
    cleanBullets.push('手动记录知识库维护变更')
  }
  const safeCount =
    Number.isFinite(input.affectedCount) && input.affectedCount >= 0
      ? Math.floor(input.affectedCount)
      : 0
  const trimmedDate = typeof input.date === 'string' ? input.date.trim() : ''
  if (trimmedDate && !isValidCalendarDate(trimmedDate)) {
    throw new Error(tMain('err.wiki.invalidLogDate', { date: trimmedDate }))
  }
  const dateStr = trimmedDate || undefined

  const snap = createSnapshot(stateDir, vaultId, vaultRoot, ['log.md'], `手动记录日志：${cleanTitle}`)
  prependLogEntry(vaultRoot, cleanOpType, cleanTitle, cleanBullets, safeCount, dateStr)
  if (snap.files.length === 0) recordSnapshotCreatedFiles(stateDir, vaultId, snap.id, ['log.md'])
  commitSnapshot(stateDir, vaultId, snap.id)
  return getLogDocument(vaultRoot)
}

export function extractIndexDescriptions(
  indexText: string,
  resolvePage?: (target: string) => WikiPageSummary | null
): Map<string, string> {
  const map = new Map<string, string>()
  const re = /^- \[\[([^\]|]+)(?:\|([^\]]+))?\]\](?:<small>.*?<\/small>)?\s*—\s*(.+)$/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(indexText)) !== null) {
    const targetRaw = m[1].trim().replace(/\\/g, '/')
    const page = resolvePage?.(targetRaw)
    const targetKey = normKey(stripMdExt(targetRaw))
    const aliasKey = m[2] ? normKey(m[2].trim()) : normKey(stripMdExt(path.posix.basename(targetRaw)))
    const desc = m[3].trim()
    if (targetKey && !map.has(targetKey)) map.set(targetKey, desc)
    if (page) {
      const pageKey = normKey(stripMdExt(page.relPath))
      if (!map.has(pageKey)) map.set(pageKey, desc)
    }
    if (aliasKey && !map.has(aliasKey)) map.set(aliasKey, desc)
  }
  return map
}

function summarizePageOneLiner(vaultRoot: string, page: WikiPageSummary, existingDesc: Map<string, string>): string {
  const byFullRel = existingDesc.get(normKey(stripMdExt(page.relPath)))
  if (byFullRel) return byFullRel
  const byWikiRel = existingDesc.get(normKey(stripMdExt(page.relPath.replace(/^wiki\//i, ''))))
  if (byWikiRel) return byWikiRel
  const found = existingDesc.get(normKey(page.name))
  if (found) return found
  const raw = fs.readFileSync(path.join(vaultRoot, page.relPath), 'utf-8')
  const { body } = parseMarkdownDoc(raw)
  for (const line of body.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#') || t.startsWith('---') || t.startsWith('<!--')) continue
    const clean = t.replace(/^>\s*/, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2')
    if (clean.length > 4) return clean.slice(0, 72)
  }
  return `${page.category} 页面`
}

export function previewIndexSync(vaultRoot: string): IndexSyncPreview {
  const indexPath = path.join(vaultRoot, 'index.md')
  const rawOld = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf-8') : ''
  const oldContent = rawOld.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const pages = listWikiPages(vaultRoot)
  const { resolveOne } = buildLinkResolver(vaultRoot, pages)
  const existingDesc = extractIndexDescriptions(oldContent, resolveOne)

  const activeByCat: Record<string, WikiPageSummary[]> = {
    entities: [],
    concepts: [],
    maps: [],
    sourcesRoot: [],
    sourcesWechat: [],
    sourcesCsuft: [],
    sourcesFrozen: [],
    sourcesC: [],
    comparisons: [],
    synthesis: [],
    queries: [],
    other: []
  }
  const archived: WikiPageSummary[] = []

  for (const p of pages) {
    if (p.archived) {
      archived.push(p)
    } else if (p.category === 'entities') {
      activeByCat.entities.push(p)
    } else if (p.category === 'concepts') {
      activeByCat.concepts.push(p)
    } else if (p.category === 'maps' || p.category === 'root') {
      activeByCat.maps.push(p)
    } else if (p.category === 'sources') {
      if (p.subdir === 'wechat') activeByCat.sourcesWechat.push(p)
      else if (p.subdir === 'csuft') activeByCat.sourcesCsuft.push(p)
      else if (p.subdir === 'frozen') activeByCat.sourcesFrozen.push(p)
      else if (p.subdir === 'c-language') activeByCat.sourcesC.push(p)
      else activeByCat.sourcesRoot.push(p)
    } else if (p.category === 'comparisons') {
      activeByCat.comparisons.push(p)
    } else if (p.category === 'synthesis') {
      activeByCat.synthesis.push(p)
    } else if (p.category === 'queries') {
      activeByCat.queries.push(p)
    } else {
      activeByCat.other.push(p)
    }
  }

  for (const arr of [...Object.values(activeByCat), archived]) {
    arr.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  }

  const nameCounts = new Map<string, number>()
  for (const p of pages) {
    if (!p.folded) {
      const k = normKey(p.name)
      nameCounts.set(k, (nameCounts.get(k) ?? 0) + 1)
    }
  }

  const fmtList = (items: WikiPageSummary[]) =>
    items
      .map((p) => {
        const dup = (nameCounts.get(normKey(p.name)) ?? 0) > 1
        const link = dup ? `[[${stripMdExt(p.relPath)}|${p.name}]]` : `[[${p.name}]]`
        return `- ${link} — ${summarizePageOneLiner(vaultRoot, p, existingDesc)}`
      })
      .join('\n')

  const sourcesActiveTotal =
    activeByCat.sourcesRoot.length +
    activeByCat.sourcesWechat.length +
    activeByCat.sourcesCsuft.length +
    activeByCat.sourcesFrozen.length +
    activeByCat.sourcesC.length

  const total = pages.length
  const activeCount = total - archived.length
  const vaultName = path.basename(vaultRoot)

  // Preserve quick nav & raw section from existing index.md when present (tolerant of blank line count)
  const quickNavMatch = /## 📍 快速导航[\s\S]*?(?=\n+---[ \t]*\n+## 📊)/.exec(oldContent)
  const rawSectionMatch = /## 📁 原始数据[\s\S]*?(?=\n+---[ \t]*\n+## 👤)/.exec(oldContent)
  const dateLineMatch = /^> 最后更新：(\d{4}-\d{2}-\d{2})/m.exec(oldContent)

  // Parse any existing folded subdir rows from old index.md to preserve custom entry links
  const existingFoldedRows = new Map<string, { count: number; entry: string; desc: string }>()
  const foldedRowRe = /^\|\s*`(sources\/[^`]+)`\s*\|\s*(\d+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/gm
  let fMatch: RegExpExecArray | null
  while ((fMatch = foldedRowRe.exec(oldContent)) !== null) {
    existingFoldedRows.set(fMatch[1].trim(), {
      count: Number(fMatch[2]),
      entry: fMatch[3].trim(),
      desc: fMatch[4].trim()
    })
  }

  const pageNameSet = new Set(pages.map((p) => normKey(p.name)))
  const resolveFoldedEntry = (dir: string, defaultLinks: string[], fallbackDesc: string) => {
    const prev = existingFoldedRows.get(dir)
    if (prev) return { entry: prev.entry, desc: prev.desc }
    const validLinks = defaultLinks.filter((name) => pageNameSet.has(normKey(name)))
    return {
      entry: validLinks.length > 0 ? validLinks.map((n) => `[[${n}]]`).join(' · ') : '（专题子目录）',
      desc: fallbackDesc
    }
  }

  const foldedSubdirs: { dir: string; count: number; entry: string; desc: string }[] = [
    { dir: 'sources/wechat/', count: activeByCat.sourcesWechat.length, ...resolveFoldedEntry('sources/wechat/', ['微信聊天记录talk清单'], '微信会话摘要') },
    { dir: 'sources/csuft/', count: activeByCat.sourcesCsuft.length, ...resolveFoldedEntry('sources/csuft/', ['林科大-新生指南'], '新生指南与资料') },
    { dir: 'sources/frozen/', count: activeByCat.sourcesFrozen.length, ...resolveFoldedEntry('sources/frozen/', ['冰雪奇缘', '艾莎'], '专题报道与译文') },
    { dir: 'sources/c-language/', count: activeByCat.sourcesC.length, ...resolveFoldedEntry('sources/c-language/', ['资源列表', 'C语言系统学习'], 'C 语言学习资料摘要') }
  ].filter((x) => x.count > 0)

  const foldedBlock =
    foldedSubdirs.length > 0
      ? `### 折叠专题子目录（共 ${foldedSubdirs.reduce((s, x) => s + x.count, 0)} 篇，由顶层入口承接）\n\n| 子目录 | 活跃页数 | 顶层入口 | 说明 |\n|--------|---------|----------|------|\n${foldedSubdirs.map((x) => `| \`${x.dir}\` | ${x.count} | ${x.entry} | ${x.desc} |`).join('\n')}\n\n`
      : ''

  const otherSection =
    activeByCat.other.length > 0
      ? `\n---\n\n## 📂 Other (${activeByCat.other.length})\n\n${fmtList(activeByCat.other)}\n`
      : ''

  const buildContent = (dateStr: string) => `# LLM Wiki 索引

> ${vaultName} · Karpathy LLM Wiki 方法论
> 最后更新：${dateStr}

---

${quickNavMatch ? quickNavMatch[0] + '\n\n---\n\n' : ''}## 📊 知识库统计

| 类型 | 数量 | 说明 |
|------|------|------|
| 实体页 (\`entities/\`) | ${activeByCat.entities.length} | 人、组织、产品、工具 |
| 概念页 (\`concepts/\`) | ${activeByCat.concepts.length} | 原理、方法论、技术术语 |
| 导航与运维 (\`maps/\` + 根) | ${activeByCat.maps.length} | 主题导航页、索引页（\`type: internal\`，图谱可过滤） |
| 来源页 (\`sources/\`, 活跃) | ${sourcesActiveTotal} | 根目录 ${activeByCat.sourcesRoot.length} + 折叠专题 ${sourcesActiveTotal - activeByCat.sourcesRoot.length} |
| 对比页 (\`comparisons/\`) | ${activeByCat.comparisons.length} | 跨来源对比分析 |
| 综合页 (\`synthesis/\`) | ${activeByCat.synthesis.length} | 全局性洞察与趋势 |
| 查询页 (\`queries/\`) | ${activeByCat.queries.length} | 有价值的问答回写 |
| 已归档 (\`archived: true\`) | ${archived.length} | 过时/已淘汰页面（保留不删） |
| **总计** | **${total}** | 活跃 ${activeCount} + 归档 ${archived.length} |

---

${rawSectionMatch ? rawSectionMatch[0] + '\n\n---\n\n' : ''}## 👤 Entities (${activeByCat.entities.length})

${fmtList(activeByCat.entities)}

---

## 🔬 Concepts (${activeByCat.concepts.length})

${fmtList(activeByCat.concepts)}

---

## 🗺️ Maps & Internal (${activeByCat.maps.length})

${fmtList(activeByCat.maps)}

---

## 📚 Sources (${sourcesActiveTotal} 活跃)

${foldedBlock}### 独立来源页 (${activeByCat.sourcesRoot.length})

${fmtList(activeByCat.sourcesRoot)}

---

## ⚖️ Comparisons (${activeByCat.comparisons.length})

${fmtList(activeByCat.comparisons)}

---

## 🧠 Synthesis (${activeByCat.synthesis.length})

${fmtList(activeByCat.synthesis)}

---

## 💬 Queries (${activeByCat.queries.length})

${fmtList(activeByCat.queries)}
${otherSection}
---

## 📦 Archived (${archived.length})

${fmtList(archived)}

---

## 📈 运维日志

最近操作记录见 [[log]]

*本索引由 LLM Wiki Platform 维护，可通过内置健康检查或 \`scripts/wiki-health-check.py\` 校验同步。*
`

  // Check structural sync ignoring date-only header difference first
  const { counts, declaredTotal, sections } = parseIndexCatalog(oldContent, resolveOne)
  const expectedSections: Record<string, string[]> = {
    entities: activeByCat.entities.map((p) => normKey(p.name)),
    concepts: activeByCat.concepts.map((p) => normKey(p.name)),
    maps: activeByCat.maps.map((p) => normKey(p.name)),
    sources: activeByCat.sourcesRoot.map((p) => normKey(p.name)),
    comparisons: activeByCat.comparisons.map((p) => normKey(p.name)),
    synthesis: activeByCat.synthesis.map((p) => normKey(p.name)),
    queries: activeByCat.queries.map((p) => normKey(p.name)),
    archived: archived.map((p) => normKey(p.name)),
    other: activeByCat.other.map((p) => normKey(p.name))
  }
  const sameMultiset = (a: string[], b: string[]) => {
    if (a.length !== b.length) return false
    const sa = [...a].sort()
    const sb = [...b].sort()
    return sa.every((v, idx) => v === sb[idx])
  }
  const hasDup = Array.from(counts.entries()).some(([k, c]) => c > (nameCounts.get(k) ?? 0))
  const hasMissing = Array.from(nameCounts.keys()).some((k) => !counts.has(k))
  const hasGhost = Array.from(counts.keys()).some((k) => !nameCounts.has(k))
  const statMismatch = declaredTotal !== total
  const sectionMismatch = Object.entries(expectedSections).some(
    ([sec, exp]) => !sameMultiset(sections.get(sec) ?? [], exp)
  )
  const foldedMismatch =
    existingFoldedRows.size !== foldedSubdirs.length ||
    foldedSubdirs.some((f) => existingFoldedRows.get(f.dir)?.count !== f.count)
  const structurallySynced =
    Boolean(oldContent) && !hasDup && !hasMissing && !hasGhost && !statMismatch && !sectionMismatch && !foldedMismatch

  const effectiveDate = structurallySynced && dateLineMatch ? dateLineMatch[1] : formatDateYYYYMMDD()
  const proposedContent = structurallySynced ? oldContent : buildContent(effectiveDate)
  const unifiedDiff = structurallySynced
    ? ''
    : createTwoFilesPatch('a/index.md', 'b/index.md', oldContent, proposedContent, '', '', { context: 3 })

  let additions = 0
  let deletions = 0
  if (unifiedDiff) {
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
  }

  const logPreview = `## [${formatDateYYYYMMDD()}] update | 同步 index.md（总计 ${total} 页）\n\n- 同步 index.md 目录区与统计表（活跃 ${activeCount} + 归档 ${archived.length}）\n- 未修改 raw/ 任何文件\n- 影响页面数：1`

  return {
    inSync: structurallySynced,
    additions,
    deletions,
    unifiedDiff,
    logPreview,
    proposedContent,
    currentStats: { total, active: activeCount, archived: archived.length }
  }
}

export function applyIndexSync(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  ignoredRawDirs?: string[],
  language: AppLanguage = 'zh-CN'
): { preview: IndexSyncPreview; health: HealthReport } {
  const preview = previewIndexSync(vaultRoot)
  if (preview.inSync) {
    return { preview, health: runWikiHealthCheck(vaultRoot, ignoredRawDirs, language) }
  }
  const indexAbs = assertMaintenanceWritable(vaultRoot, 'index.md')
  const snap = createSnapshot(stateDir, vaultId, vaultRoot, ['index.md', 'log.md'], '同步 index.md')
  const newFiles: string[] = []
  try {
    writeFileAtomic(indexAbs, preview.proposedContent)
    if (!snap.files.some((file) => file.toLowerCase() === 'index.md')) newFiles.push('index.md')
    prependLogEntry(
      vaultRoot,
      'update',
      `同步 index.md（总计 ${preview.currentStats.total} 页）`,
      [
        `同步 index.md 目录区与统计表（活跃 ${preview.currentStats.active} + 归档 ${preview.currentStats.archived}）`,
        '未修改 `raw/` 任何文件'
      ],
      1
    )
    if (!snap.files.some((file) => file.toLowerCase() === 'log.md')) newFiles.push('log.md')
  } finally {
    recordSnapshotCreatedFiles(stateDir, vaultId, snap.id, newFiles)
  }
  commitSnapshot(stateDir, vaultId, snap.id)
  return {
    preview: previewIndexSync(vaultRoot),
    health: runWikiHealthCheck(vaultRoot, ignoredRawDirs, language)
  }
}

export async function getOverviewStats(
  stateDir: string,
  workspace: WorkspaceInfo,
  rawStats: { totalMarkdown: number; ingested: number; uningested: number; modified: number },
  language: AppLanguage = 'zh-CN'
): Promise<OverviewStats> {
  const vaultRoot = workspace.path
  const pages = listWikiPages(vaultRoot)
  const archivedPages = pages.filter((p) => p.archived).length

  const knownCats = new Set([
    'sources',
    'concepts',
    'entities',
    'maps',
    'root',
    'comparisons',
    'queries',
    'synthesis'
  ])

  const catDefs = [
    { key: 'sources', label: getCategoryLabel(language, 'sources'), match: (p: WikiPageSummary) => !p.archived && p.category === 'sources' },
    { key: 'concepts', label: getCategoryLabel(language, 'concepts'), match: (p: WikiPageSummary) => !p.archived && p.category === 'concepts' },
    { key: 'entities', label: getCategoryLabel(language, 'entities'), match: (p: WikiPageSummary) => !p.archived && p.category === 'entities' },
    { key: 'maps', label: getCategoryLabel(language, 'maps'), match: (p: WikiPageSummary) => !p.archived && (p.category === 'maps' || p.category === 'root') },
    { key: 'archived', label: getCategoryLabel(language, 'archived'), match: (p: WikiPageSummary) => p.archived },
    { key: 'comparisons', label: getCategoryLabel(language, 'comparisons'), match: (p: WikiPageSummary) => !p.archived && p.category === 'comparisons' },
    { key: 'queries', label: getCategoryLabel(language, 'queries'), match: (p: WikiPageSummary) => !p.archived && p.category === 'queries' },
    { key: 'synthesis', label: getCategoryLabel(language, 'synthesis'), match: (p: WikiPageSummary) => !p.archived && p.category === 'synthesis' }
  ]
  if (pages.some((p) => !p.archived && !knownCats.has(p.category))) {
    catDefs.push({
      key: 'other',
      label: getCategoryLabel(language, 'other'),
      match: (p: WikiPageSummary) => !p.archived && !knownCats.has(p.category)
    })
  }

  const categories: CategoryBreakdown[] = catDefs.map((def) => {
    const matched = pages.filter(def.match)
    let subLabel = ''
    if (def.key === 'sources') {
      const rootC = matched.filter((p) => !p.subdir).length
      const subCounts = ['wechat', 'csuft', 'frozen', 'c-language']
        .map((s) => {
          const n = matched.filter((p) => p.subdir === s).length
          return n > 0 ? `${s} ${n}` : ''
        })
        .filter(Boolean)
      subLabel = [translate(language, 'category.sourcesRootCount', { count: rootC }), ...subCounts].join(' · ')
    }
    return {
      key: def.key,
      label: def.label,
      count: matched.length,
      subLabel,
      samples: matched.slice(0, 12).map((p) => ({ name: p.name, relPath: p.relPath }))
    }
  })

  return {
    workspace,
    totalPages: pages.length,
    activePages: pages.length - archivedPages,
    archivedPages,
    categories,
    rawStats,
    recentLogs: parseRecentLogs(vaultRoot, 12),
    gitInfo: await getGitStatus(vaultRoot),
    uncommittedSnapshots: findUncommittedSnapshots(stateDir, workspace.id)
  }
}
