import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { ExternalEditorApp, LogDocumentData, LogEntry, WikiPageSummary } from '@shared/types'
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileCode2,
  FolderOpen,
  ListTree,
  Plus,
  RefreshCw,
  ScrollText,
  Search
} from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface LogPageProps {
  workspaceKey: string
  pages: WikiPageSummary[]
  externalEditor: ExternalEditorApp
  onOpenPageDrawer: (relPath: string) => void
  onLogUpdated: () => Promise<void>
  onToast: (msg: string) => void
}

const EXTERNAL_EDITOR_LABELS: Record<ExternalEditorApp, string> = {
  obsidian: 'Obsidian',
  vscode: 'VS Code',
  cursor: 'Cursor',
  typora: 'Typora'
}

function getOpBadgeStyle(opType: string): { color: string; bg: string } {
  const key = opType.trim().toLowerCase()
  if (key === 'ingest') {
    return { color: 'var(--accent-green)', bg: 'var(--accent-green-soft)' }
  }
  if (key === 'lint') {
    return { color: 'var(--accent-amber)', bg: 'var(--accent-amber-soft)' }
  }
  if (key === 'delete' || key === 'remove') {
    return { color: 'var(--accent-red)', bg: 'var(--accent-red-soft)' }
  }
  return { color: 'var(--accent-blue)', bg: 'var(--accent-blue-soft)' }
}

