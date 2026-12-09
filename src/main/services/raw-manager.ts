import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { DeleteImpactPreview, RawFileDetail, RawTreeNode, TrashItem } from '@shared/types'
import { tMain } from './main-i18n'
import { extractWikiLinks, parseMarkdownDoc } from './markdown-codec'
import {
  assertRawAttachmentPath,
  assertRawMarkdownPath,
  listTrash,
  normalizeRelPath,
  resolveRealOrLexical,
  restoreTrashItem,
  softDeleteRawFile,
  SYSTEM_IGNORED_RAW_DIRS,
  writeFileAtomic
} from './safety'

export { listTrash }
import { listWikiPages } from './wiki-engine'

export interface ManifestRecord {
  size: number
  mtimeMs: number
  sha256: string
}

export type RawManifest = Record<string, ManifestRecord>

const DEFAULT_IGNORED = ['c/linux', 'c/xv6-riscv', '.git', 'node_modules']

export function isIgnoredRawRel(subRel: string, ignoredDirs: string[] = DEFAULT_IGNORED): boolean {
  const norm = normalizeRelPath(subRel).replace(/^raw\//i, '').toLowerCase()
  const segments = norm.split('/')
  const effective = [...SYSTEM_IGNORED_RAW_DIRS, ...ignoredDirs]
  for (const ig of effective) {
    const clean = normalizeRelPath(ig).replace(/^raw\//i, '').replace(/\/+$/, '').toLowerCase()
    if (!clean) continue
    if (norm === clean || norm.startsWith(clean + '/')) return true
    if (!clean.includes('/') && segments.includes(clean)) return true
  }
  return false
}

export function sha256File(absPath: string): string {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(absPath))
  return hash.digest('hex')
}

function getManifestPath(stateDir: string, vaultId: string): string {
  return path.join(stateDir, 'manifests', `${vaultId}-raw.json`)
}

export function findManifestRecord(
  manifest: RawManifest,
  relPath: string
): { key: string; record: ManifestRecord } | null {
  if (manifest[relPath]) {
    return { key: relPath, record: manifest[relPath] }
  }
  const lower = relPath.toLowerCase()
  for (const [k, v] of Object.entries(manifest)) {
    if (k.toLowerCase() === lower) {
      return { key: k, record: v }
    }
  }
  return null
}

export function loadRawManifest(stateDir: string, vaultId: string): RawManifest {
  const p = getManifestPath(stateDir, vaultId)
  if (!fs.existsSync(p)) return {}
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as RawManifest
  } catch {
    return {}
  }
}

export function saveRawManifest(stateDir: string, vaultId: string, manifest: RawManifest): void {
  const p = getManifestPath(stateDir, vaultId)
  writeFileAtomic(p, JSON.stringify(manifest, null, 2))
}

export function scanRawMarkdownFiles(
  vaultRoot: string,
  ignoredDirs: string[] = DEFAULT_IGNORED
): { relPath: string; absPath: string; size: number; mtimeMs: number }[] {
  const rawDir = path.join(vaultRoot, 'raw')
  if (!fs.existsSync(rawDir)) return []
  const results: { relPath: string; absPath: string; size: number; mtimeMs: number }[] = []

  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const abs = path.join(dir, e.name)
      const subRel = normalizeRelPath(path.relative(rawDir, abs))
      if (isIgnoredRawRel(subRel, ignoredDirs)) continue
      if (e.isDirectory()) {
        walk(abs)
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
        const stat = fs.statSync(abs)
        results.push({
          relPath: normalizeRelPath(path.relative(vaultRoot, abs)),
          absPath: abs,
          size: stat.size,
          mtimeMs: stat.mtimeMs
        })
      }
    }
  }
  walk(rawDir)
  return results
}

function buildCitedRawSet(vaultRoot: string): Map<string, { name: string; relPath: string; hasAnchor: boolean }[]> {
  const citations = new Map<string, { name: string; relPath: string; hasAnchor: boolean }[]>()
  const pages = listWikiPages(vaultRoot)
  for (const p of pages) {
    const content = fs.readFileSync(path.join(vaultRoot, p.relPath), 'utf-8')
    const { frontmatter } = parseMarkdownDoc(content)
    const links = extractWikiLinks(content)
    const srcList = Array.isArray(frontmatter.sources) ? frontmatter.sources : []

    const referencedRaw = new Set<string>()
    for (const s of [...srcList, ...links]) {
      const clean = normalizeRelPath(s)
      if (clean.startsWith('raw/')) {
        referencedRaw.add(clean.toLowerCase().endsWith('.md') ? clean.toLowerCase() : clean.toLowerCase() + '.md')
      }
    }
    const anchorRe = /<!--\s*src:([^\r\n>]+?)\s*-->/g
    const anchored = new Set<string>()
    let m: RegExpExecArray | null
    while ((m = anchorRe.exec(content)) !== null) {
      const r = normalizeRelPath(m[1].trim()).toLowerCase()
      referencedRaw.add(r)
      anchored.add(r)
    }

    for (const rawKey of referencedRaw) {
      const arr = citations.get(rawKey) ?? []
      arr.push({ name: p.name, relPath: p.relPath, hasAnchor: anchored.has(rawKey) })
      citations.set(rawKey, arr)
    }
  }
  return citations
}

