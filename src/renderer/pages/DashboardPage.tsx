import React, { useState } from 'react'
import type {
  HealthReport,
  IndexSyncPreview,
  OverviewStats,
  SearchHit,
  SyncQueueItem
} from '@shared/types'
import { AlertTriangle, GitCommit, Search, Sparkles, UploadCloud } from 'lucide-react'
import { getCategoryLabel } from '@shared/i18n'
import { useI18n } from '../i18n/I18nContext'
import type { NavTab } from '../components/Layout'

interface DashboardPageProps {
  overview: OverviewStats | null
  health: HealthReport | null
  indexPreview: IndexSyncPreview | null
  syncQueue: SyncQueueItem[]
  onNavigate: (tab: NavTab) => void
  onOpenPageDrawer: (relPath: string) => void
  onRunHealth: () => void
  onFlushSyncQueue: () => void
  onRunOpenCodeTemplate: (templateId: string) => void
  onRefreshAll: () => Promise<void>
  onToast: (msg: string) => void
}

const CAT_COLORS: Record<string, string> = {
  sources: '#2563EB',
  concepts: '#0EA5E9',
  entities: '#10B981',
  maps: '#8B5CF6',
  archived: '#71717A',
  comparisons: '#F59E0B',
  queries: '#EC4899',
  synthesis: '#14B8A6',
  other: '#64748B'
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  overview,
  health,
  indexPreview,
  syncQueue,
  onNavigate,
  onOpenPageDrawer,
  onRunHealth,
  onFlushSyncQueue,
  onRunOpenCodeTemplate,
  onRefreshAll,
  onToast
}) => {
  const { language, t } = useI18n()
  const [expandedCat, setExpandedCat] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null)
  const [commitMsg, setCommitMsg] = useState('')
  const [showCommitBox, setShowCommitBox] = useState(false)
  const [committing, setCommitting] = useState(false)
  const searchSeqRef = React.useRef(0)

  if (!overview) {
    return (
      <div className="py-20 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
        {t('dashboard.loading')}
      </div>
    )
  }

  const maxCount = Math.max(1, ...overview.categories.map((c) => c.count))
  const brokenCount = health?.brokenLinks.maintainedBroken.length ?? 0
  const exemptCount = health?.brokenLinks.exemptBroken.length ?? 0
  const issueCount = (health?.issues.length ?? 0) + (health?.orphans.length ?? 0)
  const pendingRaw = overview.rawStats.uningested + overview.rawStats.modified

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    const q = searchQuery.trim()
    const seq = ++searchSeqRef.current
    if (!q) {
      setSearchHits(null)
      return
    }
    try {
      const hits = await window.api.searchBM25(q)
      if (seq !== searchSeqRef.current) return
      setSearchHits(hits)
    } catch (err: unknown) {
      if (seq !== searchSeqRef.current) return
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleGitCommit = async () => {
    setCommitting(true)
    try {
      const res = await window.api.manualGitCommit(commitMsg)
      onToast(res.committed ? t('dashboard.git.committed') : res.output)
      setShowCommitBox(false)
      setCommitMsg('')
      await onRefreshAll()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setCommitting(false)
    }
  }

  return (
    <div className="max-w-[1220px] mx-auto space-y-5">
      {/* Uncommitted snapshot warning */}
      {overview.uncommittedSnapshots.length > 0 && (
        <div
          className="p-3.5 rounded-xl border flex items-center justify-between gap-3 text-xs"
          style={{ backgroundColor: 'var(--accent-amber-soft)', borderColor: 'var(--border-main)', color: 'var(--accent-amber)' }}
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {t('dashboard.uncommittedSnapshots', { count: overview.uncommittedSnapshots.length })}
          </span>
        </div>
      )}

      {/* Raw pending sync banner */}
      {(syncQueue.length > 0 || pendingRaw > 0) && (
        <div
          className="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{ backgroundColor: 'var(--accent-blue-soft)', borderColor: 'var(--border-main)' }}
        >
          <div className="flex items-center gap-2" style={{ color: 'var(--accent-blue)' }}>
            <UploadCloud className="w-4 h-4" />
            <span>
              {syncQueue.length > 0
                ? t('dashboard.queuePending', { count: syncQueue.length })
                : t('dashboard.rawPending', {
                    uningested: overview.rawStats.uningested,
                    modified: overview.rawStats.modified
                  })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {syncQueue.length > 0 && (
              <button
                onClick={onFlushSyncQueue}
                className="px-3 py-1 rounded-lg text-white font-medium"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                {t('dashboard.flushNow')}
              </button>
            )}
            <button
              onClick={() => onNavigate('raw')}
              className="px-3 py-1 rounded-lg border font-medium"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
            >
              {t('dashboard.goRaw')}
            </button>
          </div>
        </div>
      )}

      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div className="text-xs flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
            <span>{t('dashboard.kpi.totalPages')}</span>
            <span className="mono text-[11px]" style={{ color: 'var(--text-faint)' }}>wiki/</span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular">{overview.totalPages}</span>
            <span className="text-xs tabular" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.kpi.activeArchived', {
                active: overview.activePages,
                archived: overview.archivedPages
              })}
            </span>
          </div>
        </div>

        <div className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div className="text-xs flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
            <span>{t('dashboard.kpi.brokenLinks')}</span>
            <span className="mono text-[11px]" style={{ color: 'var(--text-faint)' }}>{t('dashboard.kpi.v5Engine')}</span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className="text-2xl font-semibold tabular"
              style={{ color: brokenCount === 0 ? 'var(--accent-green)' : 'var(--accent-red)' }}
            >
              {brokenCount}
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.kpi.exemptCount', { count: exemptCount })}
            </span>
          </div>
        </div>

        <div className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div className="text-xs flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
            <span>{t('dashboard.kpi.healthTitle')}</span>
            <span className="mono text-[11px]" style={{ color: 'var(--text-faint)' }}>{t('dashboard.kpi.localCheck')}</span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className="text-2xl font-semibold tabular"
              style={{ color: issueCount === 0 ? 'var(--accent-green)' : 'var(--accent-amber)' }}
            >
              {health?.issues.length ?? 0} / {health?.orphans.length ?? 0}
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.kpi.errorsOrphans')}
            </span>
          </div>
        </div>

        <div className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div className="text-xs flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
            <span>{t('dashboard.kpi.indexStatus')}</span>
            <span className="mono text-[11px]" style={{ color: 'var(--text-faint)' }}>index.md</span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className="text-base font-semibold"
              style={{ color: indexPreview?.inSync ? 'var(--accent-green)' : 'var(--accent-amber)' }}
            >
              {indexPreview?.inSync
                ? t('dashboard.kpi.inSync')
                : t('dashboard.kpi.pendingSync', {
                    add: indexPreview?.additions ?? 0,
                    del: indexPreview?.deletions ?? 0
                  })}
            </span>
          </div>
        </div>
      </div>

      {/* Local BM25 Quick Search */}
      <div className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
        <form onSubmit={(e) => void handleSearch(e)} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-faint)' }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                if (!e.target.value.trim()) setSearchHits(null)
              }}
              placeholder={t('dashboard.search.placeholder')}
              className="w-full pl-9 pr-3 py-2 rounded-lg border text-xs"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            {t('dashboard.search.submit')}
          </button>
        </form>

        {searchHits !== null && (
          <div className="mt-3 pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-main)' }}>
            <div className="text-xs flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
              <span>{t('dashboard.search.hits', { count: searchHits.length })}</span>
              <button onClick={() => setSearchHits(null)} className="hover:underline">{t('dashboard.search.collapse')}</button>
            </div>
            {searchHits.length === 0 ? (
              <div className="text-xs py-2" style={{ color: 'var(--text-faint)' }}>{t('dashboard.search.empty')}</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {searchHits.slice(0, 8).map((hit) => (
                  <button
                    key={hit.relPath}
                    onClick={() => onOpenPageDrawer(hit.relPath)}
                    className="text-left p-2.5 rounded-lg border hover:opacity-85 transition"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium truncate">[[{hit.name}]]</span>
                      <span className="mono text-[11px]" style={{ color: 'var(--text-faint)' }}>{hit.category}</span>
                    </div>
                    <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {hit.snippet}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Middle 2:1 Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-xl p-5 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-semibold text-[14px]">{t('dashboard.dist.title')}</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('dashboard.dist.subtitle')}
              </p>
            </div>
            <span className="text-xs mono" style={{ color: 'var(--text-faint)' }}>
              {t('dashboard.dist.total', { count: overview.totalPages })}
            </span>
          </div>

          <div className="space-y-3">
            {overview.categories.map((cat) => {
              const pct = cat.count === 0 ? 0 : Math.max(4, Math.round((cat.count / maxCount) * 100))
              const isOpen = expandedCat === cat.key
              const color = CAT_COLORS[cat.key] ?? '#2563EB'
              return (
                <div key={cat.key}>
                  <button
                    onClick={() => setExpandedCat(isOpen ? null : cat.key)}
                    className="w-full text-left group"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium group-hover:underline">
                        {getCategoryLabel(language, cat.key, cat.label)}
                        {cat.subLabel && (
                          <span className="font-normal ml-1.5 hidden sm:inline" style={{ color: 'var(--text-faint)' }}>
                            {cat.subLabel}
                          </span>
                        )}
                      </span>
                      <span className="mono tabular font-semibold">{cat.count}</span>
                    </div>
                    <div className="w-full h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                      <div className="h-full rounded-full transition-all duration-300" style={{ width: `${pct}%`, backgroundColor: color }} />
                    </div>
                  </button>

                  {isOpen && cat.samples.length > 0 && (
                    <div className="mt-2 pl-3 border-l-2 flex flex-wrap gap-1.5" style={{ borderColor: color }}>
                      {cat.samples.map((s) => (
                        <button
                          key={s.relPath}
                          onClick={() => onOpenPageDrawer(s.relPath)}
                          className="text-xs px-2 py-0.5 rounded-md border mono hover:opacity-80"
                          style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                        >
                          [[{s.name}]]
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Quick Actions + Optional Manual Git */}
        <div className="rounded-xl p-5 border flex flex-col justify-between gap-4" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div>
            <h2 className="font-semibold text-[14px]">{t('dashboard.actions.title')}</h2>
            <p className="text-xs mt-0.5 mb-4" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.actions.subtitle')}
            </p>

            <div className="space-y-2.5">
              <button
                onClick={onRunHealth}
                className="w-full text-left p-3 rounded-lg border hover:opacity-90 transition"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="font-medium text-[13px]">{t('dashboard.actions.runHealth')}</div>
                <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {t('dashboard.actions.runHealthDesc')}
                </div>
              </button>

              <button
                onClick={() => onRunOpenCodeTemplate('semantic-audit')}
                className="w-full text-left p-3 rounded-lg border hover:opacity-90 transition"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[13px] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
                    {t('dashboard.actions.semanticAudit')}
                  </span>
                  <span className="text-[11px] px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: 'var(--accent-blue-soft)', color: 'var(--accent-blue)' }}>
                    OpenCode
                  </span>
                </div>
                <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {t('dashboard.actions.semanticAuditDesc')}
                </div>
              </button>

              <button
                onClick={() => onNavigate('raw')}
                className="w-full text-left p-3 rounded-lg border hover:opacity-90 transition"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="font-medium text-[13px]">{t('dashboard.actions.dropRaw')}</div>
                <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {t('dashboard.actions.dropRawDesc')}
                </div>
              </button>
            </div>
          </div>

          {/* Optional Manual Git Commit */}
          {overview.gitInfo.isGitRepo && (
            <div className="pt-3 border-t text-xs space-y-2" style={{ borderColor: 'var(--border-main)' }}>
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--text-muted)' }}>
                  {t('dashboard.git.changedFiles')}<strong className="mono">{overview.gitInfo.changedFiles}</strong>
                </span>
                <button
                  onClick={() => setShowCommitBox(!showCommitBox)}
                  className="px-2.5 py-1 rounded-md border font-medium flex items-center gap-1"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <GitCommit className="w-3.5 h-3.5" /> {t('dashboard.git.manualCommit')}
                </button>
              </div>
              {showCommitBox && (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={commitMsg}
                    onChange={(e) => setCommitMsg(e.target.value)}
                    placeholder={t('dashboard.git.commitPlaceholder')}
                    className="flex-1 px-2.5 py-1 rounded border text-xs"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                  />
                  <button
                    disabled={committing}
                    onClick={() => void handleGitCommit()}
                    className="px-2.5 py-1 rounded text-white text-xs font-medium"
                    style={{ backgroundColor: 'var(--accent-blue)' }}
                  >
                    {committing ? '...' : t('dashboard.git.commit')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Recent log.md Timeline */}
      <div className="rounded-xl p-5 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-semibold text-[14px]">{t('dashboard.logs.title')}</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.logs.subtitle')}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs mono" style={{ color: 'var(--text-faint)' }}>
              {t('dashboard.logs.recentCount', { count: overview.recentLogs.length })}
            </span>
            <button
              onClick={() => onNavigate('logs')}
              className="text-xs font-medium hover:underline"
              style={{ color: 'var(--accent-blue)' }}
            >
              {t('dashboard.logs.viewAll')}
            </button>
          </div>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-main)' }}>
          {overview.recentLogs.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-faint)' }}>{t('dashboard.logs.empty')}</div>
          ) : (
            overview.recentLogs.map((log, idx) => {
              const color =
                log.opType === 'ingest'
                  ? 'var(--accent-green)'
                  : log.opType === 'lint'
                    ? 'var(--accent-amber)'
                    : 'var(--accent-blue)'
              const bg =
                log.opType === 'ingest'
                  ? 'var(--accent-green-soft)'
                  : log.opType === 'lint'
                    ? 'var(--accent-amber-soft)'
                    : 'var(--accent-blue-soft)'
              return (
                <div key={idx} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mono text-xs" style={{ color: 'var(--text-faint)' }}>{log.date}</span>
                    <span className="mono text-[11px] px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: bg, color }}>
                      {log.opType}
                    </span>
                    <span className="font-medium text-[13px]">{log.title}</span>
                  </div>
                  {log.bullets.length > 0 && (
                    <ul className="mt-1.5 pl-4 list-disc text-xs space-y-0.5" style={{ color: 'var(--text-muted)' }}>
                      {log.bullets.slice(0, 4).map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
