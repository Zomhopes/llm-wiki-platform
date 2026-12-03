import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { buildExecutePrompt, wrapReportPrompt } from '@shared/opencode-proposal'
import { DEFAULT_LANGUAGE, translate, type AppLanguage, type TranslateParams, type TranslationKey } from '@shared/i18n'
import type {
  AppSettings,
  ExternalFileChangeEvent,
  HealthReport,
  IndexSyncPreview,
  OpenCodeExecuteSelection,
  OpenCodeProposalReport,
  OpenCodeRun,
  OpenCodeStatus,
  OverviewStats,
  RunOpenCodeTaskInput,
  SyncMode,
  SyncQueueItem,
  SyncResult,
  ThemeMode,
  WikiPageDetail,
  WikiPageSummary
} from '@shared/types'
import { I18nProvider, useI18n } from './i18n/I18nContext'
import { Layout, type NavTab } from './components/Layout'
import { DashboardPage } from './pages/DashboardPage'
import type { SettingsSection } from './pages/SettingsPage'

const WikiEditorPage = lazy(() =>
  import('./pages/WikiEditorPage').then((m) => ({ default: m.WikiEditorPage }))
)
const RawManagerPage = lazy(() =>
  import('./pages/RawManagerPage').then((m) => ({ default: m.RawManagerPage }))
)
const HealthCenterPage = lazy(() =>
  import('./pages/HealthCenterPage').then((m) => ({ default: m.HealthCenterPage }))
)
const IndexSyncPage = lazy(() =>
  import('./pages/IndexSyncPage').then((m) => ({ default: m.IndexSyncPage }))
)
const LogPage = lazy(() =>
  import('./pages/LogPage').then((m) => ({ default: m.LogPage }))
)
const OpenCodePage = lazy(() =>
  import('./pages/OpenCodePage').then((m) => ({ default: m.OpenCodePage }))
)
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
)
const WorkspaceModal = lazy(() =>
  import('./components/WorkspaceModal').then((m) => ({ default: m.WorkspaceModal }))
)
const PageDetailDrawer = lazy(() =>
  import('./components/PageDetailDrawer').then((m) => ({ default: m.PageDetailDrawer }))
)
const TaskProgressDrawer = lazy(() =>
  import('./components/TaskProgressDrawer').then((m) => ({ default: m.TaskProgressDrawer }))
)
const BackupDrawer = lazy(() =>
  import('./components/BackupDrawer').then((m) => ({ default: m.BackupDrawer }))
)

const PageLoadingFallback: React.FC = () => {
  const { t } = useI18n()
  return (
    <div className="py-16 text-center text-xs" style={{ color: 'var(--text-faint)' }}>
      {t('app.loadingPage')}
    </div>
  )
}

function resolveEffectiveDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const startupAppliedRef = useRef(false)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [isDark, setIsDark] = useState(false)
  const [overview, setOverview] = useState<OverviewStats | null>(null)
  const [pages, setPages] = useState<WikiPageSummary[]>([])
  const [health, setHealth] = useState<HealthReport | null>(null)
  const [healthRunning, setHealthRunning] = useState(false)
  const [indexPreview, setIndexPreview] = useState<IndexSyncPreview | null>(null)
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([])
  const [lastSyncResult, setLastSyncResult] = useState<SyncResult | null>(null)
  const [openCodeStatus, setOpenCodeStatus] = useState<OpenCodeStatus | null>(null)
  const [runs, setRuns] = useState<OpenCodeRun[]>([])
  const [activeRun, setActiveRun] = useState<OpenCodeRun | null>(null)

  const [selectedEditorRel, setSelectedEditorRel] = useState<string | null>(null)
  const [drawerPage, setDrawerPage] = useState<WikiPageDetail | null>(null)
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false)
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false)
  const [backupDrawerOpen, setBackupDrawerOpen] = useState(false)
  const [externalChange, setExternalChange] = useState<ExternalFileChangeEvent | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [initError, setInitError] = useState<string | null>(null)
  const [editorDirty, setEditorDirty] = useState(false)
  const editorDirtyRef = useRef(false)

  const language: AppLanguage = settings?.language ?? DEFAULT_LANGUAGE
  const t = useCallback(
    (key: TranslationKey, params?: TranslateParams) => translate(language, key, params),
    [language]
  )
  const tRef = useRef(t)
  tRef.current = t

  const handleEditorDirtyChange = useCallback((dirty: boolean) => {
    editorDirtyRef.current = dirty
    setEditorDirty(dirty)
    void window.api.setEditorDirty(dirty).catch(() => undefined)
  }, [])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur))
    }, 3200)
  }, [])

  const resetVaultScopedUiState = useCallback(() => {
    setSelectedEditorRel(null)
    setDrawerPage(null)
    setLastSyncResult(null)
    setExternalChange(null)
    handleEditorDirtyChange(false)
  }, [handleEditorDirtyChange])

  const refreshVaultData = useCallback(async () => {
    try {
      const [ov, pg, hl, idx, q] = await Promise.all([
        window.api.getOverview(),
        window.api.listPages(),
        window.api.runHealthCheck(),
        window.api.previewIndexSync(),
        window.api.getSyncQueue()
      ])
      setOverview(ov)
      setPages(pg)
      setHealth(hl)
      setIndexPreview(idx)
      setSyncQueue(q)
    } catch {
      setOverview(null)
      setPages([])
      setHealth(null)
      setIndexPreview(null)
      setSyncQueue([])
    }
  }, [])

  const mergeRunsPreferTerminal = useCallback((incoming: OpenCodeRun[], current: OpenCodeRun[]): OpenCodeRun[] => {
    const currentById = new Map(current.map((r) => [r.id, r]))
    return incoming.map((inc) => {
      const cur = currentById.get(inc.id)
      if (cur && cur.status !== 'running' && inc.status === 'running') {
        return cur
      }
      return inc
    })
  }, [])

  const refreshAll = useCallback(async () => {
    setInitError(null)
    try {
      const [st, ocRuns] = await Promise.all([
        window.api.getSettings(),
        window.api.listOpenCodeRuns()
      ])
      setSettings(st)
      setRuns((prev) => mergeRunsPreferTerminal(ocRuns, prev))
      setActiveRun((prev) => {
        if (prev && prev.status !== 'running') {
          const matched = ocRuns.find((r) => r.id === prev.id)
          if (matched && matched.status === 'running') return prev
        }
        return ocRuns.find((r) => r.status === 'running') ?? prev ?? null
      })
      void window.api
        .getOpenCodeStatus()
        .then(setOpenCodeStatus)
        .catch(() => undefined)
      if (!startupAppliedRef.current) {
        startupAppliedRef.current = true
        if (st.defaultStartupTab === 'editor') setActiveTab('editor')
        else if (st.defaultStartupTab === 'last' && st.lastActiveTab) setActiveTab(st.lastActiveTab)
        else setActiveTab('dashboard')
      }
      if (st.workspaces.length > 0) {
        await refreshVaultData()
      } else {
        setWorkspaceModalOpen(true)
      }
    } catch (e: unknown) {
      setInitError(e instanceof Error ? e.message : String(e))
    }
  }, [refreshVaultData, mergeRunsPreferTerminal])

  const navigateToTab = useCallback(
    (tab: NavTab) => {
      if (tab === activeTab) return
      if (
        (activeTab === 'editor' || activeTab === 'raw') &&
        editorDirtyRef.current &&
        !window.confirm(t('app.confirmLeaveUnsaved'))
      ) {
        return
      }
      if (activeTab === 'editor' || activeTab === 'raw') {
        handleEditorDirtyChange(false)
      }
      setActiveTab(tab)
      if (tab !== 'settings' && settings && settings.lastActiveTab !== tab) {
        void window.api
          .updateSettings({ lastActiveTab: tab })
          .then(setSettings)
          .catch(() => undefined)
      }
    },
    [activeTab, settings, handleEditorDirtyChange]
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        setSettingsSection('general')
        navigateToTab('settings')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigateToTab])

  useEffect(() => {
    const preventFileNav = (e: DragEvent) => {
      e.preventDefault()
    }
    window.addEventListener('dragover', preventFileNav)
    window.addEventListener('drop', preventFileNav)
    return () => {
      window.removeEventListener('dragover', preventFileNav)
      window.removeEventListener('drop', preventFileNav)
    }
  }, [])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  // Theme listener (light / dark / system)
  useEffect(() => {
    if (!settings) return
    const apply = () => {
      const dark = resolveEffectiveDark(settings.theme)
      setIsDark(dark)
      document.documentElement.classList.toggle('dark', dark)
    }
    apply()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings])

  // IPC realtime listeners
  useEffect(() => {
    const unsubQueue = window.api.onQueueUpdate((q) => setSyncQueue(q))
    const unsubSynced = window.api.onAutoSynced((res) => {
      setLastSyncResult(res)
      showToast(
        tRef.current('app.toast.autoSynced', {
          count: res.processed.length,
          broken: res.healthSummary.broken
        })
      )
      void refreshVaultData()
    })
    const unsubOverflow = window.api.onSyncOverflow((count) => {
      showToast(tRef.current('app.toast.syncOverflow', { count }))
    })
    const unsubExt = window.api.onExternalFileChange((ev) => setExternalChange(ev))
    const unsubStream = window.api.onOpenCodeStream((ev) => {
      if (ev.type === 'status' && ev.run) {
        setActiveRun(ev.run)
        setRuns((prev) => [ev.run!, ...prev.filter((r) => r.id !== ev.run!.id)])
      } else if (ev.type === 'update' && ev.run) {
        setActiveRun((prev) => (prev && prev.id === ev.runId ? ev.run! : prev))
        setRuns((prev) => prev.map((r) => (r.id === ev.runId ? ev.run! : r)))
      } else if (ev.type === 'chunk' && ev.chunk) {
        setActiveRun((prev) => (prev && prev.id === ev.runId ? { ...prev, output: prev.output + ev.chunk } : prev))
        setRuns((prev) =>
          prev.map((r) => (r.id === ev.runId ? { ...r, output: r.output + ev.chunk } : r))
        )
      } else if (ev.type === 'done' && ev.run) {
        setActiveRun((prev) => (prev && prev.id === ev.runId ? ev.run! : prev))
        setRuns((prev) => {
          const exists = prev.some((r) => r.id === ev.runId)
          return exists ? prev.map((r) => (r.id === ev.runId ? ev.run! : r)) : prev
        })
        void refreshVaultData()
      }
    })
    return () => {
      unsubQueue()
      unsubSynced()
      unsubOverflow()
      unsubExt()
      unsubStream()
    }
  }, [refreshVaultData, showToast])

  const handleOpenPageDrawer = async (relPath: string) => {
    try {
      const detail = await window.api.readPage(relPath)
      setDrawerPage(detail)
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleRunHealth = async () => {
    setHealthRunning(true)
    try {
      const res = await window.api.runHealthCheck()
      setHealth(res)
      showToast(
        t('app.toast.healthDone', {
          broken: res.brokenLinks.maintainedBroken.length,
          errors: res.issues.length
        })
      )
    } catch (e: unknown) {
      showToast(t('app.toast.healthFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setHealthRunning(false)
    }
  }

  const handleDispatchOpenCode = useCallback(
    async (input: RunOpenCodeTaskInput, opts?: { openDrawer?: boolean }) => {
      try {
        const run = await window.api.runOpenCodeTask(input)
        setActiveRun((prev) => (prev && prev.id === run.id ? prev : run))
        if (opts?.openDrawer !== false) {
          setTaskDrawerOpen(true)
        }
      } catch (e: unknown) {
        showToast(e instanceof Error ? e.message : String(e))
      }
    },
    [showToast]
  )

  const handleDispatchOpenCodePrompt = useCallback(
    (title: string, prompt: string, opts?: { openDrawer?: boolean }) =>
      handleDispatchOpenCode({ templateId: 'custom', title, prompt, phase: 'report' }, opts),
    [handleDispatchOpenCode]
  )

  const handleDispatchTemplate = useCallback(
    async (templateId: string) => {
      try {
        const tpls = await window.api.listOpenCodeTemplates()
        const tpl = tpls.find((t) => t.id === templateId)
        if (!tpl) return
        const reportPrompt = tpl.builtin !== false ? tpl.prompt : wrapReportPrompt(tpl.prompt)
        await handleDispatchOpenCode({
          templateId: tpl.id,
          title: tpl.name,
          prompt: reportPrompt,
          phase: 'report'
        })
      } catch (e: unknown) {
        showToast(e instanceof Error ? e.message : String(e))
      }
    },
    [handleDispatchOpenCode, showToast]
  )

  const handleExecuteProposal = useCallback(
    async (
      sourceRun: OpenCodeRun,
      parsed: OpenCodeProposalReport,
      selection: OpenCodeExecuteSelection,
      opts?: { openDrawer?: boolean }
    ) => {
      const executePrompt = buildExecutePrompt(sourceRun, parsed, selection)
      await handleDispatchOpenCode(
        {
          templateId: `${sourceRun.templateId}:execute`,
          title: t('app.toast.executeTitle', { title: sourceRun.title }),
          prompt: executePrompt,
          phase: 'execute',
          sourceRunId: sourceRun.id,
          createBackupSnapshot: true
        },
        opts
      )
    },
    [handleDispatchOpenCode]
  )

  const handleRerunOpenCode = useCallback(
    async (run: OpenCodeRun, opts?: { openDrawer?: boolean }) => {
      const isExecute = run.phase === 'execute'
      await handleDispatchOpenCode(
        {
          templateId: run.templateId,
          title: run.title,
          prompt: run.prompt,
          phase: isExecute ? 'execute' : 'report',
          ...(isExecute ? { sourceRunId: run.sourceRunId, createBackupSnapshot: true } : {})
        },
        opts
      )
    },
    [handleDispatchOpenCode]
  )

  const handleSwitchWorkspace = useCallback(
    (id: string) => {
      if (editorDirty && !window.confirm(t('app.confirmSwitchWsUnsaved'))) {
        return
      }
      void window.api
        .switchWorkspace(id)
        .then((st) => {
          setSettings(st)
          resetVaultScopedUiState()
          void refreshVaultData()
        })
        .catch((e: unknown) => showToast(e instanceof Error ? e.message : String(e)))
    },
    [editorDirty, refreshVaultData, resetVaultScopedUiState, showToast]
  )
  const handleRollbackOpenCodeSnapshot = useCallback(
    async (snapshotId: string) => {
      try {
        const res = await window.api.restoreSnapshot(snapshotId)
        await refreshVaultData()
        const removedCount = res.removed?.length ?? 0
        showToast(
          removedCount > 0
            ? t('app.toast.rollbackWithRemoved', {
                restored: res.restored.length,
                removed: removedCount
              })
            : t('app.toast.rollbackOnlyRestored', { restored: res.restored.length })
        )
      } catch (e: unknown) {
        showToast(t('app.toast.rollbackFailed', { error: e instanceof Error ? e.message : String(e) }))
      }
    },
    [refreshVaultData, showToast]
  )

  const openEditorWithDirtyGuard = useCallback(
    (relPath: string) => {
      if (
        (activeTab === 'editor' || activeTab === 'raw') &&
        editorDirtyRef.current &&
        (activeTab !== 'editor' || relPath !== selectedEditorRel) &&
        !window.confirm(t('app.confirmOpenTargetUnsaved'))
      ) {
        return
      }
      if (activeTab === 'editor' || activeTab === 'raw') {
        handleEditorDirtyChange(false)
      }
      setSelectedEditorRel(relPath)
      if (activeTab !== 'editor') {
        setActiveTab('editor')
        if (settings && settings.lastActiveTab !== 'editor') {
          void window.api
            .updateSettings({ lastActiveTab: 'editor' })
            .then(setSettings)
            .catch(() => undefined)
        }
      }
    },
    [activeTab, selectedEditorRel, settings, handleEditorDirtyChange]
  )

  if (initError && !settings) {
    return (
      <I18nProvider language={language}>
        <div className="h-screen flex flex-col items-center justify-center gap-3 text-sm" style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-main)' }}>
          <div style={{ color: 'var(--accent-red)' }}>{t('app.initFailed', { error: initError })}</div>
          <button
            onClick={() => void refreshAll()}
            className="px-4 py-1.5 rounded-lg text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            {t('app.retryLoad')}
          </button>
        </div>
      </I18nProvider>
    )
  }

  if (!settings) {
    return (
      <I18nProvider language={language}>
        <div className="h-screen flex items-center justify-center text-sm" style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-muted)' }}>
          {t('app.initializing')}
        </div>
      </I18nProvider>
    )
  }

  const workspaceRuns = settings
    ? runs.filter((r) => !r.workspaceId || r.workspaceId === settings.activeWorkspaceId)
    : runs
  const workspaceActiveRun =
    activeRun && (!activeRun.workspaceId || activeRun.workspaceId === settings?.activeWorkspaceId)
      ? activeRun
      : workspaceRuns.find((r) => r.status === 'running') ?? null
  const globalRunningRun =
    activeRun?.status === 'running'
      ? activeRun
      : runs.find((r) => r.status === 'running') ?? null
  const isAnyRunActive = Boolean(globalRunningRun)
  const otherWorkspaceRunning =
    globalRunningRun &&
    globalRunningRun.workspaceId &&
    globalRunningRun.workspaceId !== settings.activeWorkspaceId
      ? {
          run: globalRunningRun,
          workspaceName:
            settings.workspaces.find((w) => w.id === globalRunningRun.workspaceId)?.name ?? t('app.otherWorkspace')
        }
      : null

  const healthIssueCount =
    (health?.brokenLinks.maintainedBroken.length ?? 0) +
    (health?.issues.length ?? 0) +
    (health?.orphans.length ?? 0)

  return (
    <I18nProvider language={language}>
      <Layout
        activeTab={activeTab}
        onSelectTab={navigateToTab}
        settings={settings}
        openCodeStatus={openCodeStatus}
        healthIssueCount={healthIssueCount}
        indexInSync={indexPreview?.inSync ?? true}
        pendingQueueCount={syncQueue.length}
        isAgentRunning={isAnyRunActive}
        onSwitchWorkspace={handleSwitchWorkspace}
        onOpenWorkspaceModal={() => setWorkspaceModalOpen(true)}
        onOpenBackupDrawer={() => setBackupDrawerOpen(true)}
        onOpenTaskDrawer={() => setTaskDrawerOpen(true)}
        onQuickHealthCheck={() => {
          navigateToTab('health')
          void handleRunHealth()
        }}
      >
        <Suspense fallback={<PageLoadingFallback />}>
          {activeTab === 'dashboard' && (
            <DashboardPage
              overview={overview}
              health={health}
              indexPreview={indexPreview}
              syncQueue={syncQueue}
              onNavigate={navigateToTab}
              onOpenPageDrawer={(rel) => void handleOpenPageDrawer(rel)}
              onRunHealth={() => {
                navigateToTab('health')
                void handleRunHealth()
              }}
              onFlushSyncQueue={() =>
                void window.api
                  .flushSyncQueue()
                  .then(() => void refreshVaultData())
                  .catch((e: unknown) => showToast(e instanceof Error ? e.message : String(e)))
              }
              onRunOpenCodeTemplate={(id) => void handleDispatchTemplate(id)}
              onRefreshAll={refreshVaultData}
              onToast={showToast}
            />
          )}

          {activeTab === 'editor' && (
            <WikiEditorPage
              key={settings.activeWorkspaceId ?? 'none'}
              pages={pages}
              selectedRelPath={selectedEditorRel}
              isDark={isDark}
              defaultEditorMode={settings.defaultEditorMode}
              externalChangeTick={externalChange}
              onSelectPage={setSelectedEditorRel}
              onSaved={refreshVaultData}
              onDirtyChange={handleEditorDirtyChange}
              onDispatchOpenCodePrompt={(title, prompt) => void handleDispatchOpenCodePrompt(title, prompt)}
              onToast={showToast}
            />
          )}

          {activeTab === 'raw' && (
            <RawManagerPage
              key={settings.activeWorkspaceId ?? 'none'}
              isDark={isDark}
              defaultEditorMode={settings.defaultEditorMode}
              syncMode={settings.syncMode}
              syncQueue={syncQueue}
              lastSyncResult={lastSyncResult}
              onToggleSyncMode={(syncMode: SyncMode) =>
                void window.api
                  .updateSettings({ syncMode })
                  .then(setSettings)
                  .catch((e: unknown) => showToast(e instanceof Error ? e.message : String(e)))
              }
              onOpenWikiPage={(rel) => openEditorWithDirtyGuard(rel)}
              onDispatchOpenCodePrompt={(title, prompt) => void handleDispatchOpenCodePrompt(title, prompt)}
              onRefreshGlobal={refreshVaultData}
              onDirtyChange={handleEditorDirtyChange}
              onToast={showToast}
            />
          )}

          {activeTab === 'health' && (
            <HealthCenterPage
              health={health}
              running={healthRunning}
              onRunHealth={handleRunHealth}
              onOpenPageDrawer={(rel) => void handleOpenPageDrawer(rel)}
              onArchivePage={async (rel) => {
                try {
                  await window.api.archivePage(rel)
                  await refreshVaultData()
                  showToast(t('app.toast.archived', { rel }))
                } catch (e: unknown) {
                  showToast(e instanceof Error ? e.message : String(e))
                }
              }}
              onDispatchOpenCodePrompt={(title, prompt) => void handleDispatchOpenCodePrompt(title, prompt)}
              onRunOpenCodeTemplate={(id) => void handleDispatchTemplate(id)}
            />
          )}

          {activeTab === 'index' && (
            <IndexSyncPage
              preview={indexPreview}
              onRefresh={async () => {
                try {
                  setIndexPreview(await window.api.previewIndexSync())
                } catch (e: unknown) {
                  showToast(e instanceof Error ? e.message : String(e))
                }
              }}
              onApply={async () => {
                try {
                  const res = await window.api.applyIndexSync()
                  setIndexPreview(res.preview)
                  setHealth(res.health)
                  await refreshVaultData()
                  showToast(t('app.toast.indexSynced'))
                } catch (e: unknown) {
                  showToast(e instanceof Error ? e.message : String(e))
                }
              }}
            />
          )}

          {activeTab === 'logs' && (
            <LogPage
              workspaceKey={settings.activeWorkspaceId ?? ''}
              pages={pages}
              externalEditor={settings.externalEditor}
              onOpenPageDrawer={(rel) => void handleOpenPageDrawer(rel)}
              onLogUpdated={refreshVaultData}
              onToast={showToast}
            />
          )}

          {activeTab === 'opencode' && (
            <OpenCodePage
              status={openCodeStatus}
              runs={workspaceRuns}
              activeRun={workspaceActiveRun}
              isAnyRunActive={isAnyRunActive}
              otherWorkspaceRunning={otherWorkspaceRunning}
              pages={pages}
              onRunTask={(input) => handleDispatchOpenCode(input, { openDrawer: false })}
              onRerun={(run) => handleRerunOpenCode(run, { openDrawer: false })}
              onExecuteProposal={(sourceRun, parsed, selection) =>
                handleExecuteProposal(sourceRun, parsed, selection, { openDrawer: false })
              }
              onRollbackSnapshot={handleRollbackOpenCodeSnapshot}
              onCancelRun={async (id) => {
                await window.api.cancelOpenCodeRun(id)
              }}
              onSwitchToRunningWorkspace={(wsId) => handleSwitchWorkspace(wsId)}
              onClearRuns={async () => {
                const nextRuns = await window.api.clearOpenCodeRuns()
                setRuns(nextRuns)
                setActiveRun(nextRuns.find((r) => r.status === 'running') ?? null)
                showToast(t('app.toast.clearedAiRuns'))
              }}
              onOpenPageDrawer={(rel) => void handleOpenPageDrawer(rel)}
              onOpenInEditor={(rel) => openEditorWithDirtyGuard(rel)}
              onOpenSettings={() => {
                setSettingsSection('opencode')
                setActiveTab('settings')
              }}
              onToast={showToast}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPage
              settings={settings}
              openCodeStatus={openCodeStatus}
              initialSection={settingsSection}
              onUpdateSettings={async (patch, silent) => {
                const st = await window.api.updateSettings(patch)
                setSettings(st)
                if (patch.language !== undefined && st.activeWorkspaceId) {
                  void refreshVaultData()
                }
                if (!silent) showToast(translate(st.language, 'app.toast.settingsSaved'))
              }}
              onResetPreferences={async () => {
                const st = await window.api.resetPreferences()
                setSettings(st)
                if (st.activeWorkspaceId) {
                  void refreshVaultData()
                }
                showToast(translate(st.language, 'app.toast.prefsReset'))
              }}
              onSwitchWorkspace={async (id) => {
                const st = await window.api.switchWorkspace(id)
                setSettings(st)
                resetVaultScopedUiState()
                await refreshVaultData()
                showToast(t('app.toast.wsSwitched'))
              }}
              onRenameWorkspace={async (id, name) => {
                const st = await window.api.renameWorkspace(id, name)
                setSettings(st)
                showToast(t('app.toast.wsRenamed'))
              }}
              onRemoveWorkspace={async (id) => {
                const st = await window.api.removeWorkspace(id)
                setSettings(st)
                resetVaultScopedUiState()
                await refreshVaultData()
                showToast(t('app.toast.wsRemoved'))
              }}
              onOpenWorkspaceModal={() => setWorkspaceModalOpen(true)}
              onRefreshOpenCodeStatus={async () =>
                setOpenCodeStatus(await window.api.getOpenCodeStatus())
              }
              onClearOpenCodeRuns={async () => {
                const nextRuns = await window.api.clearOpenCodeRuns()
                setRuns(nextRuns)
                setActiveRun(nextRuns.find((r) => r.status === 'running') ?? null)
                showToast(t('app.toast.clearedOcRuns'))
              }}
              onTrashEmptied={refreshVaultData}
              onToast={showToast}
            />
          )}
        </Suspense>
      </Layout>

      {workspaceModalOpen && (
        <Suspense fallback={null}>
          <WorkspaceModal
            open={workspaceModalOpen}
            onClose={() => setWorkspaceModalOpen(false)}
            onImport={async (dirPath) => {
              const res = await window.api.importWorkspace(dirPath)
              setSettings(res.settings)
              resetVaultScopedUiState()
              await refreshVaultData()
              showToast(t('app.toast.wsImported', { name: res.workspace.name }))
            }}
            onCreate={async (input) => {
              const res = await window.api.createWorkspace(input)
              setSettings(res.settings)
              resetVaultScopedUiState()
              await refreshVaultData()
              showToast(t('app.toast.wsCreated', { name: res.workspace.name }))
            }}
          />
        </Suspense>
      )}

      {drawerPage && (
        <Suspense fallback={null}>
          <PageDetailDrawer
            page={drawerPage}
            externalEditor={settings.externalEditor}
            onClose={() => setDrawerPage(null)}
            onOpenInEditor={(relPath) => {
              setDrawerPage(null)
              openEditorWithDirtyGuard(relPath)
            }}
            onArchive={async (relPath) => {
              const updated = await window.api.archivePage(relPath)
              setDrawerPage(updated)
              await refreshVaultData()
              showToast(t('app.toast.markedArchived', { name: updated.name }))
            }}
            onSendToOpenCode={(p) => {
              setDrawerPage(null)
              void handleDispatchOpenCodePrompt(
                t('app.refineTitle', { name: p.name }),
                wrapReportPrompt(
                  `检查 ${p.relPath} 的结构、正文表达、置信度标注与双向链接，提出精简的改进建议。`
                )
              )
            }}
            onJumpToPage={(relPath) => void handleOpenPageDrawer(relPath)}
          />
        </Suspense>
      )}

      {taskDrawerOpen && (
        <Suspense fallback={null}>
          <TaskProgressDrawer
            open={taskDrawerOpen}
            run={workspaceActiveRun ?? workspaceRuns[0] ?? null}
            runs={workspaceRuns}
            pages={pages}
            isAnotherRunning={isAnyRunActive}
            otherWorkspaceRunning={otherWorkspaceRunning}
            onClose={() => setTaskDrawerOpen(false)}
            onCancel={(id) => void window.api.cancelOpenCodeRun(id)}
            onRerun={(run) => void handleRerunOpenCode(run, { openDrawer: true })}
            onSwitchToRunningWorkspace={(wsId) => {
              setTaskDrawerOpen(false)
              handleSwitchWorkspace(wsId)
            }}
            onExecuteProposal={(sourceRun, parsed, selection) =>
              handleExecuteProposal(sourceRun, parsed, selection, { openDrawer: true })
            }
            onRollbackSnapshot={handleRollbackOpenCodeSnapshot}
            onOpenFullView={() => navigateToTab('opencode')}
            onOpenPageDrawer={(rel) => void handleOpenPageDrawer(rel)}
            onOpenInEditor={(rel) => openEditorWithDirtyGuard(rel)}
            onOpenSettings={() => {
              setSettingsSection('opencode')
              navigateToTab('settings')
            }}
            onToast={showToast}
          />
        </Suspense>
      )}

      {backupDrawerOpen && (
        <Suspense fallback={null}>
          <BackupDrawer
            open={backupDrawerOpen}
            onClose={() => setBackupDrawerOpen(false)}
            onRestored={async (msg) => {
              await refreshVaultData()
              showToast(msg)
            }}
          />
        </Suspense>
      )}

      {toast && (
        <div
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl text-xs font-medium text-white shadow-xl"
          style={{ backgroundColor: '#18181B', border: '1px solid #3F3F46' }}
        >
          {toast}
        </div>
      )}
    </I18nProvider>
  )
}