export function getRawTree(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  ignoredDirs: string[] = DEFAULT_IGNORED
): {
  tree: RawTreeNode[]
  stats: { totalMarkdown: number; ingested: number; uningested: number; modified: number }
} {
  const rawDir = path.join(vaultRoot, 'raw')
  if (!fs.existsSync(rawDir)) {
    return { tree: [], stats: { totalMarkdown: 0, ingested: 0, uningested: 0, modified: 0 } }
  }
  const manifest = loadRawManifest(stateDir, vaultId)
  const citedMap = buildCitedRawSet(vaultRoot)
  const files = scanRawMarkdownFiles(vaultRoot, ignoredDirs)

  // First-time baseline initialization: if manifest is empty, seed existing cited files as ingested
  if (Object.keys(manifest).length === 0 && files.length > 0) {
    let seeded = 0
    for (const f of files) {
      if (citedMap.has(f.relPath.toLowerCase())) {
        manifest[f.relPath] = { size: f.size, mtimeMs: f.mtimeMs, sha256: sha256File(f.absPath) }
        seeded++
      }
    }
    if (seeded > 0) saveRawManifest(stateDir, vaultId, manifest)
  }

  let ingested = 0
  let uningested = 0
  let modified = 0

  const statusMap = new Map<string, 'ingested' | 'uningested' | 'modified'>()
  for (const f of files) {
    const found = findManifestRecord(manifest, f.relPath)
    const rec = found?.record
    const isCited = citedMap.has(f.relPath.toLowerCase())
    let st: 'ingested' | 'uningested' | 'modified'
    if (rec) {
      if (rec.size !== f.size || Math.abs(rec.mtimeMs - f.mtimeMs) > 10) {
        const hash = sha256File(f.absPath)
        st = hash !== rec.sha256 ? 'modified' : 'ingested'
      } else {
        st = 'ingested'
      }
    } else if (isCited) {
      st = 'ingested'
    } else {
      st = 'uningested'
    }
    statusMap.set(f.relPath, st)
    if (st === 'ingested') ingested++
    else if (st === 'modified') modified++
    else uningested++
  }

  const buildNode = (dir: string): RawTreeNode[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name, 'zh-CN')
    })
    const nodes: RawTreeNode[] = []
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const abs = path.join(dir, e.name)
      const rel = normalizeRelPath(path.relative(vaultRoot, abs))
      const subRel = normalizeRelPath(path.relative(rawDir, abs))
      if (isIgnoredRawRel(subRel, ignoredDirs)) continue
      if (e.isDirectory()) {
        const children = buildNode(abs)
        if (children.length > 0) {
          nodes.push({ name: e.name, relPath: rel, isDir: true, children })
        }
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
        const stat = fs.statSync(abs)
        nodes.push({
          name: e.name,
          relPath: rel,
          isDir: false,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          status: statusMap.get(rel) ?? 'uningested'
        })
      }
    }
    return nodes
  }

  return {
    tree: buildNode(rawDir),
    stats: { totalMarkdown: files.length, ingested, uningested, modified }
  }
}

export function readRawFileDetail(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  rawRelPath: string,
  ignoredDirs?: string[]
): RawFileDetail {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const abs = assertRawMarkdownPath(realRoot, rawRelPath, ignoredDirs)
  if (!fs.existsSync(abs)) {
    throw new Error(tMain('err.raw.sourceMissing', { path: rawRelPath }))
  }
  const cleanRel = normalizeRelPath(path.relative(realRoot, abs))
  const stat = fs.statSync(abs)
  const content = fs.readFileSync(abs, 'utf-8')
  const parsedDoc = parseMarkdownDoc(content)
  const manifest = loadRawManifest(stateDir, vaultId)
  const citedMap = buildCitedRawSet(vaultRoot)
  const citations = citedMap.get(cleanRel.toLowerCase()) ?? []

  let status: 'ingested' | 'uningested' | 'modified' = 'uningested'
  const rec = findManifestRecord(manifest, cleanRel)?.record
  if (rec) {
    status = sha256File(abs) !== rec.sha256 ? 'modified' : 'ingested'
  } else if (citations.length > 0) {
    status = 'ingested'
  }

  return {
    relPath: cleanRel,
    name: path.basename(abs),
    content,
    frontmatter: parsedDoc.frontmatter,
    body: parsedDoc.body,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    status,
    citations
  }
}

