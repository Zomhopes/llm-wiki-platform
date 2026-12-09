import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import { Readable, Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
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
import { tMain } from './main-i18n'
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

const WINDOWS_RESERVED_BASENAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

export function sanitizeFileBaseName(
  rawName: string,
  fallback = 'untitled',
  opts?: { stripExtension?: boolean }
): string {
  const stripExtension = opts?.stripExtension !== false
  const withoutExt = stripExtension ? rawName.replace(/\.[^.]+$/, '') : rawName
  let cleaned = withoutExt
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80)
    .trim()
  if (cleaned && WINDOWS_RESERVED_BASENAMES.test(cleaned)) {
    cleaned = `${cleaned}_file`
  }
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
  if (fs.existsSync(abs)) throw new Error('Unable to allocate a unique Markdown filename')
  return normalizeRelPath(path.relative(realRoot, abs))
}

export function archiveRawAttachment(
  vaultRoot: string,
  sourceFilePath: string,
  language: AppLanguage = 'zh-CN'
): string {
  const realRoot = resolveRealOrLexical(vaultRoot)
  if (!fs.existsSync(sourceFilePath) || !fs.statSync(sourceFilePath).isFile()) {
    throw new Error(tMain('err.raw.sourceMissing', { path: path.basename(sourceFilePath) }, language))
  }
  const ext = path.extname(sourceFilePath).toLowerCase()
  if (!ALLOWED_RAW_ATTACHMENT_EXTS.has(ext)) {
    throw new Error(tMain('err.raw.unsupportedArchiveFormat', { type: ext || path.basename(sourceFilePath) }, language))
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
  if (fs.existsSync(dstAbs)) throw new Error(translate(language, 'main.err.rawFileExists', { relPath: candidateRel }))
  if (fs.statSync(sourceFilePath).size > MAX_LOCAL_FILE_BYTES) {
    throw new Error(translate(language, 'main.err.ingestFileTooLarge', { name: path.basename(sourceFilePath) }))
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

function expandIpv6ToGroups(ip: string): number[] {
  const unscoped = ip.split('%')[0]
  const expandedIpv4 = unscoped.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    `${(Number(a) * 256 + Number(b)).toString(16)}:${(Number(c) * 256 + Number(d)).toString(16)}`
  )
  const [left, right] = expandedIpv4.split('::')
  const groups = (part: string) => part ? part.split(':').map((value) => parseInt(value, 16)) : []
  const head = groups(left)
  if (right === undefined) return head
  const tail = groups(right)
  return [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail]
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase()
  const family = net.isIP(trimmed)
  if (family === 4) return isPrivateOrReservedIpv4(trimmed)
  if (family !== 6) return true
  const values = expandIpv6ToGroups(trimmed)
  if (values.length !== 8) return true
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = values
  if (first === 0 && second === 0 && third === 0 && fourth === 0 && fifth === 0 && sixth === 0xffff) {
    return isPrivateOrReservedIpv4([seventh >> 8, seventh & 255, eighth >> 8, eighth & 255].join('.'))
  }
  // Ordinary public IPv6 addresses use global unicast space. Reject transitional and documentation ranges.
  return (first & 0xe000) !== 0x2000 || first === 0x2002 ||
    (first === 0x2001 && (second < 0x0200 || second === 0x0db8))
}

function publicUrlHost(parsed: URL): string {
  return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

export function parsePublicHttpUrl(rawUrl: string, language: AppLanguage = 'zh-CN'): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error(translate(language, 'main.err.ingestInvalidUrl'))
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(translate(language, 'main.err.ingestInvalidProtocol'))
  }
  const host = publicUrlHost(parsed)
  if (!host || parsed.username || parsed.password || host === 'localhost' ||
    host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') ||
    (net.isIP(host) !== 0 && isPrivateOrReservedIp(host))) {
    throw new Error(translate(language, 'main.err.ingestBlockedHost'))
  }
  return parsed
}

export async function assertSafePublicUrl(
  rawUrl: string,
  language: AppLanguage = 'zh-CN',
  lookupImpl: (hostname: string) => Promise<{ address: string }[]> = (h) =>
    dns.lookup(h, { all: true, verbatim: true })
): Promise<URL> {
  const parsed = parsePublicHttpUrl(rawUrl, language)
  const host = publicUrlHost(parsed)
  if (net.isIP(host) !== 0) return parsed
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

export function fetchPublicHttpResponse(
  rawUrl: string,
  init: RequestInit,
  language: AppLanguage,
  opts?: { maxBytes?: number }
): Promise<Response> {
  const url = parsePublicHttpUrl(rawUrl, language)
  const transport = url.protocol === 'https:' ? https : http
  const maxBytes = opts?.maxBytes
  return new Promise((resolve, reject) => {
    const requestHeaders = new Headers(init.headers)
    requestHeaders.set('Accept-Encoding', 'identity')
    const request = transport.get(url, {
      agent: false,
      method: init.method ?? 'GET',
      headers: Object.fromEntries(requestHeaders),
      signal: init.signal ?? undefined,
      lookup: (host, options, callback) => {
        // Use the same checked addresses for the socket connection, without a second DNS lookup.
        void dns.lookup(host, { all: true, verbatim: true }).then((records) => {
          if (!records.length || records.some((record) => isPrivateOrReservedIp(record.address))) {
            callback(new Error(translate(language, 'main.err.ingestBlockedHost')), '')
            return
          }
          const usable = records.filter((record) => !options.family || record.family === options.family)
          const first = usable[0]
          if (!first) {
            callback(new Error(translate(language, 'main.err.ingestDnsFailed', { host })), '')
            return
          }
          if (options.all) callback(null, usable)
          else callback(null, first.address, first.family)
        }, (err) => callback(err, ''))
      }
    }, (incoming) => {
      const status = incoming.statusCode ?? 502
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value === undefined || name === 'connection' || name === 'transfer-encoding') continue
        for (const part of Array.isArray(value) ? value : [value]) headers.append(name, part)
      }

      try {
        if (init.method === 'HEAD' || status === 204 || status === 205 || status === 304) {
          incoming.resume()
          resolve(new Response(null, { status, headers }))
          return
        }
        let body: Readable = incoming
        const encoding = headers.get('content-encoding')?.toLowerCase()
        const decoder = encoding === 'gzip' ? createGunzip() :
          encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : null
        if (decoder) {
          headers.delete('content-encoding')
          headers.delete('content-length')
          incoming.on('error', (err) => decoder.destroy(err))
          decoder.on('close', () => incoming.destroy())
          body = incoming.pipe(decoder)
        }
        if (maxBytes !== undefined) {
          const contentLength = Number(headers.get('content-length'))
          if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            incoming.destroy()
            reject(new Error(translate(language, 'main.err.ingestResponseTooLarge')))
            return
          }
          let totalBytes = 0
          const limiter = new Transform({
            transform(chunk: Buffer, _enc, next) {
              totalBytes += chunk.length
              if (totalBytes > maxBytes) {
                incoming.destroy()
                next(new Error(translate(language, 'main.err.ingestResponseTooLarge')))
                return
              }
              next(null, chunk)
            }
          })
          body.on('error', (err) => limiter.destroy(err))
          limiter.on('close', () => incoming.destroy())
          body = body.pipe(limiter)
        }
        resolve(new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { status, headers }))
      } catch (err) {
        incoming.destroy()
        reject(err)
      }
    })
    request.once('error', reject)
  })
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
  const suggestedFileName = `${sanitizeFileBaseName(cleanTitle, 'imported', { stripExtension: false })}.md`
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

