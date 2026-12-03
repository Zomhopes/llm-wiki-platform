import React, { useEffect, useMemo, useRef, useState } from 'react'
import { parseProposalReport } from '@shared/opencode-proposal'
import type {
  OpenCodeExecuteSelection,
  OpenCodeFileChange,
  OpenCodeProposalReport,
  OpenCodeRun,
  OpenCodeRunStep,
  OpenCodeStepKind,
  WikiPageSummary
} from '@shared/types'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  FileDiff,
  FilePenLine,
  FileText,
  Globe,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Undo2,
  Wrench
} from 'lucide-react'
import { DiffViewer } from './DiffViewer'
import { MarkdownReportView } from './MarkdownReportView'
import { useI18n } from '../i18n/I18nContext'
import type { TranslationKey, TranslateParams } from '@shared/i18n'

interface OpenCodeReportCardProps {
  run: OpenCodeRun | null
  allRuns?: OpenCodeRun[]
  pages: WikiPageSummary[]
  compact?: boolean
  isAnotherRunning?: boolean
  hasConfiguredModel?: boolean
  onCancel: (runId: string) => void
  onRerun?: (run: OpenCodeRun) => void
  onSelectRun?: (runId: string) => void
  onExecuteProposal?: (
    sourceRun: OpenCodeRun,
    parsed: OpenCodeProposalReport,
    selection: OpenCodeExecuteSelection
  ) => void
  onRollbackSnapshot?: (snapshotId: string) => Promise<void>
  onOpenPageDrawer: (relPath: string) => void
  onOpenInEditor?: (relPath: string) => void
  onOpenSettings?: () => void
  onToast?: (msg: string) => void
}

function formatDuration(
  startedAt: string,
  endedAt: string | null,
  nowMs: number,
  isRunning: boolean,
  t: (key: TranslationKey, params?: TranslateParams) => string
): string {
  const start = new Date(startedAt).getTime()
  if (!Number.isFinite(start)) return ''
  if (!endedAt && !isRunning) return ''
  const end = endedAt ? new Date(endedAt).getTime() : nowMs
  if (!Number.isFinite(end)) return ''
  const sec = Math.max(0, (end - start) / 1000)
  if (sec < 60) return t('reportCard.durationSec', { sec: sec.toFixed(1) })
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return t('reportCard.durationMinSec', { min, rem })
}

function formatTokens(total: number): string {
  if (total <= 0) return ''
  if (total >= 1000) return `${(total / 1000).toFixed(1)}k tokens`
  return `${total} tokens`
}

function renderStepIcon(kind: OpenCodeStepKind, status: OpenCodeRunStep['status']) {
  if (status === 'running') {
    return <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: 'var(--accent-blue)' }} />
  }
  if (status === 'error') {
    return <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-red)' }} />
  }
  switch (kind) {
    case 'read':
      return <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
    case 'write':
      return <FilePenLine className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-green)' }} />
    case 'search':
      return <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-blue)' }} />
    case 'web':
      return <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-blue)' }} />
    case 'think':
      return <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-amber)' }} />
    default:
      return <Wrench className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
  }
}

function buildCopyText(
  parsed: OpenCodeProposalReport,
  t: (key: TranslationKey, params?: TranslateParams) => string
): string {
  if (parsed.source === 'fallback') return parsed.cleanMarkdown
  const lines: string[] = []
  if (parsed.summary) lines.push(`> ${parsed.summary}`, '')
  if (parsed.items.length > 0) {
    lines.push(t('reportCard.copyProposalHeading'))
    for (const item of parsed.items) {
      const pagesLabel = item.pages.length > 0 ? ` (${item.pages.join(', ')})` : ''
      lines.push(
        `- **${item.title}**${pagesLabel}`,
        `  - ${t('reportCard.copyReason')}${item.reason}`,
        `  - ${t('reportCard.copyAction')}${item.action}`
      )
    }
    lines.push('')
  }
  if (parsed.advisories.length > 0) {
    lines.push(t('reportCard.copyAdvisoriesHeading'))
    for (const adv of parsed.advisories) {
      lines.push(`- **${adv.title}**: ${adv.detail}`)
    }
    lines.push('')
  }
  if (parsed.cleanMarkdown) {
    lines.push(parsed.cleanMarkdown)
  }
  return lines.join('\n').trim()
}