export function writeRawMarkdownFile(
  vaultRoot: string,
  rawRelPath: string,
  content: string,
  ignoredDirs?: string[]
): string {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const abs = assertRawMarkdownPath(realRoot, rawRelPath, ignoredDirs)
  writeFileAtomic(abs, content)
  return normalizeRelPath(path.relative(realRoot, abs))
}

function extractAttachmentRelFromRawFile(vaultRoot: string, rawRelPath: string, ignoredDirs?: string[]): string | null {
  try {
    const realRoot = resolveRealOrLexical(vaultRoot)
    const abs = assertRawMarkdownPath(realRoot, rawRelPath, ignoredDirs)
    if (!fs.existsSync(abs)) return null
    const { frontmatter } = parseMarkdownDoc(fs.readFileSync(abs, 'utf-8'))
    const rawAttach = typeof frontmatter.attachment === 'string' ? frontmatter.attachment.trim() : ''
    if (!rawAttach) return null
    const attachAbs = assertRawAttachmentPath(realRoot, rawAttach)
    return normalizeRelPath(path.relative(realRoot, attachAbs))
  } catch {
    return null
  }
}

export function findAttachmentReferences(
  vaultRoot: string,
  attachmentRelPath: string,
  excludeRawRelPath?: string,
  ignoredDirs?: string[]
): string[] {
  const targetLower = normalizeRelPath(attachmentRelPath).toLowerCase()
  const excludeLower = excludeRawRelPath ? normalizeRelPath(excludeRawRelPath).toLowerCase() : null
  const refs: string[] = []
  for (const f of scanRawMarkdownFiles(vaultRoot, ignoredDirs)) {
    if (excludeLower && f.relPath.toLowerCase() === excludeLower) continue
    try {
      const { frontmatter } = parseMarkdownDoc(fs.readFileSync(f.absPath, 'utf-8'))
      const rawAttach = typeof frontmatter.attachment === 'string' ? frontmatter.attachment.trim() : ''
      if (rawAttach && normalizeRelPath(rawAttach).toLowerCase() === targetLower) {
        refs.push(f.relPath)
      }
    } catch {
      // ignore unreadable file
    }
  }
  return refs
}