async function readResponseTextWithLimit(
  res: Response, maxBytes: number, language: AppLanguage, signal: AbortSignal
): Promise<string> {
  const tooLarge = () => new Error(translate(language, 'main.err.ingestResponseTooLarge'))
  if (Number(res.headers.get('content-length')) > maxBytes) throw tooLarge()
  const reader = res.body?.getReader()
  if (!reader) return ''
  const onAbort = () => { void reader.cancel(signal.reason).catch(() => {}) }
  signal.addEventListener('abort', onAbort, { once: true })
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return text + decoder.decode()
      total += value.byteLength
      if (total > maxBytes) throw tooLarge()
      text += decoder.decode(value, { stream: true })
    }
  } catch (err) {
    void reader.cancel(err).catch(() => {})
    throw err
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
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
  const fetchFn = opts.fetchImpl ?? ((url: string, init: RequestInit) => fetchPublicHttpResponse(url, init, language))
  const validateUrl = async (url: string) => opts.fetchImpl
    ? assertSafePublicUrl(url, language, opts.lookupImpl)
    : parsePublicHttpUrl(url, language)
  let currentUrl = await validateUrl(rawUrl)
  let html = ''
  let finalUrl = currentUrl.toString()

  for (let hop = 0; hop <= MAX_WEB_REDIRECTS; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), WEB_FETCH_TIMEOUT_MS)
    let res: Response | undefined
    try {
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
      } catch (err) {
        if (controller.signal.aborted) throw err
        throw new Error(translate(language, 'main.err.ingestFetchFailed', {
          detail: err instanceof Error ? err.message : String(err)
        }))
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) throw new Error(translate(language, 'main.err.ingestFetchHttp', { status: res.status }))
        if (hop >= MAX_WEB_REDIRECTS) throw new Error(translate(language, 'main.err.ingestTooManyRedirects'))
        void res.body?.cancel().catch(() => {})
        currentUrl = await validateUrl(new URL(location, currentUrl).href)
        finalUrl = currentUrl.href
        continue
      }

      if (!res.ok) throw new Error(translate(language, 'main.err.ingestFetchHttp', { status: res.status }))
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
      if (contentType && !contentType.includes('html') && !contentType.includes('text/') && !contentType.includes('xml')) {
        throw new Error(translate(language, 'main.err.ingestUnsupportedContentType', { type: contentType }))
      }
      html = await readResponseTextWithLimit(res, MAX_WEB_RESPONSE_BYTES, language, controller.signal)
      break
    } catch (err) {
      if (controller.signal.aborted) throw new Error(translate(language, 'main.err.ingestFetchTimeout'))
      throw err
    } finally {
      clearTimeout(timer)
      if (res?.body && !res.bodyUsed) void res.body.cancel().catch(() => {})
    }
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