export const OpenCodeReportCard: React.FC<OpenCodeReportCardProps> = ({
  run,
  allRuns = [],
  pages,
  compact = false,
  isAnotherRunning = false,
  hasConfiguredModel = true,
  onCancel,
  onRerun,
  onSelectRun,
  onExecuteProposal,
  onRollbackSnapshot,
  onOpenPageDrawer,
  onOpenInEditor,
  onOpenSettings,
  onToast
}) => {
  const { t, formatDateTime } = useI18n()
  // All Hooks MUST stay unconditionally before any early return
  const [stepsExpanded, setStepsExpanded] = useState(false)
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({})
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([])
  const [extraNotes, setExtraNotes] = useState('')
  const [dismissedProposal, setDismissedProposal] = useState(false)
  const [rawExpanded, setRawExpanded] = useState(false)
  const [rollingBack, setRollingBack] = useState(false)
  const [submittingExecute, setSubmittingExecute] = useState(false)
  const bodyScrollRef = useRef<HTMLDivElement | null>(null)
  const prevRunStateRef = useRef<{ id?: string; status?: OpenCodeRun['status'] }>({})

  const isRunning = run?.status === 'running'
  const rawReportText = (run?.reportMarkdown ?? run?.output ?? '').trim()

  const parsedProposal = useMemo(
    () => parseProposalReport(rawReportText),
    [rawReportText]
  )

  const pagePathSet = useMemo(() => new Set(pages.map((p) => p.relPath)), [pages])

  const pageLookup = useMemo(() => {
    const byRel = new Map<string, string>()
    const byWikiRel = new Map<string, string>()
    const byName = new Map<string, string>()
    for (const p of pages) {
      const relNoExt = p.relPath.replace(/\.md$/i, '').normalize('NFC').toLowerCase()
      byRel.set(relNoExt, p.relPath)
      const wikiRel = relNoExt.startsWith('wiki/') ? relNoExt.slice('wiki/'.length) : relNoExt
      if (!byWikiRel.has(wikiRel)) byWikiRel.set(wikiRel, p.relPath)
      const nameKey = p.name.normalize('NFC').toLowerCase()
      if (!byName.has(nameKey)) byName.set(nameKey, p.relPath)
    }
    return { byRel, byWikiRel, byName }
  }, [pages])

  const linkedExecRuns = useMemo(() => {
    if (!run) return []
    return allRuns.filter((r) => r.sourceRunId === run.id)
  }, [allRuns, run])

  const sourceReportRun = useMemo(() => {
    if (!run?.sourceRunId) return null
    return allRuns.find((r) => r.id === run.sourceRunId) ?? null
  }, [allRuns, run])

  const proposalItemKey = useMemo(
    () => parsedProposal.items.map((it) => it.id).join('|'),
    [parsedProposal.items]
  )

  useEffect(() => {
    setStepsExpanded(false)
    setExpandedDiffs({})
    setExtraNotes('')
    setDismissedProposal(false)
    setRawExpanded(false)
    setSubmittingExecute(false)
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0
    }
  }, [run?.id])

  useEffect(() => {
    setSelectedItemIds(parsedProposal.items.map((it) => it.id))
  }, [run?.id, proposalItemKey, parsedProposal.items])

  useEffect(() => {
    const prev = prevRunStateRef.current
    if (run && prev.id === run.id && prev.status === 'running' && run.status !== 'running') {
      setStepsExpanded(false)
    }
    prevRunStateRef.current = { id: run?.id, status: run?.status }
  }, [run?.id, run?.status])

  useEffect(() => {
    if (!isRunning) return
    const timer = setInterval(() => setNowMs(Date.now()), 500)
    return () => clearInterval(timer)
  }, [isRunning])

  if (!run) {
    return (
      <div
        className="h-full rounded-xl border flex flex-col items-center justify-center p-8 text-center"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div
          className="w-11 h-11 rounded-2xl flex items-center justify-center mb-3"
          style={{ backgroundColor: 'var(--accent-blue-soft)', color: 'var(--accent-blue)' }}
        >
          <Sparkles className="w-5 h-5" />
        </div>
        <div className="text-sm font-semibold mb-1.5" style={{ color: 'var(--text-main)' }}>
          {t('reportCard.emptyTitle')}
        </div>
        <p className="text-xs max-w-[420px] leading-5" style={{ color: 'var(--text-muted)' }}>
          {t('reportCard.emptyDesc')}
        </p>
        {!hasConfiguredModel && onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="mt-4 px-4 py-2 rounded-lg text-xs font-medium text-white hover:opacity-90"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            {t('reportCard.goConfigModels')}
          </button>
        )}
      </div>
    )
  }

  const steps = run.steps ?? []
  const fileChanges: OpenCodeFileChange[] = run.fileChanges ?? []
  const totalTokens = (run.usage?.inputTokens ?? 0) + (run.usage?.outputTokens ?? 0)
  const durationLabel = formatDuration(run.startedAt, run.endedAt, nowMs, isRunning, t)
  const tokenLabel = formatTokens(totalTokens)
  const isExecutePhase = run.phase === 'execute'
  const showProposalUi = !isExecutePhase && run.status === 'success'

  const statusConfig =
    run.status === 'running'
      ? { label: t('reportCard.status.running'), color: 'var(--accent-blue)', bg: 'var(--accent-blue-soft)', pulse: true }
      : run.status === 'success'
        ? { label: t('reportCard.status.success'), color: 'var(--accent-green)', bg: 'var(--accent-green-soft)', pulse: false }
        : run.status === 'cancelled'
          ? { label: t('reportCard.status.cancelled'), color: 'var(--accent-amber)', bg: 'var(--accent-amber-soft)', pulse: false }
          : { label: t('reportCard.status.error'), color: 'var(--accent-red)', bg: 'var(--accent-red-soft)', pulse: false }

  const resolveClickablePage = (rawPage: string): string | null => {
    const unwrapped = rawPage.trim().replace(/^\[\[|\]\]$/g, '').split('|')[0].trim()
    if (!unwrapped) return null
    if (pagePathSet.has(unwrapped)) return unwrapped
    const tryOne = (cand: string): string | null => {
      const clean = cand
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\.md$/i, '')
        .normalize('NFC')
        .toLowerCase()
      if (!clean) return null
      if (!clean.includes('/')) {
        const hit = pageLookup.byName.get(clean)
        if (hit) return hit
      }
      return pageLookup.byRel.get(clean) ?? pageLookup.byWikiRel.get(clean) ?? null
    }
    const exact = tryOne(unwrapped)
    if (exact) return exact
    if (unwrapped.includes('#')) {
      const head = unwrapped.split('#')[0].trim()
      if (head) return tryOne(head)
    }
    return null
  }

  const handleCopyReport = async () => {
    const copyStr = buildCopyText(parsedProposal, t)
    if (!copyStr) return
    try {
      await navigator.clipboard.writeText(copyStr)
      onToast?.(t('reportCard.copiedReport'))
    } catch {
      onToast?.(t('common.copyFailed'))
    }
  }

  const toggleDiff = (relPath: string) => {
    setExpandedDiffs((prev) => ({ ...prev, [relPath]: !prev[relPath] }))
  }

  const toggleItemSelection = (id: string) => {
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  const allSelected =
    parsedProposal.items.length > 0 && selectedItemIds.length === parsedProposal.items.length

  const uniqueInvolvedPages = new Set(parsedProposal.items.flatMap((it) => it.pages)).size
  const latestExecRun = linkedExecRuns[0] ?? null

  const handleTriggerRollback = async () => {
    if (!run.snapshotId || !onRollbackSnapshot || rollingBack) return
    const ok = window.confirm(t('reportCard.confirmRollback'))
    if (!ok) return
    setRollingBack(true)
    try {
      await onRollbackSnapshot(run.snapshotId)
    } finally {
      setRollingBack(false)
    }
  }

  return (
    <div
      className="h-full rounded-xl border flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
    >
      {/* Report Header */}
      <div
        className={`${compact ? 'px-4 py-3' : 'px-5 py-3.5'} border-b flex flex-wrap items-start justify-between gap-3 shrink-0`}
        style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
      >
        <div className="min-w-0 space-y-1 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
              style={{ backgroundColor: statusConfig.bg, color: statusConfig.color }}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${statusConfig.pulse ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: statusConfig.color }}
              />
              {statusConfig.label}
            </span>
            <span
              className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 border"
              style={{
                borderColor: 'var(--border-main)',
                backgroundColor: isExecutePhase ? 'var(--accent-green-soft)' : 'var(--accent-blue-soft)',
                color: isExecutePhase ? 'var(--accent-green)' : 'var(--accent-blue)'
              }}
            >
              {isExecutePhase ? t('reportCard.phase.execute') : t('reportCard.phase.report')}
            </span>
            <h3 className="font-semibold text-[14px] truncate" style={{ color: 'var(--text-main)' }}>
              {run.title}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--text-faint)' }}>
            <span>{formatDateTime(run.startedAt)}</span>
            {durationLabel && <span>{t('reportCard.durationPrefix', { duration: durationLabel })}</span>}
            {run.model && <span className="mono">{run.model}</span>}
            {fileChanges.length > 0 && (
              <span style={{ color: 'var(--accent-blue)' }}>
                {t('reportCard.changedFilesCount', { count: fileChanges.length })}
              </span>
            )}
            {tokenLabel && <span>{tokenLabel}</span>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0 text-xs">
          {isRunning ? (
            <button
              onClick={() => onCancel(run.id)}
              className="px-2.5 py-1.5 rounded-lg text-white font-medium flex items-center gap-1 hover:opacity-90"
              style={{ backgroundColor: 'var(--accent-red)' }}
            >
              <Square className="w-3 h-3" /> {t('common.stop')}
            </button>
          ) : (
            <>
              {(parsedProposal.cleanMarkdown || parsedProposal.items.length > 0) && (
                <button
                  onClick={() => void handleCopyReport()}
                  className="px-2.5 py-1.5 rounded-lg border font-medium flex items-center gap-1 hover:opacity-85"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                >
                  <Copy className="w-3 h-3" /> {t('reportCard.copyReportBtn')}
                </button>
              )}
              {onRerun && !isExecutePhase && (
                <button
                  disabled={isAnotherRunning}
                  onClick={() => onRerun(run)}
                  className="px-2.5 py-1.5 rounded-lg border font-medium flex items-center gap-1 disabled:opacity-45 hover:opacity-85"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                >
                  <RotateCcw className="w-3 h-3" /> {t('reportCard.rerunBtn')}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div ref={bodyScrollRef} className={`flex-1 overflow-y-auto ${compact ? 'p-4 space-y-3.5' : 'p-5 space-y-4'}`}>
        {/* Cross-reference banner */}
        {sourceReportRun && onSelectRun && (
          <div
            className="rounded-xl px-3.5 py-2 border flex items-center justify-between gap-2 text-xs"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
          >
            <span className="truncate" style={{ color: 'var(--text-muted)' }}>
              {t('reportCard.fromReport')}<span className="font-medium" style={{ color: 'var(--text-main)' }}>{sourceReportRun.title}</span>
            </span>
            <button
              type="button"
              onClick={() => onSelectRun(sourceReportRun.id)}
              className="shrink-0 font-medium flex items-center gap-1 hover:underline"
              style={{ color: 'var(--accent-blue)' }}
            >
              {t('reportCard.viewSourceReport')} <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        )}

        {latestExecRun && onSelectRun && !isExecutePhase && (
          <div
            className="rounded-xl px-3.5 py-2 border flex items-center justify-between gap-2 text-xs"
            style={{ backgroundColor: 'var(--accent-green-soft)', borderColor: 'var(--accent-green)' }}
          >
            <span className="truncate font-medium" style={{ color: 'var(--accent-green)' }}>
              {t('reportCard.linkedExecPrefix', {
                count: linkedExecRuns.length,
                status:
                  latestExecRun.status === 'success'
                    ? t('reportCard.execStatus.success')
                    : latestExecRun.status === 'running'
                      ? t('reportCard.execStatus.running')
                      : t('reportCard.execStatus.ended')
              })}
            </span>
            <button
              type="button"
              onClick={() => onSelectRun(latestExecRun.id)}
              className="shrink-0 font-semibold flex items-center gap-1 hover:underline"
              style={{ color: 'var(--accent-green)' }}
            >
              {t('reportCard.viewExecResult')} <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* Collapsible Process Capsule */}
        {(isRunning || steps.length > 0) && (
          <div
            className="rounded-xl border overflow-hidden"
            style={{
              borderColor: isRunning ? 'var(--accent-blue)' : 'var(--border-main)',
              backgroundColor: isRunning ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)'
            }}
          >
            <button
              type="button"
              onClick={() => setStepsExpanded((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-left hover:opacity-90"
            >
              <span className="flex items-center gap-2 min-w-0">
                {isRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: 'var(--accent-blue)' }} />
                ) : run.status === 'success' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-green)' }} />
                ) : run.status === 'cancelled' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-amber)' }} />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-red)' }} />
                )}
                <span className="font-medium truncate" style={{ color: 'var(--text-main)' }}>
                  {isRunning
                    ? `${run.activeStepText || t('reportCard.stepActiveFallback')}${steps.length > 0 ? t('reportCard.stepCountSuffix', { count: steps.length }) : ''}`
                    : run.status === 'success'
                      ? t('reportCard.stepsDone', {
                          count: steps.length,
                          duration: durationLabel ? ` · ${t('reportCard.durationPrefix', { duration: durationLabel })}` : ''
                        })
                      : run.status === 'cancelled'
                        ? t('reportCard.stepsCancelled', {
                            count: steps.length,
                            duration: durationLabel ? ` · ${t('reportCard.durationPrefix', { duration: durationLabel })}` : ''
                          })
                        : t('reportCard.stepsError', {
                            count: steps.length,
                            duration: durationLabel ? ` · ${t('reportCard.durationPrefix', { duration: durationLabel })}` : ''
                          })}
                </span>
              </span>
              <span className="flex items-center gap-1 shrink-0 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {stepsExpanded ? t('reportCard.collapseSteps') : t('reportCard.expandSteps')}
                {stepsExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </span>
            </button>

            {stepsExpanded && (
              <div
                className="px-3.5 pb-3 pt-2 border-t space-y-1.5"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
              >
                {steps.length === 0 ? (
                  <div className="text-[11px] py-1" style={{ color: 'var(--text-faint)' }}>
                    {t('reportCard.preparingSteps')}
                  </div>
                ) : (
                  steps.map((step, idx) => {
                    const isWikiTarget = step.target && pagePathSet.has(step.target)
                    return (
                      <div key={`${step.id}-${idx}`} className="flex items-start justify-between gap-2 text-xs py-1">
                        <div className="flex items-start gap-2 min-w-0">
                          <span className="mt-0.5">{renderStepIcon(step.kind, step.status)}</span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium" style={{ color: 'var(--text-main)' }}>
                                {step.label}
                              </span>
                              {step.target &&
                                (isWikiTarget ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenPageDrawer(step.target!)}
                                    className="mono text-[11px] underline decoration-dotted hover:opacity-80 truncate max-w-[340px]"
                                    style={{ color: 'var(--accent-blue)' }}
                                  >
                                    {step.target}
                                  </button>
                                ) : (
                                  <span className="mono text-[11px] truncate max-w-[340px]" style={{ color: 'var(--text-muted)' }}>
                                    {step.target}
                                  </span>
                                ))}
                            </div>
                            {step.error && (
                              <div className="text-[11px] mt-0.5" style={{ color: 'var(--accent-red)' }}>
                                {step.error}
                              </div>
                            )}
                          </div>
                        </div>
                        {step.durationMs !== undefined && (
                          <span className="mono text-[10px] shrink-0" style={{ color: 'var(--text-faint)' }}>
                            {(step.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
        )}

        {/* File Changes & Rollback Section */}
        {fileChanges.length > 0 && (
          <div
            className="rounded-xl border overflow-hidden"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              className="px-3.5 py-2 border-b flex flex-wrap items-center justify-between gap-2 text-xs font-semibold"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-main)' }}
            >
              <span className="flex items-center gap-1.5">
                <FileDiff className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
                {t('reportCard.fileChangesTitle', { count: fileChanges.length })}
              </span>

              {!isRunning && run.snapshotId && (
                run.snapshotRolledBack ? (
                  <span
                    className="px-2 py-0.5 rounded-md text-[11px] font-medium flex items-center gap-1"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                  >
                    <CheckCircle2 className="w-3 h-3" /> {t('reportCard.rolledBackBadge')}
                  </span>
                ) : onRollbackSnapshot ? (
                  <button
                    type="button"
                    disabled={rollingBack}
                    onClick={() => void handleTriggerRollback()}
                    className="px-2.5 py-1 rounded-md border text-[11px] font-medium flex items-center gap-1 hover:opacity-85 disabled:opacity-50"
                    style={{
                      borderColor: 'var(--accent-amber)',
                      backgroundColor: 'var(--accent-amber-soft)',
                      color: 'var(--accent-amber)'
                    }}
                  >
                    <Undo2 className="w-3 h-3" />
                    {rollingBack ? t('reportCard.rollingBack') : t('reportCard.rollbackBtn')}
                  </button>
                ) : null
              )}
            </div>
            {!isRunning && run.snapshotWarning && (
              <div
                className="px-3.5 py-2 border-b text-[11px] flex items-center gap-1.5"
                style={{
                  borderColor: 'var(--border-main)',
                  backgroundColor: 'var(--accent-amber-soft)',
                  color: 'var(--accent-amber)'
                }}
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{run.snapshotWarning}</span>
              </div>
            )}
            <div className="divide-y" style={{ borderColor: 'var(--border-main)' }}>
              {fileChanges.map((fc) => {
                const badgeStyle =
                  fc.kind === 'added'
                    ? { text: t('reportCard.kind.added'), color: 'var(--accent-green)', bg: 'var(--accent-green-soft)' }
                    : fc.kind === 'deleted'
                      ? { text: t('reportCard.kind.deleted'), color: 'var(--accent-red)', bg: 'var(--accent-red-soft)' }
                      : { text: t('reportCard.kind.modified'), color: 'var(--accent-blue)', bg: 'var(--accent-blue-soft)' }
                const diffOpen = Boolean(expandedDiffs[fc.relPath])
                const canPreviewOrEdit = fc.kind !== 'deleted' && (fc.relPath.startsWith('wiki/') || pagePathSet.has(fc.relPath))

                return (
                  <div key={fc.relPath} style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0"
                          style={{ backgroundColor: badgeStyle.bg, color: badgeStyle.color }}
                        >
                          {badgeStyle.text}
                        </span>
                        <span className="mono truncate" style={{ color: 'var(--text-main)' }}>
                          {fc.relPath}
                        </span>
                        <span className="mono text-[11px] shrink-0 flex items-center gap-1">
                          {fc.additions > 0 && <span style={{ color: 'var(--accent-green)' }}>+{fc.additions}</span>}
                          {fc.deletions > 0 && <span style={{ color: 'var(--accent-red)' }}>-{fc.deletions}</span>}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                        {fc.unifiedDiff && (
                          <button
                            type="button"
                            onClick={() => toggleDiff(fc.relPath)}
                            className="px-2 py-1 rounded-md border hover:opacity-85"
                            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                          >
                            {diffOpen ? t('reportCard.hideDiff') : t('reportCard.showDiff')}
                          </button>
                        )}
                        {canPreviewOrEdit && (
                          <button
                            type="button"
                            onClick={() => onOpenPageDrawer(fc.relPath)}
                            className="px-2 py-1 rounded-md border flex items-center gap-1 hover:opacity-85"
                            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                          >
                            <Eye className="w-3 h-3" /> {t('common.preview')}
                          </button>
                        )}
                        {canPreviewOrEdit && onOpenInEditor && (
                          <button
                            type="button"
                            onClick={() => onOpenInEditor(fc.relPath)}
                            className="px-2 py-1 rounded-md border flex items-center gap-1 hover:opacity-85"
                            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--accent-blue)' }}
                          >
                            <Edit3 className="w-3 h-3" /> {t('common.edit')}
                          </button>
                        )}
                      </div>
                    </div>

                    {diffOpen && fc.unifiedDiff && (
                      <div className="px-3.5 pb-3">
                        <DiffViewer
                          diffText={fc.unifiedDiff}
                          variant="adaptive"
                          title={fc.relPath}
                          maxHeightClass="max-h-[320px]"
                        />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Friendly Error Banner */}
        {run.status === 'error' && (
          <div
            className="rounded-xl p-4 border space-y-2.5 text-xs"
            style={{ backgroundColor: 'var(--accent-red-soft)', borderColor: 'var(--accent-red)' }}
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-red)' }} />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold" style={{ color: 'var(--accent-red)' }}>
                  {t('reportCard.errorTitle')}
                </div>
                <div className="whitespace-pre-wrap leading-5" style={{ color: 'var(--text-main)' }}>
                  {run.errorMessage || t('reportCard.errorFallback')}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-6">
              {onRerun && (
                <button
                  type="button"
                  disabled={isAnotherRunning}
                  onClick={() => onRerun(run)}
                  className="px-3 py-1.5 rounded-lg text-white font-medium flex items-center gap-1 disabled:opacity-45"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  <Play className="w-3 h-3" /> {t('reportCard.retryTask')}
                </button>
              )}
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="px-3 py-1.5 rounded-lg border font-medium"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
                >
                  {t('reportCard.checkModelSettings')}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Phase 1: Concise Structured Proposal Cards */}
        {showProposalUi && parsedProposal.source === 'structured' ? (
          <div className="space-y-3.5">
            {/* Summary Banner */}
            <div
              className="rounded-xl p-3.5 border flex flex-wrap items-center justify-between gap-2"
              style={{
                borderColor: parsedProposal.items.length > 0 ? 'var(--accent-blue)' : 'var(--accent-green)',
                backgroundColor: parsedProposal.items.length > 0 ? 'var(--accent-blue-soft)' : 'var(--accent-green-soft)'
              }}
            >
              <div className="space-y-0.5 min-w-0 flex-1">
                <div
                  className="text-[11px] font-semibold"
                  style={{ color: parsedProposal.items.length > 0 ? 'var(--accent-blue)' : 'var(--accent-green)' }}
                >
                  {parsedProposal.items.length > 0 ? t('reportCard.proposalReadyTitle') : t('reportCard.proposalCleanTitle')}
                </div>
                <div className="text-xs font-medium leading-5" style={{ color: 'var(--text-main)' }}>
                  {parsedProposal.summary}
                </div>
              </div>
              {parsedProposal.items.length > 0 && (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full font-medium shrink-0"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-blue)' }}
                >
                  {t('reportCard.proposalStats', { count: parsedProposal.items.length })}
                  {uniqueInvolvedPages > 0 ? t('reportCard.proposalPagesSuffix', { count: uniqueInvolvedPages }) : ''}
                </span>
              )}
            </div>

            {/* Selectable Proposal Cards */}
            {parsedProposal.items.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs px-0.5">
                  <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                    {t('reportCard.checklistTitle', {
                      selected: selectedItemIds.length,
                      total: parsedProposal.items.length
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedItemIds(
                        allSelected ? [] : parsedProposal.items.map((it) => it.id)
                      )
                    }
                    className="text-[11px] font-medium hover:underline"
                    style={{ color: 'var(--accent-blue)' }}
                  >
                    {allSelected ? t('reportCard.deselectAll') : t('reportCard.selectAll')}
                  </button>
                </div>

                <div className="space-y-2">
                  {parsedProposal.items.map((item) => {
                    const checked = selectedItemIds.includes(item.id)
                    return (
                      <div
                        key={item.id}
                        className="rounded-xl p-3 border transition"
                        style={{
                          borderColor: checked ? 'var(--accent-blue)' : 'var(--border-main)',
                          backgroundColor: checked ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                          opacity: checked ? 1 : 0.72
                        }}
                      >
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItemSelection(item.id)}
                            className="mt-1 w-3.5 h-3.5 accent-blue-600 cursor-pointer shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="text-xs font-semibold cursor-pointer"
                                style={{ color: 'var(--text-main)' }}
                                onClick={() => toggleItemSelection(item.id)}
                              >
                                {item.title}
                              </span>
                              {item.pages.map((pg) => {
                                const targetRel = resolveClickablePage(pg)
                                return targetRel ? (
                                  <button
                                    key={pg}
                                    type="button"
                                    onClick={() => onOpenPageDrawer(targetRel)}
                                    className="mono text-[10px] px-1.5 py-0.5 rounded border hover:opacity-80"
                                    style={{
                                      borderColor: 'var(--border-main)',
                                      backgroundColor: 'var(--bg-subtle)',
                                      color: 'var(--accent-blue)'
                                    }}
                                  >
                                    {pg}
                                  </button>
                                ) : (
                                  <span
                                    key={pg}
                                    className="mono text-[10px] px-1.5 py-0.5 rounded border"
                                    style={{
                                      borderColor: 'var(--border-main)',
                                      backgroundColor: 'var(--bg-subtle)',
                                      color: 'var(--text-muted)'
                                    }}
                                  >
                                    {pg}
                                  </span>
                                )
                              })}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: 'var(--text-muted)' }}>
                              <span className="font-medium" style={{ color: 'var(--text-main)' }}>{t('reportCard.reasonLabel')}</span>
                              {item.reason}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: 'var(--text-muted)' }}>
                              <span className="font-medium" style={{ color: 'var(--accent-blue)' }}>{t('reportCard.actionLabel')}</span>
                              {item.action}
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Read-only Advisories */}
            {parsedProposal.advisories.length > 0 && (
              <div
                className="rounded-xl p-3 border space-y-1.5"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                  <Info className="w-3.5 h-3.5 shrink-0" />
                  {t('reportCard.advisoriesTitle')}
                </div>
                <div className="space-y-1">
                  {parsedProposal.advisories.map((adv, idx) => (
                    <div key={idx} className="text-[11px] leading-4" style={{ color: 'var(--text-muted)' }}>
                      <span className="font-medium" style={{ color: 'var(--text-main)' }}>{adv.title}: </span>
                      {adv.detail}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Confirm / Dismiss Bar */}
            {parsedProposal.items.length > 0 && onExecuteProposal && (
              dismissedProposal ? (
                <div
                  className="rounded-xl px-3.5 py-2.5 border flex items-center justify-between gap-2 text-xs"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>{t('reportCard.deferred')}</span>
                  <button
                    type="button"
                    onClick={() => setDismissedProposal(false)}
                    className="font-medium hover:underline"
                    style={{ color: 'var(--accent-blue)' }}
                  >
                    {t('reportCard.reopenConfirm')}
                  </button>
                </div>
              ) : (
                <div
                  className="rounded-xl p-3.5 border space-y-2.5"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <input
                    type="text"
                    value={extraNotes}
                    onChange={(e) => setExtraNotes(e.target.value)}
                    placeholder={t('reportCard.extraNotesPlaceholder')}
                    className="w-full px-3 py-1.5 rounded-lg border text-xs"
                    style={{
                      borderColor: 'var(--border-main)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-main)'
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] flex items-center gap-1" style={{ color: 'var(--text-faint)' }}>
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-green)' }} />
                      {t('reportCard.safetyBeforeExecute')}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setDismissedProposal(true)}
                        className="px-3 py-1.5 rounded-lg border text-xs font-medium hover:opacity-85"
                        style={{
                          borderColor: 'var(--border-main)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-muted)'
                        }}
                      >
                        {t('reportCard.deferBtn')}
                      </button>
                      <button
                        type="button"
                        disabled={isAnotherRunning || submittingExecute || selectedItemIds.length === 0}
                        onClick={async () => {
                          if (submittingExecute) return
                          setSubmittingExecute(true)
                          try {
                            await onExecuteProposal(run, parsedProposal, {
                              selectedItemIds,
                              extraNotes
                            })
                          } finally {
                            setSubmittingExecute(false)
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-45 hover:opacity-95"
                        style={{ backgroundColor: 'var(--accent-blue)' }}
                      >
                        <Play className="w-3.5 h-3.5" />
                        {submittingExecute
                          ? t('reportCard.starting')
                          : t('reportCard.confirmExecuteSelected', { count: selectedItemIds.length })}
                      </button>
                    </div>
                  </div>
                </div>
              )
            )}

            {/* Collapsible Raw Analysis Text */}
            {parsedProposal.cleanMarkdown && (
              <div className="border rounded-xl overflow-hidden" style={{ borderColor: 'var(--border-main)' }}>
                <button
                  type="button"
                  onClick={() => setRawExpanded((v) => !v)}
                  className="w-full px-3.5 py-2 flex items-center justify-between text-xs hover:opacity-85"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                >
                  <span>{t('reportCard.viewFullAnalysis')}</span>
                  {rawExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
                {rawExpanded && (
                  <div className="p-3.5 border-t" style={{ borderColor: 'var(--border-main)' }}>
                    <MarkdownReportView
                      markdown={parsedProposal.cleanMarkdown}
                      pages={pages}
                      onOpenPageDrawer={onOpenPageDrawer}
                      onToast={onToast}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        ) : showProposalUi && parsedProposal.source === 'fallback' && parsedProposal.cleanMarkdown ? (
          <div className="space-y-3.5">
            {onExecuteProposal && (
              dismissedProposal ? (
                <div
                  className="rounded-xl px-3.5 py-2.5 border flex items-center justify-between gap-2 text-xs"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>{t('reportCard.fallbackDeferred')}</span>
                  <button
                    type="button"
                    onClick={() => setDismissedProposal(false)}
                    className="font-medium hover:underline"
                    style={{ color: 'var(--accent-blue)' }}
                  >
                    {t('reportCard.reopenConfirm')}
                  </button>
                </div>
              ) : (
                <div
                  className="rounded-xl p-3.5 border space-y-2.5"
                  style={{ borderColor: 'var(--accent-blue)', backgroundColor: 'var(--accent-blue-soft)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold" style={{ color: 'var(--accent-blue)' }}>
                      {t('reportCard.fallbackReadyTitle')}
                    </div>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('reportCard.fallbackSafetyBadge')}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={extraNotes}
                      onChange={(e) => setExtraNotes(e.target.value)}
                      placeholder={t('reportCard.fallbackNotesPlaceholder')}
                      className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border text-xs"
                      style={{
                        borderColor: 'var(--border-main)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-main)'
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setDismissedProposal(true)}
                      className="px-3 py-1.5 rounded-lg border text-xs font-medium hover:opacity-85"
                      style={{
                        borderColor: 'var(--border-main)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-muted)'
                      }}
                    >
                      {t('reportCard.deferBtn')}
                    </button>
                    <button
                      type="button"
                      disabled={isAnotherRunning || submittingExecute}
                      onClick={async () => {
                        if (submittingExecute) return
                        setSubmittingExecute(true)
                        try {
                          await onExecuteProposal(run, parsedProposal, {
                            extraNotes
                          })
                        } finally {
                          setSubmittingExecute(false)
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-45 hover:opacity-95"
                      style={{ backgroundColor: 'var(--accent-blue)' }}
                    >
                      <Play className="w-3.5 h-3.5" /> {submittingExecute ? t('reportCard.starting') : t('reportCard.fallbackConfirmBtn')}
                    </button>
                  </div>
                </div>
              )
            )}

            <MarkdownReportView
              markdown={parsedProposal.cleanMarkdown}
              pages={pages}
              onOpenPageDrawer={onOpenPageDrawer}
              onToast={onToast}
            />
          </div>
        ) : parsedProposal.cleanMarkdown ? (
          <div className="pt-1">
            <MarkdownReportView
              markdown={parsedProposal.cleanMarkdown}
              pages={pages}
              onOpenPageDrawer={onOpenPageDrawer}
              onToast={onToast}
            />
          </div>
        ) : isRunning ? (
          <div className="py-8 space-y-3">
            <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-blue)' }} />
              <span>
                {isExecutePhase
                  ? t('reportCard.runningExecuteText')
                  : t('reportCard.runningReportText')}
              </span>
            </div>
            <div className="space-y-2.5 animate-pulse">
              <div className="h-3.5 rounded w-3/4" style={{ backgroundColor: 'var(--bg-subtle)' }} />
              <div className="h-3.5 rounded w-5/6" style={{ backgroundColor: 'var(--bg-subtle)' }} />
              <div className="h-3.5 rounded w-2/3" style={{ backgroundColor: 'var(--bg-subtle)' }} />
            </div>
          </div>
        ) : run.status === 'success' ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {fileChanges.length > 0 ? t('reportCard.successWithChanges') : t('reportCard.successNoExtraText')}
          </div>
        ) : null}
      </div>
    </div>
  )
}
