import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import dns from 'node:dns/promises'
import { parseHTML } from 'linkedom'
import Defuddle from 'defuddle'
import mammoth from 'mammoth'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { extractText, getMeta } from 'unpdf'
import JSZip from 'jszip'
import type {
  AppLanguage,
  RawIngestPreviewResult,
  RawIngestSourceType,
  RawIngestWarning
} from '@shared/types'
import { translate } from '@shared/i18n'
import { serializeMarkdownDoc } from './markdown-codec'
import {
  ALLOWED_RAW_ATTACHMENT_EXTS,
  assertRawAttachmentPath,
  assertRawMarkdownPath,
  formatDateYYYYMMDD,
  normalizeRelPath,
  resolveRealOrLexical,
  writeFileAtomic
} from './safety'

export const SUPPORTED_INGEST_EXTENSIONS = Array.from(ALLOWED_RAW_ATTACHMENT_EXTS)

const MAX_WEB_RESPONSE_BYTES = 10 * 1024 * 1024 // 10 MB
const WEB_FETCH_TIMEOUT_MS = 12_000
const MAX_WEB_REDIRECTS = 5
const MAX_LOCAL_FILE_BYTES = 50 * 1024 * 1024 // 50 MB
const MAX_MARKDOWN_CHARS = 500_000

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export function isSupportedIngestFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return ALLOWED_RAW_ATTACHMENT_EXTS.has(ext)
}

export function detectSourceType(filePath: string): RawIngestSourceType | null {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case '.pdf':
      return 'pdf'
    case '.docx':
      return 'docx'
    case '.pptx':
      return 'pptx'
    case '.xlsx':
      return 'xlsx'
    case '.html':
    case '.htm':
      return 'html'
    case '.txt':
      return 'txt'
    default:
      return null
  }
}

export function sanitizeFileBaseName(rawName: string, fallback = 'untitled'): string {
  const cleaned = rawName
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80)
    .trim()
  return cleaned || fallback
}

export function resolveUniqueRawMarkdownRel(
  vaultRoot: string,
  targetDirRel: string,
  desiredFileName: string,
  ignoredRawDirs?: string[]
): string {
  const realRoot = resolveRealOrLexical(vaultRoot)
  const cleanDir = normalizeRelPath(targetDirRel || 'raw/uploads').replace(/\/+$/, '')
  const baseDir = cleanDir === 'raw' || cleanDir.startsWith('raw/') ? cleanDir : `raw/${cleanDir}`
  const baseNoExt = sanitizeFileBaseName(
    desiredFileName.toLowerCase().endsWith('.md') ? desiredFileName : `${desiredFileName}.md`
  )
  let candidateRel = `${baseDir}/${baseNoExt}.md`
  let abs = assertRawMarkdownPath(realRoot, candidateRel, ignoredRawDirs)
  let suffix = 2
  while (fs.existsSync(abs) && suffix < 10_000) {
    candidateRel = `${baseDir}/${baseNoExt}-${suffix}.md`
    abs = assertRawMarkdownPath(realRoot, candidateRel, ignoredRawDirs)
    suffix++
  }
  return normalizeRelPath(path.relative(realRoot, abs))
}

