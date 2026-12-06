import React, { useEffect, useState } from 'react'
import type {
  OpenCodeExecuteSelection,
  OpenCodeProposalReport,
  OpenCodeRun,
  WikiPageSummary
} from '@shared/types'
import { ExternalLink, Sparkles, X } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { OpenCodeReportCard } from './OpenCodeReportCard'

interface TaskProgressDrawerProps {
  open: boolean
  run: OpenCodeRun | null
  runs: OpenCodeRun[]
  pages: WikiPageSummary[]
  isAnotherRunning?: boolean
  otherWorkspaceRunning?: { run: OpenCodeRun; workspaceName: string } | null
  onClose: () => void
  onCancel: (runId: string) => void
  onRerun?: (run: OpenCodeRun) => void
  onSwitchToRunningWorkspace?: (workspaceId: string) => void
  onExecuteProposal: (
    sourceRun: OpenCodeRun,
    parsed: OpenCodeProposalReport,
    selection: OpenCodeExecuteSelection
  ) => Promise<void>
  onRollbackSnapshot: (snapshotId: string) => Promise<void>
  onOpenFullView: () => void
  onOpenPageDrawer: (relPath: string) => void
  onOpenInEditor: (relPath: string) => void
  onOpenSettings: () => void
  onToast: (msg: string) => void
}

export const TaskProgressDrawer: React.FC<TaskProgressDrawerProps> = ({
  open,
  run,
  runs,
  pages,
  isAnotherRunning = false,
  otherWorkspaceRunning = null,
  onClose,
  onCancel,
  onRerun,
  onSwitchToRunningWorkspace,
  onExecuteProposal,
  onRollbackSnapshot,
  onOpenFullView,
  onOpenPageDrawer,
  onOpenInEditor,
  onOpenSettings,
  onToast
}) => {
  const { t } = useI18n()
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setSelectedRunId(null)
    }
  }, [open, run?.id])

  if (!open) return null

  const shownRun = (selectedRunId ? runs.find((r) => r.id === selectedRunId) : null) ?? run
  const isRunning = shownRun?.status === 'running'
  const dotColor =
    shownRun?.status === 'running'
      ? 'var(--accent-blue)'
      : shownRun?.status === 'success'
        ? 'var(--accent-green)'
        : shownRun?.status === 'cancelled'
          ? 'var(--accent-amber)'
          : shownRun?.status === 'error'
            ? 'var(--accent-red)'
            : 'var(--text-faint)'

  return (
    <>
      <div onClick={onClose} className="fixed inset-0 bg-black/30 z-40" />
      <aside
        className="fixed top-0 right-0 h-screen w-full max-w-[620px] z-50 border-l flex flex-col shadow-2xl"
        style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-main)' }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between shrink-0"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
        >
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${isRunning ? 'animate-pulse' : ''}`} style={{ backgroundColor: dotColor }} />
            <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />
            <h3 className="font-semibold text-[14px]" style={{ color: 'var(--text-main)' }}>
              {t('taskDrawer.title')}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                onClose()
                onOpenFullView()
              }}
              className="px-2.5 py-1 rounded-md border text-xs flex items-center gap-1 hover:opacity-85"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
            >
              <ExternalLink className="w-3 h-3" /> {t('taskDrawer.openFullView')}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-md border hover:opacity-85"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 p-4 flex flex-col gap-3">
          {otherWorkspaceRunning && (
            <div
              className="rounded-xl px-3.5 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
              style={{
                backgroundColor: 'var(--accent-amber-soft)',
                borderColor: 'var(--accent-amber)',
                color: 'var(--accent-amber)'
              }}
            >
              <span className="truncate font-medium">
                {t('taskDrawer.otherRunning', {
                  ws: otherWorkspaceRunning.workspaceName,
                  title: otherWorkspaceRunning.run.title
                })}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {otherWorkspaceRunning.run.workspaceId && onSwitchToRunningWorkspace && (
                  <button
                    type="button"
                    onClick={() => onSwitchToRunningWorkspace(otherWorkspaceRunning.run.workspaceId!)}
                    className="px-2 py-0.5 rounded border font-medium"
                    style={{
                      borderColor: 'var(--accent-amber)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-main)'
                    }}
                  >
                    {t('taskDrawer.switchBtn')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onCancel(otherWorkspaceRunning.run.id)}
                  className="px-2 py-0.5 rounded text-white font-medium"
                  style={{ backgroundColor: 'var(--accent-red)' }}
                >
                  {t('common.stop')}
                </button>
              </div>
            </div>
          )}
          <div className="flex-1 min-h-0">
            <OpenCodeReportCard
              run={shownRun}
              allRuns={runs}
              pages={pages}
              compact
              isAnotherRunning={isAnotherRunning}
              onCancel={onCancel}
              onRerun={onRerun}
              onSelectRun={(id) => setSelectedRunId(id)}
            onExecuteProposal={(sourceRun, parsed, selection) => {
              setSelectedRunId(null)
              return onExecuteProposal(sourceRun, parsed, selection)
            }}
            onRollbackSnapshot={onRollbackSnapshot}
            onOpenPageDrawer={(rel) => {
              onClose()
              onOpenPageDrawer(rel)
            }}
            onOpenInEditor={(rel) => {
              onClose()
              onOpenInEditor(rel)
            }}
              onOpenSettings={() => {
                onClose()
                onOpenSettings()
              }}
              onToast={onToast}
            />
          </div>
        </div>
      </aside>
    </>
  )
}