function createDocumentZipReader(language: AppLanguage) {
  let uncompressedBytes = 0
  return (entry: JSZip.JSZipObject): Promise<string> => new Promise((resolve, reject) => {
    const decoder = new TextDecoder()
    const stream = entry.nodeStream('nodebuffer')
    let text = ''
    stream.on('error', reject)
    stream.on('end', () => resolve(text + decoder.decode()))
    stream.on('data', (chunk: Buffer) => {
      uncompressedBytes += chunk.length
      if (uncompressedBytes > MAX_LOCAL_FILE_BYTES) {
        stream.pause()
        reject(new Error(translate(language, 'main.err.ingestExpandedFileTooLarge')))
        return
      }
      text += decoder.decode(chunk, { stream: true })
    })
  })
}

async function convertPptxBufferToMarkdown(buf: Buffer, language: AppLanguage): Promise<string> {
  const readEntry = createDocumentZipReader(language)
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
    const xml = await readEntry(zip.files[slideEntries[i]])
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

async function verifyZipUncompressedLimit(buf: Buffer, language: AppLanguage): Promise<void> {
  const zip = await JSZip.loadAsync(buf)
  let totalBytes = 0
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream('nodebuffer')
      stream.on('error', reject)
      stream.on('end', () => resolve())
      stream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length
        if (totalBytes > MAX_LOCAL_FILE_BYTES) {
          stream.pause()
          reject(new Error(translate(language, 'main.err.ingestExpandedFileTooLarge')))
        }
      })
    })
  }
}