function todayLocalYYYYMMDD(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export const LogPage: React.FC<LogPageProps> = ({
  workspaceKey,
  pages,
  externalEditor,
  onOpenPageDrawer,
  onLogUpdated,
  onToast
}) => {
  const { t } = useI18n()
  const [data, setData] = useState<LogDocumentData | null>(null)
  const [loading, setLoading] = useState(true)
  const [viewMode, setViewMode] = useState<'timeline' | 'raw'>('timeline')
  const [query, setQuery] = useState('')
  const [opFilter, setOpFilter] = useState<string>('all')
  const [monthFilter, setMonthFilter] = useState<string>('all')
  const [expandedEntries, setExpandedEntries] = useState<Record<string, boolean>>({})
  const loadSeqRef = React.useRef(0)

  // Manual append form state
  const [composerOpen, setComposerOpen] = useState(false)
  const [formOpType, setFormOpType] = useState('update')
  const [formDate, setFormDate] = useState(todayLocalYYYYMMDD())
  const [formTitle, setFormTitle] = useState('')
  const [formAffected, setFormAffected] = useState('1')
  const [formBullets, setFormBullets] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const loadLogs = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    try {
      const res = await window.api.getLogs()
      if (seq !== loadSeqRef.current) return
      setData(res)
    } catch (e: unknown) {
      if (seq !== loadSeqRef.current) return
      onToast(t('logs.loadFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false)
      }
    }
  }, [onToast, t])

  useEffect(() => {
    setQuery('')
    setOpFilter('all')
    setMonthFilter('all')
    setExpandedEntries({})
    setComposerOpen(false)
    setFormDate(todayLocalYYYYMMDD())
    void loadLogs()
  }, [loadLogs, workspaceKey])

  const pageLookups = useMemo(() => {
    const byName = new Map<string, string>()
    const byRel = new Map<string, string>()
    const byWikiRel = new Map<string, string>()
    for (const p of pages) {
      const relNoExt = p.relPath.replace(/\.md$/i, '').normalize('NFC').toLowerCase()
      byRel.set(relNoExt, p.relPath)
      const wikiRel = relNoExt.startsWith('wiki/') ? relNoExt.slice('wiki/'.length) : relNoExt
      if (!byWikiRel.has(wikiRel)) byWikiRel.set(wikiRel, p.relPath)
      const key = p.name.normalize('NFC').toLowerCase()
      if (!byName.has(key)) byName.set(key, p.relPath)
    }
    return { byName, byRel, byWikiRel }
  }, [pages])

  const opTypes = useMemo(() => {
    if (!data) return []
    return Object.entries(data.opCounts).sort((a, b) => b[1] - a[1])
  }, [data])

  const filteredEntries = useMemo(() => {
    if (!data) return []
    const q = query.trim().toLowerCase()
    return data.entries
      .map((entry, allIdx) => ({
        entry,
        stableKey: `${entry.date}|${entry.opType}|${entry.title}|${allIdx}`
      }))
      .filter(({ entry }) => {
        if (opFilter !== 'all' && entry.opType !== opFilter) return false
        if (monthFilter !== 'all' && !entry.date.startsWith(monthFilter)) return false
        if (!q) return true
        return (
          entry.title.toLowerCase().includes(q) ||
          entry.date.includes(q) ||
          entry.opType.toLowerCase().includes(q) ||
          entry.bullets.some((b) => b.toLowerCase().includes(q)) ||
          entry.rawBlock.toLowerCase().includes(q)
        )
      })
  }, [data, opFilter, monthFilter, query])

  const groupedByMonth = useMemo(() => {
    const groups: { month: string; items: { entry: LogEntry; stableKey: string }[] }[] = []
    const map = new Map<string, { entry: LogEntry; stableKey: string }[]>()
    filteredEntries.forEach(({ entry, stableKey }) => {
      const month = entry.date.slice(0, 7) || t('logs.unknownDate')
      let arr = map.get(month)
      if (!arr) {
        arr = []
        map.set(month, arr)
        groups.push({ month, items: arr })
      }
      arr.push({ entry, stableKey })
    })
    return groups
  }, [filteredEntries, t])

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      onToast(t('common.copiedItem', { label }))
    } catch {
      onToast(t('common.copyFailed'))
    }
  }

  const handleAppendSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!formTitle.trim()) {
      onToast(t('logs.titleRequired'))
      return
    }
    setSubmitting(true)
    try {
      const bullets = formBullets
        .split('\n')
        .map((line) => line.replace(/^-\s+/, '').trim())
        .filter(Boolean)
      const next = await window.api.appendLogEntry({
        opType: formOpType.trim() || 'update',
        title: formTitle.trim(),
        bullets,
        affectedCount: Math.max(0, Number(formAffected) || 0),
        date: formDate
      })
      setData(next)
      setComposerOpen(false)
      setFormTitle('')
      setFormBullets('')
      setFormAffected('1')
      await onLogUpdated()
      onToast(t('logs.appendSuccess'))
    } catch (err: unknown) {
      onToast(t('logs.appendFailed', { error: err instanceof Error ? err.message : String(err) }))
    } finally {
      setSubmitting(false)
    }
  }

  const renderBulletText = (text: string) => {
    const tokenRe = /(\[\[[^\]]+\]\]|wiki\/[^`'"()[\],，。；;：:\r\n]+?\.md)/g
    const parts: React.ReactNode[] = []
    let lastIndex = 0
    let m: RegExpExecArray | null
    let keyIdx = 0

    const resolveLink = (raw: string): string | undefined => {
      const tryOne = (cand: string) => {
        const clean = cand
          .trim()
          .replace(/\\/g, '/')
          .replace(/^\/+/, '')
          .replace(/\.md$/i, '')
          .normalize('NFC')
          .toLowerCase()
        if (!clean) return undefined
        if (!clean.includes('/')) {
          const hit = pageLookups.byName.get(clean)
          if (hit) return hit
        }
        return pageLookups.byRel.get(clean) ?? pageLookups.byWikiRel.get(clean)
      }
      const exact = tryOne(raw)
      if (exact) return exact
      if (raw.includes('#')) {
        return tryOne(raw.split('#')[0])
      }
      return undefined
    }

    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > lastIndex) {
        parts.push(text.slice(lastIndex, m.index))
      }
      const token = m[0]
      let targetRel: string | undefined

      if (token.startsWith('[[')) {
        const inner = token.slice(2, -2).split('|')[0].trim()
        targetRel = resolveLink(inner)
      } else {
        targetRel = resolveLink(token)
      }

      if (targetRel) {
        const rel = targetRel
        parts.push(
          <button
            key={`lnk-${keyIdx++}`}
            onClick={() => onOpenPageDrawer(rel)}
            className="underline decoration-dotted font-medium hover:opacity-80 mx-0.5"
            style={{ color: 'var(--accent-blue)' }}
            title={t('logs.openDetailTitle', { rel })}
          >
            {token}
          </button>
        )
      } else {
        parts.push(
          <span key={`txt-${keyIdx++}`} className="mono text-[11px]" style={{ color: 'var(--text-main)' }}>
            {token}
          </span>
        )
      }
      lastIndex = m.index + token.length
    }

    if (lastIndex < text.length) {
      parts.push(text.slice(lastIndex))
    }
    return parts.length > 0 ? parts : text
  }

  return (
    <div className="max-w-[1220px] mx-auto space-y-5">
      {/* Top Header & Actions */}
      <div
        className="rounded-xl p-5 border flex flex-wrap items-center justify-between gap-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <ScrollText className="w-5 h-5" style={{ color: 'var(--accent-blue)' }} />
            <h2 className="text-[15px] font-semibold">{t('logs.pageTitle')}</h2>
            <span
              className="mono text-xs px-2 py-0.5 rounded"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
            >
              {t('logs.summaryBadge', { total: data?.totalCount ?? 0, months: data?.months.length ?? 0 })}
            </span>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('logs.pageSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            onClick={() => setComposerOpen((v) => !v)}
            className="px-3.5 py-2 rounded-lg text-white font-medium flex items-center gap-1.5 hover:opacity-90"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            <Plus className="w-3.5 h-3.5" /> {t('logs.recordBtn')}
          </button>
          <button
            onClick={() => void loadLogs()}
            className="px-3 py-2 rounded-lg border font-medium flex items-center gap-1.5 hover:opacity-85"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> {t('common.refresh')}
          </button>
          <button
            disabled={!data?.exists}
            onClick={() => void window.api.openInFinder('log.md')}
            className="px-3 py-2 rounded-lg border font-medium flex items-center gap-1.5 disabled:opacity-40 hover:opacity-85"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
          >
            <FolderOpen className="w-3.5 h-3.5" /> Finder
          </button>
          <button
            disabled={!data?.exists}
            onClick={() => void window.api.openInExternalEditor('log.md')}
            className="px-3 py-2 rounded-lg border font-medium flex items-center gap-1.5 disabled:opacity-40 hover:opacity-85"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
          >
            <ExternalLink className="w-3.5 h-3.5" /> {t('common.openInEditor', { editor: EXTERNAL_EDITOR_LABELS[externalEditor] })}
          </button>
        </div>
      </div>

      {/* Manual Log Entry Composer */}
      {composerOpen && (
        <form
          onSubmit={(e) => void handleAppendSubmit(e)}
          className="rounded-xl p-5 border space-y-3.5 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--accent-blue)' }}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[13px]">{t('logs.composerTitle')}</span>
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="hover:underline"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('logs.collapse')}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-4 space-y-1">
              <label className="block font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('logs.opType')}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {['update', 'ingest', 'lint', 'query'].map((op) => {
                  const active = formOpType === op
                  return (
                    <button
                      key={op}
                      type="button"
                      onClick={() => setFormOpType(op)}
                      className="px-2.5 py-1 rounded-md border mono font-medium"
                      style={{
                        borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                        color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                      }}
                    >
                      {op}
                    </button>
                  )
                })}
                <input
                  value={formOpType}
                  onChange={(e) => setFormOpType(e.target.value)}
                  className="w-24 px-2 py-1 rounded-md border mono"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                  placeholder={t('logs.opCustomPlaceholder')}
                />
              </div>
            </div>

            <div className="md:col-span-3 space-y-1">
              <label className="block font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('logs.date')}
              </label>
              <input
                type="date"
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border mono"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
              />
            </div>

            <div className="md:col-span-3 space-y-1">
              <label className="block font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('logs.title')}
              </label>
              <input
                required
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder={t('logs.titlePlaceholder')}
                className="w-full px-2.5 py-1.5 rounded-lg border"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
              />
            </div>

            <div className="md:col-span-2 space-y-1">
              <label className="block font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('logs.affectedCount')}
              </label>
              <input
                type="number"
                min={0}
                value={formAffected}
                onChange={(e) => setFormAffected(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border mono"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-medium" style={{ color: 'var(--text-muted)' }}>
              {t('logs.bulletsLabel')}
            </label>
            <textarea
              rows={3}
              value={formBullets}
              onChange={(e) => setFormBullets(e.target.value)}
              placeholder={t('logs.bulletsPlaceholder')}
              className="w-full p-2.5 rounded-lg border text-xs leading-5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="px-3 py-1.5 rounded-lg border"
              style={{ borderColor: 'var(--border-main)' }}
            >
              {t('common.cancel')}
            </button>
            <button
              disabled={submitting}
              type="submit"
              className="px-4 py-1.5 rounded-lg text-white font-medium disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              {submitting ? t('logs.writing') : t('logs.writeBtn')}
            </button>
          </div>
        </form>
      )}

      {/* Filter & View Switch Bar */}
      <div
        className="rounded-xl p-3.5 border flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          {viewMode === 'timeline' && (
            <>
              <div className="relative flex-1 min-w-[200px] max-w-[340px]">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-faint)' }}
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('logs.searchPlaceholder')}
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-main)',
                    color: 'var(--text-main)'
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  onClick={() => setOpFilter('all')}
                  className="px-2.5 py-1 rounded-lg border font-medium"
                  style={{
                    borderColor: opFilter === 'all' ? 'var(--accent-blue)' : 'var(--border-main)',
                    backgroundColor: opFilter === 'all' ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                    color: opFilter === 'all' ? 'var(--accent-blue)' : 'var(--text-muted)'
                  }}
                >
                  {t('logs.filterAll', { count: data?.totalCount ?? 0 })}
                </button>
                {opTypes.map(([op, count]) => {
                  const active = opFilter === op
                  const st = getOpBadgeStyle(op)
                  return (
                    <button
                      key={op}
                      onClick={() => setOpFilter(op)}
                      className="px-2.5 py-1 rounded-lg border mono font-medium"
                      style={{
                        borderColor: active ? st.color : 'var(--border-main)',
                        backgroundColor: active ? st.bg : 'var(--bg-subtle)',
                        color: active ? st.color : 'var(--text-muted)'
                      }}
                    >
                      {op} ({count})
                    </button>
                  )
                })}
              </div>

              {data && data.months.length > 0 && (
                <div className="flex items-center gap-1.5 text-xs">
                  <Calendar className="w-3.5 h-3.5" style={{ color: 'var(--text-faint)' }} />
                  <select
                    value={monthFilter}
                    onChange={(e) => setMonthFilter(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border mono text-xs"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-main)',
                      color: 'var(--text-main)'
                    }}
                  >
                    <option value="all">{t('logs.allMonths')}</option>
                    {data.months.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}
        </div>

        <div
          className="inline-flex p-0.5 rounded-lg border text-xs shrink-0"
          style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <button
            onClick={() => setViewMode('timeline')}
            className="px-3 py-1 rounded-md font-medium flex items-center gap-1.5"
            style={{
              backgroundColor: viewMode === 'timeline' ? 'var(--bg-surface)' : 'transparent',
              color: viewMode === 'timeline' ? 'var(--text-main)' : 'var(--text-muted)'
            }}
          >
            <ListTree className="w-3.5 h-3.5" /> {t('logs.viewTimeline')}
          </button>
          <button
            onClick={() => setViewMode('raw')}
            className="px-3 py-1 rounded-md font-medium flex items-center gap-1.5"
            style={{
              backgroundColor: viewMode === 'raw' ? 'var(--bg-surface)' : 'transparent',
              color: viewMode === 'raw' ? 'var(--text-main)' : 'var(--text-muted)'
            }}
          >
            <FileCode2 className="w-3.5 h-3.5" /> {t('logs.viewRaw')}
          </button>
        </div>
      </div>

      {/* Main Body */}
      {loading && !data ? (
        <div
          className="rounded-xl p-10 border text-center text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)', color: 'var(--text-faint)' }}
        >
          {t('logs.reading')}
        </div>
      ) : viewMode === 'raw' ? (
        <div
          className="rounded-xl border overflow-hidden"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
        >
          <div
            className="px-4 py-2.5 border-b flex items-center justify-between text-xs"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
          >
            <span className="mono" style={{ color: 'var(--text-muted)' }}>
              {t('logs.rawHeader', { chars: data?.rawContent.length ?? 0 })}
            </span>
            <button
              disabled={!data?.rawContent}
              onClick={() => data && void handleCopyText(data.rawContent, t('logs.rawFullLabel'))}
              className="px-2.5 py-1 rounded-md border font-medium flex items-center gap-1 disabled:opacity-40"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
            >
              <Copy className="w-3.5 h-3.5" /> {t('logs.copyFull')}
            </button>
          </div>
          <pre
            className="p-5 mono text-xs leading-6 overflow-x-auto max-h-[640px] overflow-y-auto whitespace-pre-wrap"
            style={{ color: 'var(--text-main)' }}
          >
            {data?.rawContent || t('logs.rawEmpty')}
          </pre>
        </div>
      ) : groupedByMonth.length === 0 ? (
        <div
          className="rounded-xl p-12 border text-center text-xs space-y-2"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)', color: 'var(--text-faint)' }}
        >
          <div>{data?.totalCount === 0 ? t('logs.emptyNoEntries') : t('logs.emptyNoMatches')}</div>
          {(query || opFilter !== 'all' || monthFilter !== 'all') && (
            <button
              onClick={() => {
                setQuery('')
                setOpFilter('all')
                setMonthFilter('all')
              }}
              className="underline"
              style={{ color: 'var(--accent-blue)' }}
            >
              {t('logs.clearFilters')}
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {groupedByMonth.map((group) => (
            <div key={group.month} className="space-y-2.5">
              <div className="flex items-center gap-2 px-1">
                <span className="mono text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                  {group.month}
                </span>
                <span
                  className="text-[11px] px-1.5 py-0.5 rounded mono"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-faint)' }}
                >
                  {t('logs.monthCount', { count: group.items.length })}
                </span>
              </div>

              <div className="space-y-3">
                {group.items.map(({ entry, stableKey }) => {
                  const badge = getOpBadgeStyle(entry.opType)
                  const isExpanded = Boolean(expandedEntries[stableKey])
                  const visibleBullets = isExpanded ? entry.bullets : entry.bullets.slice(0, 6)
                  const hiddenCount = entry.bullets.length - visibleBullets.length

                  return (
                    <div
                      key={stableKey}
                      className="rounded-xl p-4 border space-y-2.5"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="mono text-xs shrink-0" style={{ color: 'var(--text-faint)' }}>
                            {entry.date}
                          </span>
                          <span
                            className="mono text-[11px] px-2 py-0.5 rounded font-medium shrink-0"
                            style={{ backgroundColor: badge.bg, color: badge.color }}
                          >
                            {entry.opType}
                          </span>
                          <h3 className="font-semibold text-[13.5px]">{entry.title}</h3>
                          {entry.affectedCount !== undefined && (
                            <span
                              className="mono text-[11px] px-1.5 py-0.5 rounded border shrink-0"
                              style={{
                                backgroundColor: 'var(--bg-subtle)',
                                borderColor: 'var(--border-main)',
                                color: 'var(--text-muted)'
                              }}
                            >
                              {t('logs.affectedPagesBadge', { count: entry.affectedCount })}
                            </span>
                          )}
                        </div>

                        <button
                          onClick={() => void handleCopyText(entry.rawBlock, t('logs.copySingleLabel'))}
                          className="px-2 py-1 rounded-md border text-[11px] flex items-center gap-1 shrink-0 hover:opacity-80"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-main)',
                            color: 'var(--text-muted)'
                          }}
                          title={t('logs.copySingleTitle')}
                        >
                          <Copy className="w-3 h-3" /> {t('common.copy')}
                        </button>
                      </div>

                      {visibleBullets.length > 0 && (
                        <ul
                          className="pl-4 list-disc text-xs leading-6 space-y-1"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {visibleBullets.map((b, bi) => (
                            <li key={bi}>{renderBulletText(b)}</li>
                          ))}
                        </ul>
                      )}

                      {entry.bullets.length > 6 && (
                        <button
                          onClick={() =>
                            setExpandedEntries((prev) => ({
                              ...prev,
                              [stableKey]: !isExpanded
                            }))
                          }
                          className="text-xs font-medium flex items-center gap-1 hover:underline"
                          style={{ color: 'var(--accent-blue)' }}
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-3.5 h-3.5" /> {t('logs.collapseDetails')}
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" /> {t('logs.expandDetails', { count: hiddenCount })}
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