export function archiveRawAttachment(vaultRoot: string, sourceFilePath: string): string {
  const realRoot = resolveRealOrLexical(vaultRoot)
  if (!fs.existsSync(sourceFilePath) || !fs.statSync(sourceFilePath).isFile()) {
    throw new Error(`源文件不存在：${path.basename(sourceFilePath)}`)
  }
  const ext = path.extname(sourceFilePath).toLowerCase()
  if (!ALLOWED_RAW_ATTACHMENT_EXTS.has(ext)) {
    throw new Error(`不支持归档的文件格式：${ext || path.basename(sourceFilePath)}`)
  }
  const baseNoExt = sanitizeFileBaseName(path.basename(sourceFilePath), 'attachment')
  let candidateRel = `raw/_attachments/${baseNoExt}${ext}`
  let dstAbs = assertRawAttachmentPath(realRoot, candidateRel)
  let suffix = 2
  while (fs.existsSync(dstAbs) && suffix < 10_000) {
    candidateRel = `raw/_attachments/${baseNoExt}-${suffix}${ext}`
    dstAbs = assertRawAttachmentPath(realRoot, candidateRel)
    suffix++
  }
  const buf = fs.readFileSync(sourceFilePath)
  writeFileAtomic(dstAbs, buf)
  return normalizeRelPath(path.relative(realRoot, dstAbs))
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n))
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true // multicast & reserved
  return false
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase()
  const v = net.isIP(trimmed)
  if (v === 4) return isPrivateOrReservedIpv4(trimmed)
  if (v === 6) {
    if (trimmed === '::' || trimmed === '::1') return true
    if (trimmed.startsWith('fc') || trimmed.startsWith('fd')) return true // ULA fc00::/7
    if (/^fe[89ab]/.test(trimmed)) return true // Link-local fe80::/10
    if (trimmed.startsWith('ff')) return true // Multicast
    const mapped = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateOrReservedIpv4(mapped[1])
    return false
  }
  return true
}

export async function assertSafePublicUrl(
  rawUrl: string,
  language: AppLanguage = 'zh-CN',
  lookupImpl: (hostname: string) => Promise<{ address: string }[]> = (h) =>
    dns.lookup(h, { all: true, verbatim: true })
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error(translate(language, 'main.err.ingestInvalidUrl'))
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(translate(language, 'main.err.ingestInvalidProtocol'))
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(translate(language, 'main.err.ingestBlockedHost'))
  }
  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(translate(language, 'main.err.ingestBlockedHost'))
    }
    return parsed
  }
  let records: { address: string }[]
  try {
    records = await lookupImpl(host)
  } catch {
    throw new Error(translate(language, 'main.err.ingestDnsFailed', { host }))
  }
  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error(translate(language, 'main.err.ingestBlockedHost'))
  }
  return parsed
}

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-'
  })
  td.use(gfm)
  // Avoid huge inline base64 data URIs polluting markdown files
  td.addRule('stripDataUriImages', {
    filter: (node) =>
      node.nodeName === 'IMG' &&
      String(node.getAttribute('src') ?? '')
        .trim()
        .toLowerCase()
        .startsWith('data:'),
    replacement: (_content, node) => {
      const alt = String((node as { getAttribute?: (name: string) => string | null }).getAttribute?.('alt') ?? '').trim()
      return alt ? `[Image: ${alt}]` : ''
    }
  })
  return td
}

function looksLikeSpaShell(html: string, extractedText: string): boolean {
  const textLen = extractedText.replace(/\s+/g, ' ').trim().length
  if (textLen >= 220) return false
  const lower = html.toLowerCase()
  const spaSignals = [
    '<div id="root"></div>',
    '<div id="app"></div>',
    'id="__next"',
    'id="__nuxt"',
    'enable javascript',
    'javascript is required',
    'please enable js',
    'window.__initial_state__'
  ]
  if (textLen < 80) return true
  return spaSignals.some((sig) => lower.includes(sig))
}

function normalizeMarkdownBody(body: string, language: AppLanguage, warnings: RawIngestWarning[]): string {
  let clean = body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (clean.length > MAX_MARKDOWN_CHARS) {
    clean = clean.slice(0, MAX_MARKDOWN_CHARS) + '\n\n<!-- truncated -->'
    warnings.push({
      code: 'truncated_content',
      message: translate(language, 'main.ingest.warnTruncated')
    })
  }
  return clean
}