async function convertXlsxBufferToMarkdown(buf: Buffer, language: AppLanguage): Promise<string> {
  const readEntry = createDocumentZipReader(language)
  const zip = await JSZip.loadAsync(buf)
  const zipByLower = new Map<string, JSZip.JSZipObject>()
  for (const [name, obj] of Object.entries(zip.files)) {
    zipByLower.set(name.replace(/\\/g, '/').toLowerCase(), obj)
  }
  const getZipEntry = (relPath: string): JSZip.JSZipObject | undefined =>
    zip.file(relPath) ?? zipByLower.get(relPath.replace(/\\/g, '/').toLowerCase())

  const sharedStrings: string[] = []
  const ssFile = getZipEntry('xl/sharedStrings.xml')
  if (ssFile) {
    const ssXml = await readEntry(ssFile)
    const siRe = /<(?:[\w-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?si>/g
    let sim: RegExpExecArray | null
    while ((sim = siRe.exec(ssXml)) !== null) {
      const parts: string[] = []
      const tRe = /<(?:[\w-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?t>/g
      let tm: RegExpExecArray | null
      while ((tm = tRe.exec(sim[1])) !== null) {
        parts.push(decodeXmlEntities(tm[1]))
      }
      sharedStrings.push(parts.join(''))
    }
  }

  const sheetFiles = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name.replace(/\\/g, '/')))
    .sort((a, b) => Number(a.match(/sheet(\d+)\.xml$/i)?.[1]) - Number(b.match(/sheet(\d+)\.xml$/i)?.[1]))
  const attributes = (tag: string) => new Map(
    [...tag.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)].map((m) => [m[1], decodeXmlEntities(m[3])])
  )
  const targets = new Map<string, string>()
  const rels = getZipEntry('xl/_rels/workbook.xml.rels')
  if (rels) {
    for (const [tag] of (await readEntry(rels)).matchAll(/<(?:[\w-]+:)?Relationship\b[^>]*>/g)) {
      const fields = attributes(tag)
      const id = fields.get('Id')
      const target = fields.get('Target')
      if (!id || !target || fields.get('TargetMode') === 'External' ||
        !fields.get('Type')?.endsWith('/worksheet')) continue
      const normalizedTarget = target.replace(/\\/g, '/')
      const rel = path.posix.normalize(normalizedTarget.startsWith('/') ? normalizedTarget.slice(1) : `xl/${normalizedTarget}`)
      if (rel.startsWith('xl/') && getZipEntry(rel)) targets.set(id, rel)
    }
  }

  const workbook = getZipEntry('xl/workbook.xml')
  const sheets = workbook ? [...(await readEntry(workbook)).matchAll(/<(?:[\w-]+:)?sheet\b[^>]*>/g)]
    .map(([tag]) => attributes(tag)) : []
  const mappedPaths = sheets.map((sheet) => targets.get(sheet.get('r:id') ?? ''))
  const hasRelationships = targets.size > 0
  const sheetEntries = (sheets.length > 0 ? sheets : sheetFiles.map(() => new Map<string, string>()))
    .flatMap((sheet, i) => {
      const rel = hasRelationships && sheet.has('r:id') ? mappedPaths[i] : sheetFiles[i]
      const file = rel ? getZipEntry(rel) : undefined
      return file ? [{ file, title: sheet.get('name') || `Sheet ${i + 1}` }] : []
    })

  const MAX_XLSX_COLS = 200
  const MAX_XLSX_ROWS = 2000
  const blocks: string[] = []
  for (const { file, title } of sheetEntries) {
    const xml = await readEntry(file)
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
      blocks.push(`## ${title}\n\n${tableLines.join('\n')}`)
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
    await verifyZipUncompressedLimit(buf, language)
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
    body = await convertPptxBufferToMarkdown(buf, language)
  } else if (sourceType === 'xlsx') {
    const buf = fs.readFileSync(sourceFilePath)
    body = await convertXlsxBufferToMarkdown(buf, language)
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
