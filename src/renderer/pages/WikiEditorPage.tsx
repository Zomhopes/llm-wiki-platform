import { stripFencedAndInlineCode } from '@shared/markdown-syntax'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { wrapReportPrompt } from '@shared/opencode-proposal'
import type { DefaultEditorMode, WikiPageDetail, WikiPageSummary } from '@shared/types'
import { MilkdownEditor } from '../components/MilkdownEditor'
import { useI18n } from '../i18n/I18nContext'
import { Search } from 'lucide-react'

interface WikiEditorPageProps {
  pages: WikiPageSummary[]
  selectedRelPath: string | null
  isDark: boolean
  defaultEditorMode?: DefaultEditorMode
  externalChangeTick: { relPath: string; mtimeMs: number } | null
  onSelectPage: (relPath: string) => void
  onSaved: () => Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  onDispatchOpenCodePrompt: (title: string, prompt: string) => void
  onToast: (msg: string) => void
}

export const WikiEditorPage: React.FC<WikiEditorPageProps> = ({
  pages,
  selectedRelPath,
  isDark,
  defaultEditorMode = 'crepe',
  externalChangeTick,
  onSelectPage,
  onSaved,
  onDirtyChange,
  onDispatchOpenCodePrompt,
  onToast
}) => {
  const { t, language } = useI18n()
  const [filter, setFilter] = useState('')
  const [catFilter, setCatFilter] = useState<string>('all')
  const [detail, setDetail] = useState<WikiPageDetail | null>(null)
  const [externalModified, setExternalModified] = useState(false)
  const [reloadVersion, setReloadVersion] = useState(0)

  const loadSeqRef = useRef(0)
  const activeRelRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)

  const handleDirtyChange = (dirty: boolean) => {
    dirtyRef.current = dirty
    onDirtyChange?.(dirty)
  }

  const loadPage = async (rel: string, forceReload = false) => {
    const seq = ++loadSeqRef.current
    try {
      const d = await window.api.readPage(rel)
      if (seq !== loadSeqRef.current) return
      activeRelRef.current = rel
      setDetail(d)
      setExternalModified(false)
      if (forceReload) setReloadVersion((v) => v + 1)
    } catch (e: unknown) {
      if (seq !== loadSeqRef.current) return
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const prevSelectedRef = useRef<string | null>(selectedRelPath)

  useEffect(() => {
    const selectedChanged = prevSelectedRef.current !== selectedRelPath
    prevSelectedRef.current = selectedRelPath
    const target = selectedRelPath ?? (detail ? null : pages[0]?.relPath)
    if (target && target !== activeRelRef.current) {
      void loadPage(target)
    } else if (selectedChanged && target) {
      ++loadSeqRef.current
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRelPath, pages])

  useEffect(() => {
    if (
      externalChangeTick &&
      detail &&
      externalChangeTick.relPath === detail.relPath &&
      externalChangeTick.mtimeMs > detail.diskMtimeMs + 50
    ) {
      setExternalModified(true)
    }
  }, [externalChangeTick, detail])

  const filteredPages = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return pages.filter((p) => {
      if (catFilter !== 'all' && p.category !== catFilter) return false
      if (!q) return true
      return p.name.toLowerCase().includes(q) || p.relPath.toLowerCase().includes(q)
    })
  }, [pages, filter, catFilter])

  const outline = useMemo(() => {
    if (!detail) return []
    const clean = stripFencedAndInlineCode(detail.body)
    return clean
      .split('\n')
      .map((line) => /^(#{1,4})\s+(.+)$/.exec(line.trim()))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => ({ level: m[1].length, text: m[2] }))
  }, [detail])

  const confirmSwitchIfDirty = (rel: string) => {
    if (rel === detail?.relPath) return
    if (dirtyRef.current && !window.confirm(t('editor.confirmSwitchUnsaved'))) {
      return
    }
    onSelectPage(rel)
  }

  const handleJumpWikiLink = (target: string) => {
    const raw = target.trim()
    const cleanFull = raw.replace(/\.md$/i, '').toLowerCase()
    const cleanHead = raw.split('#')[0].replace(/\.md$/i, '').trim().toLowerCase()
    const hit =
      pages.find((p) => p.name.toLowerCase() === cleanFull) ??
      pages.find((p) => p.relPath.replace(/\.md$/i, '').toLowerCase() === cleanFull) ??
      pages.find((p) => p.name.toLowerCase() === cleanHead)
    if (hit) {
      confirmSwitchIfDirty(hit.relPath)
    } else {
      onToast(t('editor.targetNotFound', { target }))
    }
  }

  return (
    <div className="h-[calc(100vh-100px)] grid grid-cols-12 gap-4">
      {/* Left: Wiki File Tree */}
      <div
        className="col-span-3 rounded-xl border flex flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--border-main)' }}>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-faint)' }} />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('editor.filterPlaceholder')}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border text-xs"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="w-full px-2.5 py-1 rounded-lg border text-xs"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
          >
            <option value="all">{t('editor.allCategories', { count: pages.length })}</option>
            <option value="entities">entities</option>
            <option value="concepts">concepts</option>
            <option value="maps">maps</option>
            <option value="sources">sources</option>
            <option value="comparisons">comparisons</option>
            <option value="synthesis">synthesis</option>
            <option value="queries">queries</option>
          </select>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-0.5 text-xs">
          {filteredPages.map((p) => {
            const active = detail?.relPath === p.relPath
            return (
              <button
                key={p.relPath}
                onClick={() => confirmSwitchIfDirty(p.relPath)}
                className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 transition"
                style={{
                  backgroundColor: active ? 'var(--accent-blue-soft)' : 'transparent',
                  color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                }}
              >
                <span className="truncate font-medium">{p.name}</span>
                <span className="text-[10px] mono shrink-0" style={{ color: 'var(--text-faint)' }}>
                  {p.archived ? 'arch' : p.category}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Center: Milkdown Crepe Editor */}
      <div className="col-span-6 h-full min-h-0">
        {detail ? (
          <MilkdownEditor
            key={`${detail.relPath}:${reloadVersion}`}
            fileKey={detail.relPath}
            reloadVersion={reloadVersion}
            relPath={detail.relPath}
            frontmatter={detail.frontmatter}
            initialBody={detail.body}
            initialRawContent={detail.rawContent}
            isDark={isDark}
            defaultMode={defaultEditorMode}
            externalModified={externalModified}
            onReloadExternal={() => void loadPage(detail.relPath, true)}
            onDirtyChange={handleDirtyChange}
            onToast={onToast}
            onOpenWikiLink={handleJumpWikiLink}
            onRefineWithOpenCode={() =>
              onDispatchOpenCodePrompt(
                t('app.refineTitle', { name: detail.name }),
                wrapReportPrompt(
                  t('prompts.refinePage', { path: detail.relPath }),
                  { language }
                )
              )
            }
            onSave={async (payload) => {
              const targetRel = detail.relPath
              const saved = await window.api.savePage(targetRel, payload)
              if (activeRelRef.current === targetRel) {
                setDetail(saved)
                setExternalModified(false)
              }
              await onSaved()
              onToast(t('editor.savedToast', { relPath: targetRel }))
            }}
          />
        ) : (
          <div
            className="h-full rounded-xl border flex items-center justify-center text-xs"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)', color: 'var(--text-faint)' }}
          >
            {t('editor.emptyState')}
          </div>
        )}
      </div>

      {/* Right: Outline & Backlinks */}
      <div
        className="col-span-3 rounded-xl border p-4 overflow-y-auto space-y-5 text-xs"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div>
          <div className="font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>{t('editor.outline')}</div>
          {outline.length === 0 ? (
            <div style={{ color: 'var(--text-faint)' }}>{t('editor.noOutline')}</div>
          ) : (
            <div className="space-y-1">
              {outline.map((h, i) => (
                <div
                  key={i}
                  className="truncate"
                  style={{ paddingLeft: `${(h.level - 1) * 10}px`, color: 'var(--text-main)' }}
                >
                  {h.text}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="pt-3 border-t" style={{ borderColor: 'var(--border-main)' }}>
          <div className="font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
            {t('editor.inbound', { count: detail?.inboundLinks.length ?? 0 })}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {detail?.inboundLinks.map((l) => (
              <button
                key={l.relPath}
                onClick={() => confirmSwitchIfDirty(l.relPath)}
                className="px-2 py-0.5 rounded border mono text-[11px] hover:opacity-80"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                [[{l.name}]]
              </button>
            ))}
          </div>
        </div>

        <div className="pt-3 border-t" style={{ borderColor: 'var(--border-main)' }}>
          <div className="font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
            {t('editor.outbound', { count: detail?.outboundLinks.length ?? 0 })}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {detail?.outboundLinks.map((l, idx) => (
              <button
                key={`${l.name}-${idx}`}
                disabled={!l.relPath}
                onClick={() => l.relPath && confirmSwitchIfDirty(l.relPath)}
                className="px-2 py-0.5 rounded border mono text-[11px] disabled:opacity-50"
                style={{
                  borderColor: l.relPath ? 'var(--border-main)' : 'var(--accent-red)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: l.relPath ? 'var(--text-main)' : 'var(--accent-red)'
                }}
              >
                [[{l.name}]]
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