function buildPreviewPayload(params: {
  sourceType: RawIngestSourceType
  title: string
  body: string
  frontmatter: Record<string, unknown>
  suggestedDirRel?: string
  warnings: RawIngestWarning[]
  pageCount?: number
  sourceUrl?: string
  sourceFilePath?: string
  sourceFileName?: string
  usedBrowserFallback?: boolean
  language: AppLanguage
}): RawIngestPreviewResult {
  const normalizedBody = normalizeMarkdownBody(params.body, params.language, params.warnings)
  const cleanTitle = params.title.trim() || 'Untitled'
  const fm: Record<string, unknown> = {
    title: cleanTitle,
    source_type: params.sourceType,
    ...params.frontmatter,
    imported_at: formatDateYYYYMMDD()
  }
  const bodyWithHeading = /^#\s+/.test(normalizedBody)
    ? normalizedBody
    : `# ${cleanTitle}\n\n${normalizedBody}`
  const markdown = serializeMarkdownDoc(fm, bodyWithHeading)
  const suggestedFileName = `${sanitizeFileBaseName(cleanTitle, 'imported')}.md`
  return {
    sourceType: params.sourceType,
    title: cleanTitle,
    suggestedFileName,
    suggestedDirRel: params.suggestedDirRel ?? 'raw/uploads',
    frontmatter: fm,
    body: bodyWithHeading,
    markdown,
    charCount: normalizedBody.length,
    ...(params.pageCount !== undefined ? { pageCount: params.pageCount } : {}),
    warnings: params.warnings,
    ...(params.sourceUrl ? { sourceUrl: params.sourceUrl } : {}),
    ...(params.sourceFilePath ? { sourceFilePath: params.sourceFilePath } : {}),
    ...(params.sourceFileName ? { sourceFileName: params.sourceFileName } : {}),
    ...(params.usedBrowserFallback ? { usedBrowserFallback: true } : {})
  }
}

async function extractHtmlWithDefuddle(
  html: string,
  url: string
): Promise<{ title: string; author?: string; published?: string; markdown: string }> {
  const { document } = parseHTML(html)
  const DefuddleCtor =
    (Defuddle as unknown as { default?: typeof Defuddle }).default ?? Defuddle
  const result = new DefuddleCtor(document as unknown as Document, { url }).parse()
  const title =
    (result.title || '').trim() ||
    (document.querySelector('title')?.textContent || '').trim() ||
    (document.querySelector('h1')?.textContent || '').trim() ||
    ''
  let content = (result.content || '').trim()
  if (content) {
    const td = createTurndown()
    content = td.turndown(content).trim()
  }
  return {
    title,
    author: result.author?.trim() || undefined,
    published: result.published?.trim() || undefined,
    markdown: content
  }
}

async function readResponseTextWithLimit(res: Response, maxBytes: number, language: AppLanguage): Promise<string> {
  const lenHeader = Number(res.headers.get('content-length') ?? 0)
  if (lenHeader > maxBytes) {
    throw new Error(translate(language, 'main.err.ingestResponseTooLarge'))
  }
  if (!res.body) {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf-8') > maxBytes) {
      throw new Error(translate(language, 'main.err.ingestResponseTooLarge'))
    }
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(translate(language, 'main.err.ingestResponseTooLarge'))
      }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8')
}

export interface FetchWebIngestOptions {
  language?: AppLanguage
  fetchImpl?: typeof fetch
  lookupImpl?: (hostname: string) => Promise<{ address: string }[]>
  renderHtmlFallback?: (url: string) => Promise<string>
}

