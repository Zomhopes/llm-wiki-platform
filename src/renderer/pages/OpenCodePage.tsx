import React, { useEffect, useRef, useState } from 'react'
import { wrapReportPrompt } from '@shared/opencode-proposal'
import type {
  OpenCodeExecuteSelection,
  OpenCodeProposalReport,
  OpenCodeRun,
  OpenCodeStatus,
  OpenCodeTemplate,
  RunOpenCodeTaskInput,
  WikiPageSummary
} from '@shared/types'
import {
  ChevronDown,
  History,
  Lock,
  Pencil,
  Play,
  Plus,
  Settings2,
  ShieldCheck,
  Square,
  Trash2,
  X
} from 'lucide-react'
import { getBuiltinTaskMeta } from '@shared/i18n'
import { useI18n } from '../i18n/I18nContext'
import { OpenCodeReportCard } from '../components/OpenCodeReportCard'

interface OpenCodePageProps {
  status: OpenCodeStatus | null
  runs: OpenCodeRun[]
  activeRun: OpenCodeRun | null
  isAnyRunActive?: boolean
  otherWorkspaceRunning?: { run: OpenCodeRun; workspaceName: string } | null
  pages: WikiPageSummary[]
  onRunTask: (input: RunOpenCodeTaskInput) => Promise<void>
  onRerun?: (run: OpenCodeRun) => Promise<void>
  onExecuteProposal: (
    sourceRun: OpenCodeRun,
    parsed: OpenCodeProposalReport,
    selection: OpenCodeExecuteSelection
  ) => Promise<void>
  onRollbackSnapshot: (snapshotId: string) => Promise<void>
  onCancelRun: (runId: string) => Promise<void>
  onSwitchToRunningWorkspace?: (workspaceId: string) => void
  onClearRuns: () => Promise<void>
  onOpenPageDrawer: (relPath: string) => void
  onOpenInEditor: (relPath: string) => void
  onOpenSettings: () => void
  onToast: (msg: string) => void
}

function getRunStatusDotColor(status: OpenCodeRun['status']): string {
  if (status === 'success') return 'var(--accent-green)'
  if (status === 'running') return 'var(--accent-blue)'
  if (status === 'cancelled') return 'var(--accent-amber)'
  return 'var(--accent-red)'
}

