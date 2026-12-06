import React, { useState } from 'react'
import { wrapReportPrompt } from '@shared/opencode-proposal'
import type { HealthReport } from '@shared/types'
import { Archive, CheckCircle2, Eye, RefreshCw, Sparkles } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface HealthCenterPageProps {
  health: HealthReport | null
  running: boolean
  onRunHealth: () => Promise<void>
  onOpenPageDrawer: (relPath: string) => void
  onArchivePage: (relPath: string) => Promise<void>
  onDispatchOpenCodePrompt: (title: string, prompt: string) => void
  onRunOpenCodeTemplate: (templateId: string) => void
}

type HealthTabId = 'broken' | 'issues' | 'expiring' | 'orphans' | 'insights' | 'exempt'

export const HealthCenterPage: React.FC<HealthCenterPageProps> = ({
  health,
  running,
  onRunHealth,
  onOpenPageDrawer,
  onArchivePage,
  onDispatchOpenCodePrompt,
  onRunOpenCodeTemplate
}) => {
  const { t, language, formatTime } = useI18n()
  const [tab, setTab] = useState<HealthTabId>('broken')

  if (!health) {
    return (
      <div className="py-20 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        {t('health.loading')}
      </div>
    )
  }

  const expiringIssues = health.issues.filter((i) => i.kind === 'expiring')
  const structuralIssues = health.issues.filter((i) => i.kind !== 'expiring')
  const totalProblems =
    health.brokenLinks.maintainedBroken.length + health.issues.length + health.orphans.length
  const insightCount = health.synonymCandidates.length + health.blindSpots.length

  const tabs: { id: HealthTabId; label: string; count: number }[] = [
    { id: 'broken', label: t('health.tab.broken'), count: health.brokenLinks.maintainedBroken.length },
    { id: 'issues', label: t('health.tab.issues'), count: structuralIssues.length },
    { id: 'expiring', label: t('health.tab.expiring'), count: expiringIssues.length },
    { id: 'orphans', label: t('health.tab.orphans'), count: health.orphans.length },
    { id: 'insights', label: t('health.tab.insights'), count: insightCount },
    { id: 'exempt', label: t('health.tab.exempt'), count: health.brokenLinks.exemptBroken.length }
  ]

  const dispatchFixAll = () => {
    const summary = [
      ...health.brokenLinks.maintainedBroken.map((b) => `- ${t('prompts.brokenLink', { path: b.file, target: b.target })}`),
      ...health.issues.map((i) => `- ${t('prompts.structuralIssue', { path: i.relPath, message: i.message })}`),
      ...health.orphans.map((o) => `- ${t('prompts.orphan', { path: o.relPath })}`)
    ].slice(0, 25)
    onDispatchOpenCodePrompt(
      t('health.fixAllTitle'),
      wrapReportPrompt(
        t('prompts.healthSummary', { issues: summary.join('\n') }),
        { language }
      )
    )
  }

  return (
    <div className="max-w-[1200px] mx-auto space-y-5">
      {/* Banner */}
      <div
        className="rounded-xl p-4 border flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="flex items-center gap-3">
          <span
            className="w-3 h-3 rounded-full shrink-0"
            style={{ backgroundColor: totalProblems === 0 ? 'var(--accent-green)' : 'var(--accent-amber)' }}
          />
          <div>
            <div className="font-semibold text-[14px]">
              {totalProblems === 0
                ? t('health.allHealthy')
                : t('health.problemsFound', { count: totalProblems })}
            </div>
            <div className="text-xs mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('health.metaLine', {
                checked: health.brokenLinks.checked,
                total: health.wikiTotal,
                active: health.activeCount,
                archived: health.archivedCount,
                time: formatTime(health.timestamp)
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {totalProblems > 0 && (
            <button
              onClick={dispatchFixAll}
              className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1"
              style={{ borderColor: 'var(--border-main)', color: 'var(--accent-blue)' }}
            >
              <Sparkles className="w-3.5 h-3.5" /> {t('health.generateFixPlan')}
            </button>
          )}
          <button
            onClick={() => onRunOpenCodeTemplate('semantic-audit')}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1"
            style={{ borderColor: 'var(--border-main)', color: 'var(--text-main)' }}
          >
            <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} /> {t('health.semanticAuditBtn')}
          </button>
          <button
            disabled={running}
            onClick={() => void onRunHealth()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
            {running ? t('health.runningBtn') : t('health.runBtn')}
          </button>
        </div>
      </div>

      {/* Tabs Card */}
      <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
        <div className="flex flex-wrap border-b px-3 pt-2 gap-1" style={{ borderColor: 'var(--border-main)' }}>
          {tabs.map((t) => {
            const active = tab === t.id
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className="px-3 py-2 text-xs border-b-2 flex items-center gap-1.5 transition"
                style={{
                  borderColor: active ? 'var(--accent-blue)' : 'transparent',
                  color: active ? 'var(--accent-blue)' : 'var(--text-muted)',
                  fontWeight: active ? 600 : 400
                }}
              >
                {t.label}
                <span className="mono tabular text-[11px] px-1.5 rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                  {t.count}
                </span>
              </button>
            )
          })}
        </div>

        <div className="p-4 space-y-2.5 text-xs">
          {tab === 'broken' &&
            (health.brokenLinks.maintainedBroken.length === 0 ? (
              <EmptyPass label={t('health.empty.broken')} />
            ) : (
              health.brokenLinks.maintainedBroken.map((b, i) => (
                <div key={i} className="p-3 rounded-lg border flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
                  <div className="mono">
                    {b.file} → <span style={{ color: 'var(--accent-red)' }}>[[{b.target}]]</span>
                  </div>
                  <div className="flex gap-1.5">
                    <button onClick={() => onOpenPageDrawer(b.file)} className="px-2.5 py-1 rounded border flex items-center gap-1" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}>
                      <Eye className="w-3 h-3" /> {t('common.preview')}
                    </button>
                  </div>
                </div>
              ))
            ))}

          {tab === 'issues' &&
            (structuralIssues.length === 0 ? (
              <EmptyPass label={t('health.empty.issues')} />
            ) : (
              structuralIssues.map((iss, i) => (
                <div key={i} className="p-3 rounded-lg border flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
                  <div>
                    <div className="mono font-medium">{iss.relPath}</div>
                    <div className="mt-0.5" style={{ color: 'var(--accent-amber)' }}>{iss.message}</div>
                  </div>
                  {iss.relPath !== 'index.md' && (
                    <button onClick={() => onOpenPageDrawer(iss.relPath)} className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}>
                      {t('common.preview')}
                    </button>
                  )}
                </div>
              ))
            ))}

          {tab === 'expiring' &&
            (expiringIssues.length === 0 ? (
              <EmptyPass label={t('health.empty.expiring')} />
            ) : (
              expiringIssues.map((iss, i) => (
                <div key={i} className="p-3 rounded-lg border flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
                  <div>
                    <div className="mono font-medium">{iss.relPath}</div>
                    <div className="mt-0.5" style={{ color: 'var(--accent-amber)' }}>{iss.message}</div>
                  </div>
                  <div className="flex gap-1.5">
                    <button onClick={() => onOpenPageDrawer(iss.relPath)} className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}>
                      {t('common.preview')}
                    </button>
                    <button onClick={() => void onArchivePage(iss.relPath)} className="px-2.5 py-1 rounded text-white flex items-center gap-1" style={{ backgroundColor: 'var(--accent-blue)' }}>
                      <Archive className="w-3 h-3" /> {t('health.archiveBtn')}
                    </button>
                  </div>
                </div>
              ))
            ))}

          {tab === 'orphans' &&
            (health.orphans.length === 0 ? (
              <EmptyPass label={t('health.empty.orphans')} />
            ) : (
              health.orphans.map((o) => (
                <div key={o.relPath} className="p-3 rounded-lg border flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
                  <span className="mono">{o.relPath}</span>
                  <button onClick={() => onOpenPageDrawer(o.relPath)} className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}>
                    {t('health.previewAndLink')}
                  </button>
                </div>
              ))
            ))}

          {tab === 'insights' && (
            <div className="space-y-4">
              <div>
                <div className="font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
                  {t('health.synonymTitle', { count: health.synonymCandidates.length })}
                </div>
                {health.synonymCandidates.length === 0 ? (
                  <div style={{ color: 'var(--text-faint)' }}>{t('health.synonymEmpty')}</div>
                ) : (
                  <div className="space-y-2">
                    {health.synonymCandidates.map((c, idx) => (
                      <div key={idx} className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
                        <div>
                          <div className="font-medium mono">
                            [[{c.pageA.name}]] ⇄ [[{c.pageB.name}]]
                            <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--accent-blue-soft)', color: 'var(--accent-blue)' }}>
                              {t('health.similarity', { pct: Math.round(c.score * 100) })}
                            </span>
                          </div>
                          <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>{c.reasons.join(' · ')}</div>
                        </div>
                        <button
                          onClick={() =>
                            onDispatchOpenCodePrompt(
                              t('health.mergeEvalTitle', { nameA: c.pageA.name, nameB: c.pageB.name }),
                              wrapReportPrompt(
                                t('prompts.mergeCandidates', { first: c.pageA.relPath, second: c.pageB.relPath }),
                                { language }
                              )
                            )
                          }
                          className="px-2.5 py-1 rounded border flex items-center gap-1"
                          style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--accent-blue)' }}
                        >
                          <Sparkles className="w-3 h-3" /> {t('health.askOpenCodeEval')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t" style={{ borderColor: 'var(--border-main)' }}>
                <div className="font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
                  {t('health.blindSpotsTitle', { count: health.blindSpots.length })}
                </div>
                {health.blindSpots.length === 0 ? (
                  <div style={{ color: 'var(--text-faint)' }}>{t('health.blindSpotsEmpty')}</div>
                ) : (
                  <div className="space-y-2">
                    {health.blindSpots.map((b, idx) => (
                      <div key={idx} className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
                        <div>
                          <div className="mono font-medium">{b.area}</div>
                          <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {b.detail} · {t('health.suggestionPrefix')}{b.suggestedAction}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'exempt' && (
            <div className="space-y-2">
              <div style={{ color: 'var(--text-muted)' }}>
                {t('health.exemptDesc')}
              </div>
              {health.brokenLinks.exemptBroken.map((e, i) => (
                <div key={i} className="py-2 border-t mono flex items-center justify-between" style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}>
                  <span>log.md → [[{e.target}]]</span>
                  <span style={{ color: 'var(--text-faint)' }}>{t('health.exemptBadge')}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const EmptyPass: React.FC<{ label: string }> = ({ label }) => (
  <div className="py-8 text-center">
    <CheckCircle2 className="w-7 h-7 mx-auto mb-2" style={{ color: 'var(--accent-green)' }} />
    <div className="font-medium text-sm">{label}</div>
  </div>
)