export async function fetchWebUrlToMarkdown(
  rawUrl: string,
  opts: FetchWebIngestOptions = {}
): Promise<RawIngestPreviewResult> {
  const language = opts.language ?? 'zh-CN'
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  let currentUrl = await assertSafePublicUrl(rawUrl, language, opts.lookupImpl)
  let html = ''
  let finalUrl = currentUrl.toString()

  for (let hop = 0; hop <= MAX_WEB_REDIRECTS; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), WEB_FETCH_TIMEOUT_MS)
    let res: Response
    try {
      res = await fetchFn(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
          'Accept-Language': language === 'zh-CN' ? 'zh-CN,zh;q=0.9,en;q=0.8' : 'en-US,en;q=0.9'
        }
      })
    } catch (err: unknown) {
      clearTimeout(timer)
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(translate(language, 'main.err.ingestFetchTimeout'))
      }
      throw new Error(
        translate(language, 'main.err.ingestFetchFailed', {
          detail: err instanceof Error ? err.message : String(err)
        })
      )
    }
    clearTimeout(timer)

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) {
        throw new Error(translate(language, 'main.err.ingestFetchHttp', { status: res.status }))
      }
      if (hop >= MAX_WEB_REDIRECTS) {
        throw new Error(translate(language, 'main.err.ingestTooManyRedirects'))
      }
      const nextUrl = new URL(location, currentUrl).toString()
      currentUrl = await assertSafePublicUrl(nextUrl, language, opts.lookupImpl)
      finalUrl = currentUrl.toString()
      continue
    }

    if (!res.ok) {
      throw new Error(translate(language, 'main.err.ingestFetchHttp', { status: res.status }))
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (contentType && !contentType.includes('html') && !contentType.includes('text/') && !contentType.includes('xml')) {
      throw new Error(translate(language, 'main.err.ingestUnsupportedContentType', { type: contentType }))
    }
    html = await readResponseTextWithLimit(res, MAX_WEB_RESPONSE_BYTES, language)
    break
  }

  const warnings: RawIngestWarning[] = []
  let extracted = await extractHtmlWithDefuddle(html, finalUrl)
  let usedBrowserFallback = false

  if (opts.renderHtmlFallback && looksLikeSpaShell(html, extracted.markdown)) {
    try {
      const renderedHtml = await opts.renderHtmlFallback(finalUrl)
      if (renderedHtml && renderedHtml.trim().length > 0) {
        const renderedExtracted = await extractHtmlWithDefuddle(renderedHtml, finalUrl)
        if (renderedExtracted.markdown.length > extracted.markdown.length) {
          extracted = renderedExtracted
          usedBrowserFallback = true
          warnings.push({
            code: 'spa_fallback',
            message: translate(language, 'main.ingest.warnSpaFallback')
          })
        }
      }
    } catch {
      // Keep static fetch result if hidden window fallback fails
    }
  }

  if (!extracted.markdown || extracted.markdown.replace(/\s+/g, '').length < 20) {
    warnings.push({
      code: 'empty_content',
      message: translate(language, 'main.ingest.warnEmptyContent')
    })
  }

  const fallbackTitle = new URL(finalUrl).hostname + new URL(finalUrl).pathname.replace(/\/+$/, '')
  const fm: Record<string, unknown> = {
    source_url: finalUrl
  }
  if (extracted.author) fm.author = extracted.author
  if (extracted.published) fm.published = extracted.published

  return buildPreviewPayload({
    sourceType: 'web',
    title: extracted.title || fallbackTitle,
    body: extracted.markdown,
    frontmatter: fm,
    warnings,
    sourceUrl: finalUrl,
    usedBrowserFallback,
    language
  })
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, dec) => {
      const cp = Number(dec)
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => {
      const cp = parseInt(hex, 16)
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    })
}

async function convertPptxBufferToMarkdown(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf)
  const slideEntries = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/i)?.[1] ?? 0)
      const nb = Number(b.match(/slide(\d+)\.xml$/i)?.[1] ?? 0)
      return na - nb
    })

  const sections: string[] = []
  for (let i = 0; i < slideEntries.length; i++) {
    const xml = await zip.files[slideEntries[i]].async('string')
    const paragraphs: string[] = []
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g
    let pm: RegExpExecArray | null
    while ((pm = pRe.exec(xml)) !== null) {
      const texts: string[] = []
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(pm[1])) !== null) {
        texts.push(decodeXmlEntities(tm[1]))
      }
      const line = texts.join('').trim()
      if (line) paragraphs.push(line)
    }
    if (paragraphs.length > 0) {
      sections.push(`## Slide ${i + 1}\n\n${paragraphs.join('\n\n')}`)
    }
  }
  return sections.join('\n\n')
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase()
  let idx = 0
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, idx - 1)
}