export const OpenCodePage: React.FC<OpenCodePageProps> = ({
  status,
  runs,
  activeRun,
  isAnyRunActive = false,
  otherWorkspaceRunning = null,
  pages,
  onRunTask,
  onRerun,
  onExecuteProposal,
  onRollbackSnapshot,
  onCancelRun,
  onSwitchToRunningWorkspace,
  onClearRuns,
  onOpenPageDrawer,
  onOpenInEditor,
  onOpenSettings,
  onToast
}) => {
  const { language, t, formatTime } = useI18n()
  const [tasks, setTasks] = useState<OpenCodeTemplate[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string>('semantic-audit')
  const [defaultModel, setDefaultModel] = useState<string>('')
  const [configuredCount, setConfiguredCount] = useState<number>(0)
  const [selectedReplayId, setSelectedReplayId] = useState<string | null>(null)
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false)

  // Custom task modal state
  const [taskModalOpen, setTaskModalOpen] = useState(false)
  const [editingTaskId, setEditingTaskId] = useState<string | undefined>(undefined)
  const [formName, setFormName] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formPrompt, setFormPrompt] = useState('')
  const [savingTask, setSavingTask] = useState(false)

  const historyMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.api.listOpenCodeTemplates(),
      window.api.readOpenCodeConfig(),
      window.api.listOpenCodeProviders()
    ]).then(([list, c, provs]) => {
      if (!alive) return
      setTasks(list)
      setDefaultModel(c.model)
      setConfiguredCount(provs.filter((p) => p.configured || p.hasApiKey).length)
      if (list.length > 0 && !list.some((t) => t.id === selectedTaskId)) {
        setSelectedTaskId(list[0].id)
      }
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!historyMenuOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node)) {
        setHistoryMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [historyMenuOpen])

  const builtinTasks = tasks.filter((t) => t.builtin !== false)
  const customTasks = tasks.filter((t) => t.builtin === false)
  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null

  const selectedReplay = selectedReplayId ? (runs.find((r) => r.id === selectedReplayId) ?? null) : null
  const shownRun = selectedReplay ?? activeRun ?? runs[0] ?? null
  const recentRuns = runs.slice(0, 3)
  const cleanVersion = status?.version?.replace(/^opencode\s+/i, 'v') ?? t('common.notReady')

  const resolveTaskDisplay = (task: OpenCodeTemplate) => {
    if (task.builtin !== false) {
      const meta = getBuiltinTaskMeta(language, task.id)
      if (meta) return meta
    }
    return { name: task.name, badge: task.badge, description: task.description }
  }

  const handleStartReport = (task: OpenCodeTemplate) => {
    setSelectedReplayId(null)
    const display = resolveTaskDisplay(task)
    const reportPrompt = task.builtin !== false ? task.prompt : wrapReportPrompt(task.prompt, { language })
    void onRunTask({
      templateId: task.id,
      title: display.name,
      prompt: reportPrompt,
      phase: 'report'
    })
  }

  const handleRerun = (run: OpenCodeRun) => {
    setSelectedReplayId(null)
    if (onRerun) {
      void onRerun(run)
      return
    }
    const isExecute = run.phase === 'execute'
    void onRunTask({
      templateId: run.templateId,
      title: run.title,
      prompt: run.prompt,
      phase: isExecute ? 'execute' : 'report',
      ...(isExecute ? { sourceRunId: run.sourceRunId, createBackupSnapshot: true } : {})
    })
  }

  const openAddTaskModal = () => {
    setEditingTaskId(undefined)
    setFormName('')
    setFormDesc('')
    setFormPrompt('')
    setTaskModalOpen(true)
  }

  const openEditTaskModal = (task: OpenCodeTemplate) => {
    setEditingTaskId(task.id)
    setFormName(task.name)
    setFormDesc(task.description)
    setFormPrompt(task.prompt)
    setTaskModalOpen(true)
  }

  const handleSaveCustomTask = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!formName.trim() || !formPrompt.trim()) {
      onToast(t('opencode.formRequired'))
      return
    }
    setSavingTask(true)
    try {
      const next = await window.api.saveCustomOpenCodeTask({
        id: editingTaskId,
        name: formName.trim(),
        description: formDesc.trim(),
        prompt: formPrompt.trim(),
        badge: t('opencode.customBadge')
      })
      setTasks(next)
      if (editingTaskId) {
        setSelectedTaskId(editingTaskId)
      } else {
        const lastCustom = [...next].reverse().find((item) => item.builtin === false)
        if (lastCustom) setSelectedTaskId(lastCustom.id)
      }
      setTaskModalOpen(false)
      onToast(editingTaskId ? t('opencode.customUpdated') : t('opencode.customAdded'))
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingTask(false)
    }
  }

  const handleDeleteCustomTask = async (task: OpenCodeTemplate) => {
    if (!window.confirm(t('opencode.confirmDeleteTask', { name: task.name }))) return
    try {
      const next = await window.api.deleteCustomOpenCodeTask(task.id)
      setTasks(next)
      if (selectedTaskId === task.id && next[0]) {
        setSelectedTaskId(next[0].id)
      }
      onToast(t('opencode.taskDeleted', { name: task.name }))
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="max-w-[1260px] mx-auto flex flex-col gap-4 lg:h-[calc(100vh-100px)] lg:min-h-[560px]">
      {/* Slim Engine Status Bar */}
      <div
        className="rounded-xl px-4 py-3 border flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: status?.installed ? 'var(--accent-green)' : 'var(--accent-red)' }}
          />
          <span className="font-semibold text-[14px]">{t('opencode.headerTitle')}</span>
          <span
            className="mono text-[11px] px-2 py-0.5 rounded"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
          >
            {cleanVersion}
          </span>
          <span
            className="mono text-[11px] px-2 py-0.5 rounded"
            style={{
              backgroundColor: defaultModel ? 'var(--accent-blue-soft)' : 'var(--accent-amber-soft)',
              color: defaultModel ? 'var(--accent-blue)' : 'var(--accent-amber)'
            }}
          >
            {defaultModel ? t('opencode.currentModel', { model: defaultModel }) : t('opencode.noDefaultModel')}
          </span>
          <span
            className="text-[11px] px-2 py-0.5 rounded"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
          >
            {t('opencode.configuredProviders', { count: configuredCount })}
          </span>
        </div>

        <button
          onClick={onOpenSettings}
          className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 hover:opacity-85 shrink-0"
          style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
        >
          <Settings2 className="w-3.5 h-3.5" /> {t('opencode.modelSettingsBtn')}
        </button>
      </div>

      {otherWorkspaceRunning && (
        <div
          className="rounded-xl px-4 py-2.5 border flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
          style={{
            backgroundColor: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
            color: 'var(--accent-amber)'
          }}
        >
          <span className="font-medium truncate">
            {t('opencode.otherWsRunning', {
              ws: otherWorkspaceRunning.workspaceName,
              title: otherWorkspaceRunning.run.title
            })}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {otherWorkspaceRunning.run.workspaceId && onSwitchToRunningWorkspace && (
              <button
                type="button"
                onClick={() => onSwitchToRunningWorkspace(otherWorkspaceRunning.run.workspaceId!)}
                className="px-2.5 py-1 rounded-md border font-medium hover:opacity-85"
                style={{
                  borderColor: 'var(--accent-amber)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-main)'
                }}
              >
                {t('opencode.switchToView')}
              </button>
            )}
            <button
              type="button"
              onClick={() => void onCancelRun(otherWorkspaceRunning.run.id)}
              className="px-2.5 py-1 rounded-md text-white font-medium hover:opacity-90"
              style={{ backgroundColor: 'var(--accent-red)' }}
            >
              {t('opencode.stopTask')}
            </button>
          </div>
        </div>
      )}

      {/* Main Split: 4 cols Fixed + Custom Task List + 8 cols Proposal/Result Report */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Fixed & Custom Tasks */}
        <div
          className="lg:col-span-4 rounded-xl p-4 border flex flex-col gap-3 min-h-0 overflow-y-auto"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
              <Lock className="w-3 h-3" /> {t('opencode.builtinSectionTitle')}
            </span>
            <span className="text-[10px]" style={{ color: 'var(--text-faint)' }}>
              {t('opencode.builtinHint')}
            </span>
          </div>

          <div className="space-y-2">
            {builtinTasks.map((taskItem) => {
              const active = selectedTask?.id === taskItem.id
              const display = resolveTaskDisplay(taskItem)
              return (
                <button
                  key={taskItem.id}
                  type="button"
                  onClick={() => setSelectedTaskId(taskItem.id)}
                  className="w-full text-left p-2.5 rounded-lg border transition"
                  style={{
                    borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                    backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)'
                  }}
                >
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="font-medium truncate flex items-center gap-1.5">
                      <Lock className="w-3 h-3 shrink-0 opacity-60" />
                      <span className="truncate">{display.name}</span>
                    </span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded border shrink-0"
                      style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
                    >
                      {display.badge}
                    </span>
                  </div>
                  <div className="text-[11px] mt-1 leading-4" style={{ color: 'var(--text-muted)' }}>
                    {display.description}
                  </div>
                </button>
              )
            })}
          </div>

          <div className="pt-1 border-t flex items-center justify-between" style={{ borderColor: 'var(--border-main)' }}>
            <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('opencode.customSectionTitle', { count: customTasks.length })}
            </span>
            <button
              type="button"
              onClick={openAddTaskModal}
              className="px-2 py-1 rounded-md border text-[11px] font-medium flex items-center gap-1 hover:opacity-85"
              style={{
                borderColor: 'var(--border-main)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--accent-blue)'
              }}
            >
              <Plus className="w-3 h-3" /> {t('opencode.addTaskBtn')}
            </button>
          </div>

          {customTasks.length === 0 ? (
            <div
              className="rounded-lg p-3 border border-dashed text-[11px] text-center"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-faint)' }}
            >
              {t('opencode.customEmpty')}
            </div>
          ) : (
            <div className="space-y-2">
              {customTasks.map((taskItem) => {
                const active = selectedTask?.id === taskItem.id
                return (
                  <div
                    key={taskItem.id}
                    onClick={() => setSelectedTaskId(taskItem.id)}
                    className="w-full text-left p-2.5 rounded-lg border transition cursor-pointer"
                    style={{
                      borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                      backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)'
                    }}
                  >
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-medium truncate">{taskItem.name}</span>
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          title={t('opencode.editTaskTitle')}
                          onClick={() => openEditTaskModal(taskItem)}
                          className="p-1 rounded hover:opacity-75"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          title={t('opencode.deleteTaskTitle')}
                          onClick={() => void handleDeleteCustomTask(taskItem)}
                          className="p-1 rounded hover:opacity-75"
                          style={{ color: 'var(--accent-red)' }}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    {taskItem.description && (
                      <div className="text-[11px] mt-1 leading-4" style={{ color: 'var(--text-muted)' }}>
                        {taskItem.description}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {/* Selected Task Action Box */}
          <div className="mt-auto pt-2 border-t space-y-2.5 shrink-0" style={{ borderColor: 'var(--border-main)' }}>
            {selectedTask && (
              <div
                className="rounded-lg p-2.5 border space-y-1 text-[11px]"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="font-semibold flex items-center justify-between gap-2" style={{ color: 'var(--text-main)' }}>
                  <span className="truncate">{resolveTaskDisplay(selectedTask).name}</span>
                  <span className="text-[10px] shrink-0" style={{ color: 'var(--accent-blue)' }}>
                    {selectedTask.builtin !== false ? t('opencode.readonlyLocked') : t('opencode.customBadge')}
                  </span>
                </div>
                <div className="flex items-center gap-1 leading-4" style={{ color: 'var(--text-muted)' }}>
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-green)' }} />
                  <span>{t('opencode.twoStepHint')}</span>
                </div>
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                disabled={isAnyRunActive || activeRun?.status === 'running' || !selectedTask}
                onClick={() => selectedTask && handleStartReport(selectedTask)}
                className="flex-1 py-2.5 rounded-lg text-xs font-medium text-white flex items-center justify-center gap-1.5 disabled:opacity-50 hover:opacity-95"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                <Play className="w-3.5 h-3.5" /> {t('opencode.generateReportBtn')}
              </button>
              {activeRun?.status === 'running' && (
                <button
                  type="button"
                  onClick={() => void onCancelRun(activeRun.id)}
                  className="px-3.5 py-2.5 rounded-lg text-xs font-medium text-white flex items-center gap-1 hover:opacity-90"
                  style={{ backgroundColor: 'var(--accent-red)' }}
                >
                  <Square className="w-3.5 h-3.5" /> {t('common.stop')}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right: Recent Switcher + Full-Height Structured Proposal / Result Report */}
        <div className="lg:col-span-8 flex flex-col gap-3 min-h-0">
          {runs.length > 0 && (
            <div
              className="rounded-xl px-3.5 py-2 border flex items-center justify-between gap-2 shrink-0"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
            >
              <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto">
                <span className="text-[11px] font-medium shrink-0 mr-1" style={{ color: 'var(--text-faint)' }}>
                  {t('opencode.recentRuns')}
                </span>
                {recentRuns.map((r) => {
                  const isSelected = shownRun?.id === r.id
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setSelectedReplayId(r.id)}
                      className="px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1.5 max-w-[190px] shrink-0 transition"
                      style={{
                        borderColor: isSelected ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: isSelected ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                        color: isSelected ? 'var(--accent-blue)' : 'var(--text-main)'
                      }}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${r.status === 'running' ? 'animate-pulse' : ''}`}
                        style={{ backgroundColor: getRunStatusDotColor(r.status) }}
                      />
                      <span className="truncate font-medium">{r.title}</span>
                    </button>
                  )
                })}
              </div>

              <div className="relative shrink-0" ref={historyMenuRef}>
                <button
                  type="button"
                  onClick={() => setHistoryMenuOpen((v) => !v)}
                  className="px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1 hover:opacity-85"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                >
                  <History className="w-3.5 h-3.5" />
                  <span>{t('opencode.allHistory', { count: runs.length })}</span>
                  <ChevronDown className="w-3 h-3" />
                </button>

                {historyMenuOpen && (
                  <div
                    className="absolute right-0 top-full mt-1.5 w-[340px] rounded-xl border shadow-xl z-30 overflow-hidden"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
                  >
                    <div
                      className="px-3.5 py-2 border-b flex items-center justify-between text-xs"
                      style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <span className="font-semibold" style={{ color: 'var(--text-main)' }}>
                        {t('opencode.historyTitle')}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryMenuOpen(false)
                          setSelectedReplayId(null)
                          void onClearRuns()
                        }}
                        className="flex items-center gap-1 text-[11px] hover:underline"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 className="w-3 h-3" /> {t('opencode.clearHistory')}
                      </button>
                    </div>
                    <div className="max-h-[300px] overflow-y-auto divide-y" style={{ borderColor: 'var(--border-main)' }}>
                      {runs.map((r) => {
                        const active = shownRun?.id === r.id
                        return (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => {
                              setSelectedReplayId(r.id)
                              setHistoryMenuOpen(false)
                            }}
                            className="w-full px-3.5 py-2.5 text-left hover:opacity-90 flex flex-col gap-1"
                            style={{ backgroundColor: active ? 'var(--accent-blue-soft)' : 'transparent' }}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="flex items-center gap-1.5 min-w-0 font-medium">
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: getRunStatusDotColor(r.status) }}
                                />
                                <span className="truncate">{r.title}</span>
                              </span>
                              <span className="text-[10px] shrink-0" style={{ color: 'var(--text-faint)' }}>
                                {formatTime(r.startedAt)}
                              </span>
                            </div>
                            {r.summary && (
                              <div className="text-[11px] line-clamp-1" style={{ color: 'var(--text-muted)' }}>
                                {r.summary}
                              </div>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0">
            <OpenCodeReportCard
              run={shownRun}
              allRuns={runs}
              pages={pages}
              isAnotherRunning={isAnyRunActive || activeRun?.status === 'running'}
              hasConfiguredModel={Boolean(defaultModel || configuredCount > 0)}
              onCancel={(id) => void onCancelRun(id)}
              onRerun={handleRerun}
              onSelectRun={(id) => setSelectedReplayId(id)}
              onExecuteProposal={(sourceRun, parsed, selection) => {
                setSelectedReplayId(null)
                return onExecuteProposal(sourceRun, parsed, selection)
              }}
              onRollbackSnapshot={onRollbackSnapshot}
              onOpenPageDrawer={onOpenPageDrawer}
              onOpenInEditor={onOpenInEditor}
              onOpenSettings={onOpenSettings}
              onToast={onToast}
            />
          </div>
        </div>
      </div>

      {/* Add / Edit Custom Task Modal */}
      {taskModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveCustomTask(e)}
            className="w-full max-w-[480px] rounded-2xl border shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
            >
              <span className="text-sm font-semibold" style={{ color: 'var(--text-main)' }}>
                {editingTaskId ? t('opencode.editCustomModalTitle') : t('opencode.addCustomModalTitle')}
              </span>
              <button
                type="button"
                onClick={() => setTaskModalOpen(false)}
                className="p-1 rounded-md hover:opacity-75"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block mb-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t('opencode.taskNameLabel')}
                </label>
                <input
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={t('opencode.taskNamePlaceholder')}
                  className="w-full px-3 py-2 rounded-lg border"
                  style={{
                    borderColor: 'var(--border-main)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-main)'
                  }}
                />
              </div>

              <div>
                <label className="block mb-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t('opencode.taskDescLabel')}
                </label>
                <input
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder={t('opencode.taskDescPlaceholder')}
                  className="w-full px-3 py-2 rounded-lg border"
                  style={{
                    borderColor: 'var(--border-main)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-main)'
                  }}
                />
              </div>

              <div>
                <label className="block mb-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t('opencode.taskPromptLabel')}
                </label>
                <textarea
                  required
                  rows={4}
                  value={formPrompt}
                  onChange={(e) => setFormPrompt(e.target.value)}
                  placeholder={t('opencode.taskPromptPlaceholder')}
                  className="w-full px-3 py-2 rounded-lg border resize-y leading-5"
                  style={{
                    borderColor: 'var(--border-main)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-main)'
                  }}
                />
              </div>
            </div>

            <div
              className="px-5 py-3 border-t flex items-center justify-end gap-2"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
            >
              <button
                type="button"
                onClick={() => setTaskModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border text-xs font-medium"
                style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={savingTask}
                className="px-4 py-1.5 rounded-lg text-xs font-medium text-white disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                {savingTask ? t('opencode.savingTask') : t('opencode.saveTask')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