export function previewRawDeleteImpact(
  vaultRoot: string,
  rawRelPath: string,
  ignoredDirs?: string[]
): DeleteImpactPreview {
  const cleanRel = normalizeRelPath(rawRelPath)
  const cleanRelLower = cleanRel.toLowerCase()
  const cleanRelNoExtLower = cleanRelLower.replace(/\.md$/i, '')
  const citedMap = buildCitedRawSet(vaultRoot)
  const directCitations = citedMap.get(cleanRelLower) ?? []
  const rawBaseNoExt = path.basename(cleanRel).replace(/\.md$/i, '').toLowerCase()
  const otherSameNameExists = scanRawMarkdownFiles(vaultRoot, ignoredDirs).some(
    (f) =>
      f.relPath.toLowerCase() !== cleanRelLower &&
      path.basename(f.relPath).replace(/\.md$/i, '').toLowerCase() === rawBaseNoExt
  )
  const pages = listWikiPages(vaultRoot)

  const sourcePagesToDelete: { name: string; relPath: string }[] = []
  const downstreamAnchorPages: { name: string; relPath: string }[] = []
  const legacyNoAnchorPages: { name: string; relPath: string }[] = []

  const sourceNames = new Set<string>()
  for (const p of pages) {
    if (p.category !== 'sources') continue
    const raw = fs.readFileSync(path.join(vaultRoot, p.relPath), 'utf-8')
    const { frontmatter } = parseMarkdownDoc(raw)
    const srcs = Array.isArray(frontmatter.sources) ? frontmatter.sources.map((s) => normalizeRelPath(s).toLowerCase()) : []
    const links = extractWikiLinks(raw).map((l) => normalizeRelPath(l).toLowerCase())
    const matchesByFrontmatter = srcs.some(
      (s) =>
        s === cleanRelLower ||
        s === cleanRelNoExtLower ||
        (!otherSameNameExists && srcs.length === 1 && s === rawBaseNoExt && !s.includes('/'))
    )
    const matchesByDirectRawLink =
      srcs.length === 0 && links.some((l) => l === cleanRelNoExtLower || l === cleanRelLower)
    if ((matchesByFrontmatter || matchesByDirectRawLink) && srcs.length <= 1) {
      sourcePagesToDelete.push({ name: p.name, relPath: p.relPath })
      sourceNames.add(p.name.toLowerCase())
    }
  }

  for (const c of directCitations) {
    if (sourcePagesToDelete.some((sp) => sp.relPath === c.relPath)) continue
    if (c.hasAnchor) downstreamAnchorPages.push({ name: c.name, relPath: c.relPath })
    else legacyNoAnchorPages.push({ name: c.name, relPath: c.relPath })
  }

  // Also check pages citing the sourcePage name without raw anchor
  for (const p of pages) {
    if (sourcePagesToDelete.some((sp) => sp.relPath === p.relPath)) continue
    if (downstreamAnchorPages.some((d) => d.relPath === p.relPath)) continue
    if (legacyNoAnchorPages.some((d) => d.relPath === p.relPath)) continue
    const raw = fs.readFileSync(path.join(vaultRoot, p.relPath), 'utf-8')
    const links = extractWikiLinks(raw).map((l) => l.toLowerCase())
    const { frontmatter } = parseMarkdownDoc(raw)
    const srcs = Array.isArray(frontmatter.sources) ? frontmatter.sources.map((s) => s.toLowerCase()) : []
    if ([...links, ...srcs].some((x) => sourceNames.has(x))) {
      legacyNoAnchorPages.push({ name: p.name, relPath: p.relPath })
    }
  }

  let attachmentToDelete: DeleteImpactPreview['attachmentToDelete']
  const attachRel = extractAttachmentRelFromRawFile(vaultRoot, cleanRel, ignoredDirs)
  if (attachRel) {
    const realRoot = resolveRealOrLexical(vaultRoot)
    const attachAbs = path.join(realRoot, attachRel)
    const exists = fs.existsSync(attachAbs) && fs.statSync(attachAbs).isFile()
    const sharedBy = findAttachmentReferences(vaultRoot, attachRel, cleanRel, ignoredDirs)
    attachmentToDelete = {
      relPath: attachRel,
      exists,
      sharedByOthers: sharedBy.length > 0,
      ...(sharedBy.length > 0 ? { sharedBy } : {})
    }
  }

  return {
    rawRelPath: cleanRel,
    sourcePagesToDelete,
    downstreamAnchorPages,
    legacyNoAnchorPages,
    ...(attachmentToDelete ? { attachmentToDelete } : {})
  }
}

export function deleteRawFileToTrash(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  rawRelPath: string,
  ignoredDirs?: string[],
  opts?: { deleteAttachment?: boolean }
): TrashItem {
  let attachmentRelPath: string | undefined
  if (opts?.deleteAttachment) {
    const candidate = extractAttachmentRelFromRawFile(vaultRoot, rawRelPath, ignoredDirs)
    if (candidate) {
      const sharedBy = findAttachmentReferences(vaultRoot, candidate, rawRelPath, ignoredDirs)
      if (sharedBy.length === 0) {
        attachmentRelPath = candidate
      }
    }
  }
  return softDeleteRawFile(
    stateDir,
    vaultId,
    vaultRoot,
    rawRelPath,
    ignoredDirs,
    attachmentRelPath ? { attachmentRelPath } : undefined
  )
}

export function restoreDeletedRawFile(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  trashId: string,
  ignoredDirs?: string[]
): TrashItem {
  return restoreTrashItem(stateDir, vaultId, vaultRoot, trashId, ignoredDirs)
}

export function detectExternalRawChanges(
  stateDir: string,
  vaultId: string,
  vaultRoot: string,
  ignoredDirs: string[] = DEFAULT_IGNORED
): { added: string[]; modified: string[]; deleted: string[] } {
  const manifest = loadRawManifest(stateDir, vaultId)
  const files = scanRawMarkdownFiles(vaultRoot, ignoredDirs)
  const currentLowerSet = new Set(files.map((f) => f.relPath.toLowerCase()))

  const added: string[] = []
  const modified: string[] = []
  const deleted: string[] = []

  for (const f of files) {
    const rec = findManifestRecord(manifest, f.relPath)?.record
    if (!rec) {
      added.push(f.relPath)
    } else if (rec.size !== f.size || Math.abs(rec.mtimeMs - f.mtimeMs) > 10) {
      if (sha256File(f.absPath) !== rec.sha256) {
        modified.push(f.relPath)
      }
    }
  }

  for (const oldRel of Object.keys(manifest)) {
    if (!currentLowerSet.has(oldRel.toLowerCase())) {
      deleted.push(oldRel)
    }
  }

  return { added, modified, deleted }
}