async function convertXlsxBufferToMarkdown(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf)
  const sharedStrings: string[] = []
  const ssFile = zip.files['xl/sharedStrings.xml']
  if (ssFile) {
    const ssXml = await ssFile.async('string')
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g
    let sim: RegExpExecArray | null
    while ((sim = siRe.exec(ssXml)) !== null) {
      const parts: string[] = []
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(sim[1])) !== null) {
        parts.push(decodeXmlEntities(tm[1]))
      }
      sharedStrings.push(parts.join(''))
    }
  }

  // Resolve sheet names from workbook.xml if present
  const sheetNames: string[] = []
  const wbFile = zip.files['xl/workbook.xml']
  if (wbFile) {
    const wbXml = await wbFile.async('string')
    const sheetRe = /<sheet\b[^>]*name="([^"]+)"/g
    let sm: RegExpExecArray | null
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      sheetNames.push(decodeXmlEntities(sm[1]))
    }
  }

  const sheetFiles = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)\.xml$/i)?.[1] ?? 0)
      const nb = Number(b.match(/sheet(\d+)\.xml$/i)?.[1] ?? 0)
      return na - nb
    })

  const MAX_XLSX_COLS = 200
  const MAX_XLSX_ROWS = 2000
  const blocks: string[] = []
  for (let i = 0; i < sheetFiles.length; i++) {
    const xml = await zip.files[sheetFiles[i]].async('string')
    const rows: string[][] = []
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g
    let rm: RegExpExecArray | null
    while ((rm = rowRe.exec(xml)) !== null) {
      if (rows.length >= MAX_XLSX_ROWS) break
      const rowCells: string[] = []
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
      let cm: RegExpExecArray | null
      while ((cm = cellRe.exec(rm[1])) !== null) {
        if (cm[2] === undefined) continue
        const attrs = cm[1]
        const inner = cm[2]
        const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i)
        const typeMatch = attrs.match(/\bt="([^"]+)"/)
        const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowCells.length
        if (colIdx >= MAX_XLSX_COLS) continue
        let val = ''
        if (typeMatch?.[1] === 'inlineStr') {
          const tParts: string[] = []
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g
          let tm: RegExpExecArray | null
          while ((tm = tRe.exec(inner)) !== null) tParts.push(decodeXmlEntities(tm[1]))
          val = tParts.join('')
        } else {
          const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)
          if (vMatch) {
            const rawVal = decodeXmlEntities(vMatch[1])
            if (typeMatch?.[1] === 's') {
              val = sharedStrings[Number(rawVal)] ?? ''
            } else {
              val = rawVal
            }
          }
        }
        while (rowCells.length <= colIdx) rowCells.push('')
        rowCells[colIdx] = val.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
      }
      if (rowCells.some((c) => c.length > 0)) {
        rows.push(rowCells)
      }
    }

    if (rows.length > 0) {
      const colCount = Math.max(...rows.map((r) => r.length))
      const padded = rows.map((r) => {
        const copy = [...r]
        while (copy.length < colCount) copy.push('')
        return copy
      })
      const header = padded[0]
      const sep = header.map(() => '---')
      const tableLines = [
        `| ${header.join(' | ')} |`,
        `| ${sep.join(' | ')} |`,
        ...padded.slice(1).map((r) => `| ${r.join(' | ')} |`)
      ]
      const sheetTitle = sheetNames[i] || `Sheet ${i + 1}`
      blocks.push(`## ${sheetTitle}\n\n${tableLines.join('\n')}`)
    }
  }
  return blocks.join('\n\n')
}

