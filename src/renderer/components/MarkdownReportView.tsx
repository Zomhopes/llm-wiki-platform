import React, { useMemo } from 'react'
import { Marked } from 'marked'
import type { WikiPageSummary } from '@shared/types'
import { useI18n } from '../i18n/I18nContext'

interface MarkdownReportViewProps {
  markdown: string
  pages: WikiPageSummary[]
  onOpenPageDrawer: (relPath: string) => void
  onToast?: (msg: string) => void
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function isSafeHttpUrl(href: string): boolean {
  try {
    const u = new URL(href)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

interface PageLookup {
  byName: Map<string, string>
  byRel: Map<string, string>
  byWikiRel: Map<string, string>
}

function resolveLookupTarget(raw: string, lookup: PageLookup): string | undefined {
  const tryOne = (cand: string): string | undefined => {
    const clean = cand
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.md$/i, '')
      .normalize('NFC')
      .toLowerCase()
    if (!clean) return undefined
    if (!clean.includes('/')) {
      const hit = lookup.byName.get(clean)
      if (hit) return hit
    }
    return lookup.byRel.get(clean) ?? lookup.byWikiRel.get(clean)
  }

  const exact = tryOne(raw)
  if (exact) return exact
  if (raw.includes('#')) {
    const head = raw.split('#')[0].trim()
    if (head) return tryOne(head)
  }
  return undefined
}

function decorateWikiLinksOutsideCode(
  html: string,
  lookup: PageLookup,
  previewTitlePrefix: string
): string {
  // 拆分 <pre>...</pre>、<code>...</code>、<a>...</a> 与标签，保护其内部不被替换
  const segments = html.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<a\b[\s\S]*?<\/a>|<[^>]+>)/gi)
  const tokenRe = /(\[\[[^\]]+\]\]|wiki\/[^\s`'"()[\],，。；;：:<>]+?\.md)/g

  return segments
    .map((seg) => {
      if (!seg || seg.startsWith('<')) return seg
      return seg.replace(tokenRe, (token) => {
        const decodedToken = decodeBasicHtmlEntities(token)
        let targetRel: string | undefined
        if (decodedToken.startsWith('[[')) {
          const inner = decodedToken.slice(2, -2).split('|')[0].trim()
          targetRel = resolveLookupTarget(inner, lookup)
        } else {
          targetRel = resolveLookupTarget(decodedToken, lookup)
        }
        if (targetRel) {
          return `<button type="button" class="wiki-report-link" data-wiki-rel="${escapeHtml(targetRel)}" title="${escapeHtml(previewTitlePrefix)}${escapeHtml(targetRel)}">${token}</button>`
        }
        return `<span class="wiki-report-link-muted">${token}</span>`
      })
    })
    .join('')
}

export const MarkdownReportView: React.FC<MarkdownReportViewProps> = ({
  markdown,
  pages,
  onOpenPageDrawer,
  onToast
}) => {
  const { t } = useI18n()
  const copyCodeLabel = t('markdownReport.copyCode')
  const previewTitleTemplate = t('markdownReport.previewPageTitle', { rel: '' })
  const pageLookup = useMemo<PageLookup>(() => {
    const byName = new Map<string, string>()
    const byRel = new Map<string, string>()
    const byWikiRel = new Map<string, string>()
    for (const p of pages) {
      const relNoExt = p.relPath.replace(/\.md$/i, '').normalize('NFC').toLowerCase()
      byRel.set(relNoExt, p.relPath)
      const wikiRel = relNoExt.startsWith('wiki/') ? relNoExt.slice('wiki/'.length) : relNoExt
      if (!byWikiRel.has(wikiRel)) byWikiRel.set(wikiRel, p.relPath)
      const key = p.name.normalize('NFC').toLowerCase()
      if (!byName.has(key)) {
        byName.set(key, p.relPath)
      }
    }
    return { byName, byRel, byWikiRel }
  }, [pages])

  const renderedHtml = useMemo(() => {
    if (!markdown.trim()) return ''
    const md = new Marked({ gfm: true, breaks: true })
    md.use({
      renderer: {
        html({ text }) {
          return escapeHtml(text)
        },
        link({ href, title, tokens }) {
          const inner = this.parser.parseInline(tokens)
          if (!href || !isSafeHttpUrl(href)) {
            return inner
          }
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
          return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`
        },
        image({ href, title, text }) {
          if (!href || !isSafeHttpUrl(href)) {
            return `<span class="wiki-report-link-muted">${escapeHtml(text || href || '[image]')}</span>`
          }
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
          return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text ?? '')}"${titleAttr} loading="lazy" />`
        },
        code({ text, lang }) {
          const language = (lang ?? '').trim() || 'text'
          const encoded = encodeURIComponent(text)
          return [
            '<div class="wiki-report-codeblock">',
            '<div class="wiki-report-codehead">',
            `<span>${escapeHtml(language)}</span>`,
            `<button type="button" class="wiki-report-copybtn" data-copy-code="${escapeHtml(encoded)}">${escapeHtml(copyCodeLabel)}</button>`,
            '</div>',
            `<pre><code>${escapeHtml(text)}</code></pre>`,
            '</div>'
          ].join('')
        }
      }
    })
    const rawHtml = md.parse(markdown) as string
    return decorateWikiLinksOutsideCode(rawHtml, pageLookup, previewTitleTemplate)
  }, [markdown, pageLookup, copyCodeLabel, previewTitleTemplate])

  const handleContainerClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (!target) return

    const wikiBtn = target.closest<HTMLElement>('button[data-wiki-rel]')
    if (wikiBtn) {
      e.preventDefault()
      e.stopPropagation()
      const rel = wikiBtn.getAttribute('data-wiki-rel')
      if (rel) onOpenPageDrawer(rel)
      return
    }

    const copyBtn = target.closest<HTMLElement>('button[data-copy-code]')
    if (copyBtn) {
      const raw = copyBtn.getAttribute('data-copy-code')
      if (raw) {
        try {
          await navigator.clipboard.writeText(decodeURIComponent(raw))
          onToast?.(t('markdownReport.copiedCode'))
        } catch {
          onToast?.(t('common.copyFailed'))
        }
      }
    }
  }

  return (
    <div
      className="wiki-report-prose"
      onClick={(e) => void handleContainerClick(e)}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  )
}
