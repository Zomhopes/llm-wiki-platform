import yaml from 'js-yaml'
import { isEscapedAt, restoreSyntaxFromCrepe, stripFencedAndInlineCode } from '@shared/markdown-syntax'
import type { WikiFrontmatter } from '@shared/types'

export { restoreSyntaxFromCrepe, stripFencedAndInlineCode }

export interface ParsedMarkdownDoc {
  frontmatter: WikiFrontmatter
  hasFrontmatter: boolean
  body: string
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const EMPTY_FM_RE = /^---\r?\n---(?:\r?\n|$)/

function stripQuoted(val: string): string {
  const t = val.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

function parseFallbackFrontmatter(yamlBlock: string): Record<string, unknown> {
  const parsed: Record<string, unknown> = {}
  let currentListKey: string | null = null
  for (const line of yamlBlock.split('\n')) {
    const listItem = /^\s*-\s+(.*)$/.exec(line)
    if (listItem && currentListKey) {
      const arr = Array.isArray(parsed[currentListKey]) ? (parsed[currentListKey] as unknown[]) : []
      arr.push(stripQuoted(listItem[1]))
      parsed[currentListKey] = arr
      continue
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (kv) {
      const key = kv[1]
      const rawVal = kv[2].trim()
      if (rawVal === '') {
        parsed[key] = []
        currentListKey = key
      } else {
        currentListKey = null
        if (rawVal === 'true') parsed[key] = true
        else if (rawVal === 'false') parsed[key] = false
        else parsed[key] = stripQuoted(rawVal)
      }
    }
  }
  return parsed
}

export function parseMarkdownDoc(raw: string): ParsedMarkdownDoc {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const emptyMatch = EMPTY_FM_RE.exec(normalized)
  if (emptyMatch) {
    return {
      frontmatter: {},
      hasFrontmatter: true,
      body: normalized.slice(emptyMatch[0].length).replace(/^\n+/, '')
    }
  }
  const match = FM_RE.exec(normalized)
  if (!match) {
    return {
      frontmatter: {},
      hasFrontmatter: false,
      body: normalized
    }
  }
  const yamlBlock = match[1]
  const body = normalized.slice(match[0].length).replace(/^\n+/, '')
  let parsed: Record<string, unknown> = {}
  try {
    const loaded = yaml.load(yamlBlock)
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      parsed = loaded as Record<string, unknown>
    }
  } catch {
    parsed = parseFallbackFrontmatter(yamlBlock)
  }
  return {
    frontmatter: normalizeFrontmatter(parsed),
    hasFrontmatter: true,
    body
  }
}

function normalizeFrontmatter(obj: Record<string, unknown>): WikiFrontmatter {
  const out: WikiFrontmatter = { ...obj }
  const rawTags = obj.tags
  if (typeof rawTags === 'string') {
    out.tags = rawTags
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  } else if (Array.isArray(rawTags)) {
    out.tags = rawTags.map((x) => String(x))
  }
  const rawSources = obj.sources
  if (typeof rawSources === 'string') {
    out.sources = rawSources
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  } else if (Array.isArray(rawSources)) {
    out.sources = rawSources.map((x) => String(x))
  }
  if (obj.created instanceof Date) {
    out.created = obj.created.toISOString().slice(0, 10)
  }
  if (obj.updated instanceof Date) {
    out.updated = obj.updated.toISOString().slice(0, 10)
  }
  return out
}

export function serializeMarkdownDoc(
  frontmatter: WikiFrontmatter | null,
  body: string
): string {
  const cleanBody = body.replace(/\r\n/g, '\n').replace(/^\n+/, '')
  if (!frontmatter || Object.keys(frontmatter).length === 0) {
    return cleanBody.endsWith('\n') || cleanBody === '' ? cleanBody : cleanBody + '\n'
  }
  const cleanFm: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(frontmatter)) {
    if (v !== undefined) {
      cleanFm[k] = v
    }
  }
  if (Object.keys(cleanFm).length === 0) {
    return cleanBody.endsWith('\n') || cleanBody === '' ? cleanBody : cleanBody + '\n'
  }
  const dumped = yaml
    .dump(cleanFm, {
      lineWidth: 120,
      noRefs: true,
      flowLevel: 1
    })
    .trimEnd()
  const tail = cleanBody ? `\n${cleanBody.endsWith('\n') ? cleanBody : cleanBody + '\n'}` : '\n'
  return `---\n${dumped}\n---${tail}`
}

export function extractOutlineHeadings(body: string): { level: number; text: string }[] {
  const withoutCode = stripFencedAndInlineCode(body)
  const headings: { level: number; text: string }[] = []
  for (const line of withoutCode.split('\n')) {
    const m = /^(#{1,4})\s+(.+?)\s*$/.exec(line)
    if (m) {
      headings.push({ level: m[1].length, text: m[2] })
    }
  }
  return headings
}

export function extractWikiLinks(content: string): string[] {
  const { body } = parseMarkdownDoc(content)
  const withoutCode = stripFencedAndInlineCode(body)
  const out: string[] = []
  const re = /!?\[\[([^\]|\r\n]+?)(?:\|[^\]\r\n]*)?\]\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(withoutCode)) !== null) {
    if (isEscapedAt(withoutCode, m.index)) continue
    const target = m[1].trim()
    if (target) out.push(target)
  }
  return out
}