export async function convertLocalFileToMarkdown(
  sourceFilePath: string,
  language: AppLanguage = 'zh-CN'
): Promise<RawIngestPreviewResult> {
  if (!fs.existsSync(sourceFilePath) || !fs.statSync(sourceFilePath).isFile()) {
    throw new Error(translate(language, 'main.err.rawSourceMissing', { name: path.basename(sourceFilePath) }))
  }
  const stat = fs.statSync(sourceFilePath)
  if (stat.size > MAX_LOCAL_FILE_BYTES) {
    throw new Error(translate(language, 'main.err.ingestFileTooLarge', { name: path.basename(sourceFilePath) }))
  }
  const sourceType = detectSourceType(sourceFilePath)
  if (!sourceType) {
    throw new Error(translate(language, 'main.err.rawUnsupportedExt', { name: path.basename(sourceFilePath) }))
  }

  const sourceFileName = path.basename(sourceFilePath)
  const fallbackTitle = sanitizeFileBaseName(sourceFileName, 'imported')
  const warnings: RawIngestWarning[] = []
  let title = fallbackTitle
  let body = ''
  let pageCount: number | undefined
  const extraFm: Record<string, unknown> = {
    source_file: sourceFileName
  }

  if (sourceType === 'txt') {
    body = fs.readFileSync(sourceFilePath, 'utf-8')
  } else if (sourceType === 'html') {
    const html = fs.readFileSync(sourceFilePath, 'utf-8')
    const extracted = await extractHtmlWithDefuddle(html, `https://local.file/${encodeURIComponent(sourceFileName)}`)
    if (extracted.title) title = extracted.title
    if (extracted.author) extraFm.author = extracted.author
    if (extracted.published) extraFm.published = extracted.published
    body = extracted.markdown
  } else if (sourceType === 'docx') {
    const buf = fs.readFileSync(sourceFilePath)
    const htmlRes = await mammoth.convertToHtml({ buffer: buf })
    const td = createTurndown()
    body = td.turndown(htmlRes.value || '')
  } else if (sourceType === 'pdf') {
    const buf = fs.readFileSync(sourceFilePath)
    try {
      const meta = await getMeta(new Uint8Array(buf))
      const metaTitle = typeof meta?.info?.Title === 'string' ? meta.info.Title.trim() : ''
      if (metaTitle && metaTitle.length <= 120) title = metaTitle
    } catch {
      // ignore metadata extraction errors
    }
    const pdfRes = await extractText(new Uint8Array(buf), { mergePages: false })
    pageCount = pdfRes.totalPages
    const pageTexts = (Array.isArray(pdfRes.text) ? pdfRes.text : [String(pdfRes.text ?? '')]).map((p) =>
      p.replace(/\r\n/g, '\n').trim()
    )
    const nonEmptyPages = pageTexts
      .map((t, idx) => (t ? (pageCount && pageCount > 1 ? `## Page ${idx + 1}\n\n${t}` : t) : ''))
      .filter(Boolean)
    body = nonEmptyPages.join('\n\n')

    const totalVisibleChars = pageTexts.join('').replace(/\s+/g, '').length
    const avgCharsPerPage = pageCount > 0 ? totalVisibleChars / pageCount : totalVisibleChars
    if (pageCount > 0 && totalVisibleChars < 120 && avgCharsPerPage < 30) {
      warnings.push({
        code: 'scanned_pdf_suspected',
        message: translate(language, 'main.ingest.warnScannedPdf', { pages: pageCount })
      })
    }
  } else if (sourceType === 'pptx') {
    const buf = fs.readFileSync(sourceFilePath)
    body = await convertPptxBufferToMarkdown(buf)
  } else if (sourceType === 'xlsx') {
    const buf = fs.readFileSync(sourceFilePath)
    body = await convertXlsxBufferToMarkdown(buf)
  }

  if (!body || body.replace(/\s+/g, '').length < 10) {
    if (!warnings.some((w) => w.code === 'scanned_pdf_suspected')) {
      warnings.push({
        code: 'empty_content',
        message: translate(language, 'main.ingest.warnEmptyContent')
      })
    }
  }

  return buildPreviewPayload({
    sourceType,
    title,
    body,
    frontmatter: extraFm,
    warnings,
    pageCount,
    sourceFilePath,
    sourceFileName,
    language
  })
}
