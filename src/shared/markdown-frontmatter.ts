import type { WikiFrontmatter } from './types'

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const EMPTY_FM_RE = /^---\r?\n---(?:\r?\n|$)/

export function splitMarkdownFrontmatter(raw: string): { yamlBlock?: string; body: string } {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const match = EMPTY_FM_RE.exec(normalized) ?? FM_RE.exec(normalized)
  if (!match) return { body: normalized }
  return {
    yamlBlock: match[1] ?? '',
    body: normalized.slice(match[0].length).replace(/^\n+/, '')
  }
}

export function normalizeFrontmatter(obj: Record<string, unknown>): WikiFrontmatter {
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
