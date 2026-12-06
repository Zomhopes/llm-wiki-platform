import React, { useEffect, useRef, useState } from 'react'
import type {
  AppLanguage,
  AppSettings,
  DefaultEditorMode,
  ExternalEditorApp,
  OpenCodeStatus,
  StartupTabMode,
  ThemeMode,
  TrashItem
} from '@shared/types'
import { SUPPORTED_LANGUAGES } from '@shared/i18n'
import {
  AlertTriangle,
  Bot,
  Check,
  Database,
  Download,
  FileEdit,
  FolderGit2,
  FolderOpen,
  Globe,
  Hammer,
  Monitor,
  Moon,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import { OpenCodeProvidersSection } from '../components/OpenCodeProvidersSection'

export type SettingsSection = 'general' | 'workspace' | 'editor' | 'opencode' | 'safety'

interface SettingsPageProps {
  settings: AppSettings
  openCodeStatus: OpenCodeStatus | null
  initialSection?: SettingsSection
  onSectionChange?: (section: SettingsSection) => void
  onUpdateSettings: (patch: Partial<AppSettings>, silent?: boolean) => Promise<void>
  onResetPreferences: () => Promise<void>
  onSwitchWorkspace: (workspaceId: string) => Promise<void>
  onRenameWorkspace: (workspaceId: string, name: string) => Promise<void>
  onRemoveWorkspace: (workspaceId: string) => Promise<void>
  onOpenWorkspaceModal: () => void
  onChooseOpenCodeSource: () => Promise<void>
  onRefreshOpenCodeStatus: () => Promise<void>
  onClearOpenCodeRuns: () => Promise<void>
  onTrashEmptied: () => Promise<void>
  onToast: (msg: string) => void
}

const DEFAULT_IGNORED_DIRS = ['c/linux', 'c/xv6-riscv', '.git', 'node_modules']

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  openCodeStatus,
  initialSection = 'general',
  onSectionChange,
  onUpdateSettings,
  onResetPreferences,
  onSwitchWorkspace,
  onRenameWorkspace,
  onRemoveWorkspace,
  onOpenWorkspaceModal,
  onChooseOpenCodeSource,
  onRefreshOpenCodeStatus,
  onClearOpenCodeRuns,
  onTrashEmptied,
  onToast
}) => {
  const { t } = useI18n()
  const [section, setSection] = useState<SettingsSection>(initialSection)
  const [editingWsId, setEditingWsId] = useState<string | null>(null)
  const [editingWsName, setEditingWsName] = useState('')
  const [newIgnoreDir, setNewIgnoreDir] = useState('')
  const [overflowInput, setOverflowInput] = useState(String(settings.syncOverflowThreshold))

  const [updatingOc, setUpdatingOc] = useState(false)
  const [rebuildingOc, setRebuildingOc] = useState(false)
  const [confirmResetPrefs, setConfirmResetPrefs] = useState(false)
  const [confirmClearRuns, setConfirmClearRuns] = useState(false)

  // 3-step empty trash confirmation modal state
  const [trashItems, setTrashItems] = useState<TrashItem[]>([])
  const [trashModalStep, setTrashModalStep] = useState<0 | 1 | 2 | 3>(0)
  const [trashConfirmPhrase, setTrashConfirmPhrase] = useState('')
  const trashSeqRef = useRef(0)
  const emptyingTrashRef = useRef(false)
  const [emptyingTrash, setEmptyingTrash] = useState(false)

  useEffect(() => {
    setSection(initialSection)
  }, [initialSection])

  useEffect(() => {
    setOverflowInput(String(settings.syncOverflowThreshold))
  }, [settings.syncOverflowThreshold])

  useEffect(() => {
    setTrashItems([])
    setTrashModalStep(0)
    setTrashConfirmPhrase('')
    if (section === 'safety' && settings.activeWorkspaceId) {
      const seq = ++trashSeqRef.current
      void window.api.listTrash().then((items) => {
        if (seq === trashSeqRef.current) setTrashItems(items)
      }).catch(() => {
        if (seq === trashSeqRef.current) setTrashItems([])
      })
    }
    return () => { ++trashSeqRef.current }
  }, [section, settings.activeWorkspaceId])

  const navItems: { id: SettingsSection; label: string; desc: string; icon: React.ReactNode }[] = [
    { id: 'general', label: t('settings.nav.general'), desc: t('settings.nav.generalDesc'), icon: <Settings className="w-4 h-4" /> },
    { id: 'workspace', label: t('settings.nav.workspace'), desc: t('settings.nav.workspaceDesc'), icon: <FolderGit2 className="w-4 h-4" /> },
    { id: 'editor', label: t('settings.nav.editor'), desc: t('settings.nav.editorDesc'), icon: <FileEdit className="w-4 h-4" /> },
    { id: 'opencode', label: t('settings.nav.opencode'), desc: t('settings.nav.opencodeDesc'), icon: <Bot className="w-4 h-4" /> },
    { id: 'safety', label: t('settings.nav.safety'), desc: t('settings.nav.safetyDesc'), icon: <Database className="w-4 h-4" /> }
  ]

  const handleAddIgnoredDir = () => {
    const clean = newIgnoreDir.trim().replace(/^raw\//, '').replace(/\/+$/, '')
    if (!clean) return
    if (!settings.ignoredRawDirs.includes(clean)) {
      void onUpdateSettings({ ignoredRawDirs: [...settings.ignoredRawDirs, clean] })
    }
    setNewIgnoreDir('')
  }

  const handleRemoveIgnoredDir = (dir: string) => {
    void onUpdateSettings({
      ignoredRawDirs: settings.ignoredRawDirs.filter((d) => d !== dir)
    })
  }

  const handleCheckUpdate = async () => {
    setUpdatingOc(true)
    try {
      const info = await window.api.checkOpenCodeUpdate()
      if (!info.hasUpdate || !info.assetUrl) {
        onToast(
          t('settings.opencode.upToDate', {
            current: info.currentVersion ?? t('common.unknown'),
            latest: info.latestVersion ?? t('common.unknown')
          })
        )
        return
      }
      onToast(t('settings.opencode.downloadingUpdate', { version: info.latestVersion ?? '' }))
      const st = await window.api.installOpenCodeUpdate(info.assetUrl)
      await onRefreshOpenCodeStatus()
      onToast(t('settings.opencode.updatedToast', { version: st.version ?? '' }))
    } catch (e: unknown) {
      onToast(t('settings.opencode.updateFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setUpdatingOc(false)
    }
  }

  const handleRebuild = async () => {
    setRebuildingOc(true)
    onToast(t('settings.opencode.rebuildingToast'))
    try {
      const st = await window.api.rebuildOpenCodeFromSource()
      await onRefreshOpenCodeStatus()
      onToast(t('settings.opencode.rebuildSuccess', { version: st.version ?? '' }))
    } catch (e: unknown) {
      onToast(t('settings.opencode.rebuildFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setRebuildingOc(false)
    }
  }

  const openTrashConfirmFlow = async () => {
    const seq = ++trashSeqRef.current
    try {
      const items = await window.api.listTrash()
      if (seq !== trashSeqRef.current) return
      setTrashItems(items)
      if (items.length === 0) {
        onToast(t('settings.safety.trashEmptyToast'))
        return
      }
      setTrashConfirmPhrase('')
      setTrashModalStep(1)
    } catch (e: unknown) {
      if (seq === trashSeqRef.current) onToast(t('settings.safety.readTrashFailed', { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  const handleExecuteEmptyTrash = async () => {
    if (!settings.activeWorkspaceId || emptyingTrashRef.current) return
    emptyingTrashRef.current = true
    const seq = ++trashSeqRef.current
    setEmptyingTrash(true)
    try {
      const res = await window.api.emptyTrash(settings.activeWorkspaceId)
      if (seq !== trashSeqRef.current) return
      setTrashItems([])
      setTrashModalStep(0)
      setTrashConfirmPhrase('')
      await onTrashEmptied()
      onToast(
        t('settings.safety.emptiedToast', {
          count: res.removedCount,
          kb: (res.freedBytes / 1024).toFixed(1)
        })
      )
    } catch (e: unknown) {
      onToast(t('settings.safety.emptyFailed', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      emptyingTrashRef.current = false
      setEmptyingTrash(false)
    }
  }

  const totalTrashKB = (trashItems.reduce((acc, item) => acc + item.size, 0) / 1024).toFixed(1)
  const expectedTrashPhrase = t('settings.safety.trashConfirmPhrase')

  return (
    <div className="max-w-[1220px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left section nav */}
      <aside className="lg:col-span-3 space-y-1.5">
        <div
          className="rounded-xl p-2 border space-y-1"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
        >
          {navItems.map((item) => {
            const active = section === item.id
            return (
              <button
                key={item.id}
                onClick={() => {
                  setSection(item.id)
                  onSectionChange?.(item.id)
                }}
                className="w-full text-left px-3 py-2.5 rounded-lg flex items-start gap-2.5 transition"
                style={{
                  backgroundColor: active ? 'var(--accent-blue-soft)' : 'transparent',
                  color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                }}
              >
                <span className="mt-0.5 shrink-0">{item.icon}</span>
                <span className="min-w-0">
                  <div className="text-xs font-semibold truncate">{item.label}</div>
                  <div
                    className="text-[11px] truncate mt-0.5"
                    style={{ color: active ? 'var(--accent-blue)' : 'var(--text-faint)' }}
                  >
                    {item.desc}
                  </div>
                </span>
              </button>
            )
          })}
        </div>
        <div className="px-2 text-[11px] mono" style={{ color: 'var(--text-faint)' }}>
          {t('settings.shortcutHint')}
        </div>
      </aside>

      {/* Right section content */}
      <div className="lg:col-span-9 space-y-5">
        {section === 'general' && (
          <div
            className="rounded-xl p-5 border space-y-5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div>
              <h2 className="text-[15px] font-semibold">{t('settings.general.title')}</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('settings.general.subtitle')}
              </p>
            </div>

            {/* Language */}
            <div className="space-y-2">
              <div className="text-xs font-medium flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
                <span>{t('settings.general.languageLabel')}</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 max-w-[320px]">
                {SUPPORTED_LANGUAGES.map((opt) => {
                  const active = settings.language === opt.id
                  return (
                    <button
                      key={opt.id}
                      onClick={() => void onUpdateSettings({ language: opt.id as AppLanguage })}
                      className="px-3 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 transition"
                      style={{
                        borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                        color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                      }}
                    >
                      {active && <Check className="w-3.5 h-3.5" />}
                      {opt.nativeLabel}
                    </button>
                  )
                })}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                {t('settings.general.languageHint')}
              </div>
            </div>

            {/* Theme */}
            <div className="space-y-2">
              <div className="text-xs font-medium">{t('settings.general.themeLabel')}</div>
              <div className="grid grid-cols-3 gap-2.5 max-w-[420px]">
                {(
                  [
                    { id: 'light', label: t('settings.general.themeLight'), icon: <Sun className="w-4 h-4" /> },
                    { id: 'dark', label: t('settings.general.themeDark'), icon: <Moon className="w-4 h-4" /> },
                    { id: 'system', label: t('settings.general.themeSystem'), icon: <Monitor className="w-4 h-4" /> }
                  ] as { id: ThemeMode; label: string; icon: React.ReactNode }[]
                ).map((themeOpt) => {
                  const active = settings.theme === themeOpt.id
                  return (
                    <button
                      key={themeOpt.id}
                      onClick={() => void onUpdateSettings({ theme: themeOpt.id })}
                      className="px-3 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 transition"
                      style={{
                        borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                        color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                      }}
                    >
                      {themeOpt.icon}
                      {themeOpt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Startup Page */}
            <div className="space-y-2">
              <div className="text-xs font-medium">{t('settings.general.startupLabel')}</div>
              <div className="grid grid-cols-3 gap-2.5 max-w-[480px]">
                {(
                  [
                    { id: 'dashboard', label: t('settings.general.startupDashboard') },
                    { id: 'editor', label: t('settings.general.startupEditor') },
                    { id: 'last', label: t('settings.general.startupLast') }
                  ] as { id: StartupTabMode; label: string }[]
                ).map((opt) => {
                  const active = settings.defaultStartupTab === opt.id
                  return (
                    <button
                      key={opt.id}
                      onClick={() => void onUpdateSettings({ defaultStartupTab: opt.id })}
                      className="px-3 py-2 rounded-lg border text-xs font-medium transition"
                      style={{
                        borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                        color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                      }}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Toggles */}
            <div className="space-y-3 pt-2 border-t text-xs" style={{ borderColor: 'var(--border-main)' }}>
              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">{t('settings.general.closeToTrayTitle')}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                    {t('settings.general.closeToTrayDesc')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.closeToTray}
                  onChange={(e) => void onUpdateSettings({ closeToTray: e.target.checked })}
                />
              </label>

              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">{t('settings.general.launchAtLoginTitle')}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                    {t('settings.general.launchAtLoginDesc')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.launchAtLogin}
                  onChange={(e) => void onUpdateSettings({ launchAtLogin: e.target.checked })}
                />
              </label>

              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">{t('settings.general.notificationsTitle')}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                    {t('settings.general.notificationsDesc')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.enableNotifications}
                  onChange={(e) => void onUpdateSettings({ enableNotifications: e.target.checked })}
                />
              </label>
            </div>

            {/* Reset prefs */}
            <div className="pt-3 border-t flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-main)' }}>
              <div className="text-xs">
                <div className="font-medium">{t('settings.general.resetTitle')}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                  {t('settings.general.resetDesc')}
                </div>
              </div>
              {confirmResetPrefs ? (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    onClick={() => {
                      setConfirmResetPrefs(false)
                      void onResetPreferences()
                    }}
                    className="px-3 py-1.5 rounded-lg text-white font-medium"
                    style={{ backgroundColor: 'var(--accent-amber)' }}
                  >
                    {t('settings.general.confirmReset')}
                  </button>
                  <button
                    onClick={() => setConfirmResetPrefs(false)}
                    className="px-2.5 py-1.5 rounded-lg border"
                    style={{ borderColor: 'var(--border-main)' }}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmResetPrefs(true)}
                  className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 hover:opacity-85"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <RotateCcw className="w-3.5 h-3.5" /> {t('settings.general.resetBtn')}
                </button>
              )}
            </div>
          </div>
        )}

        {section === 'workspace' && (
          <div
            className="rounded-xl p-5 border space-y-5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div>
              <h2 className="text-[15px] font-semibold">{t('settings.workspace.title')}</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('settings.workspace.subtitle')}
              </p>
            </div>

            {/* Workspace List */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium">{t('settings.workspace.listLabel')}</div>
                <button
                  onClick={onOpenWorkspaceModal}
                  className="px-2.5 py-1 rounded-lg border text-xs font-medium flex items-center gap-1"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <Plus className="w-3.5 h-3.5" /> {t('settings.workspace.newOrImport')}
                </button>
              </div>
              <div className="space-y-2">
                {settings.workspaces.map((ws) => {
                  const isActive = ws.id === settings.activeWorkspaceId
                  const isEditing = editingWsId === ws.id
                  return (
                    <div
                      key={ws.id}
                      className="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs"
                      style={{
                        borderColor: isActive ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: isActive ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)'
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              value={editingWsName}
                              onChange={(e) => setEditingWsName(e.target.value)}
                              className="px-2 py-1 rounded border text-xs"
                              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
                            />
                            <button
                              onClick={() => {
                                if (!editingWsName.trim()) {
                                  onToast(t('settings.workspace.nameEmpty'))
                                  return
                                }
                                void onRenameWorkspace(ws.id, editingWsName)
                                  .then(() => setEditingWsId(null))
                                  .catch((e: unknown) => onToast(e instanceof Error ? e.message : String(e)))
                              }}
                              className="px-2 py-1 rounded text-white text-[11px]"
                              style={{ backgroundColor: 'var(--accent-blue)' }}
                            >
                              {t('common.save')}
                            </button>
                            <button
                              onClick={() => setEditingWsId(null)}
                              className="px-2 py-1 rounded border text-[11px]"
                              style={{ borderColor: 'var(--border-main)' }}
                            >
                              {t('common.cancel')}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">{ws.name}</span>
                            {isActive && (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                                style={{ backgroundColor: 'var(--accent-blue)', color: '#fff' }}
                              >
                                {t('settings.workspace.activeBadge')}
                              </span>
                            )}
                            {!ws.exists && (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded"
                                style={{ backgroundColor: 'var(--accent-red-soft)', color: 'var(--accent-red)' }}
                              >
                                {t('settings.workspace.missingBadge')}
                              </span>
                            )}
                          </div>
                        )}
                        <div className="mono text-[11px] truncate mt-0.5" style={{ color: 'var(--text-faint)' }}>
                          {ws.path}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isActive && (
                          <button
                            onClick={() => void onSwitchWorkspace(ws.id)}
                            className="px-2.5 py-1 rounded-lg border font-medium"
                            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
                          >
                            {t('settings.workspace.switchBtn')}
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setEditingWsId(ws.id)
                            setEditingWsName(ws.name)
                          }}
                          title={t('settings.workspace.renameTitle')}
                          className="p-1.5 rounded-lg border"
                          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void window.api.openInFinder()}
                          title={t('settings.workspace.finderTitle')}
                          disabled={!isActive}
                          className="p-1.5 rounded-lg border disabled:opacity-40"
                          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void onRemoveWorkspace(ws.id)}
                          title={t('settings.workspace.removeTitle')}
                          className="p-1.5 rounded-lg border"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-main)',
                            color: 'var(--accent-red)'
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Sync Mode & Debounce & Threshold */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t text-xs" style={{ borderColor: 'var(--border-main)' }}>
              <div className="space-y-2">
                <div className="font-medium">{t('settings.workspace.syncModeLabel')}</div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'auto', label: t('settings.workspace.syncAuto') },
                      { id: 'queue', label: t('settings.workspace.syncQueue') }
                    ] as const
                  ).map((m) => {
                    const active = settings.syncMode === m.id
                    return (
                      <button
                        key={m.id}
                        onClick={() => void onUpdateSettings({ syncMode: m.id })}
                        className="py-2 rounded-lg border font-medium"
                        style={{
                          borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                          backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                          color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                        }}
                      >
                        {m.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-medium">{t('settings.workspace.debounceLabel')}</div>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { ms: 2000, label: t('settings.workspace.sec2') },
                    { ms: 5000, label: t('settings.workspace.sec5') },
                    { ms: 10000, label: t('settings.workspace.sec10') },
                    { ms: 30000, label: t('settings.workspace.sec30') }
                  ].map((d) => {
                    const active = settings.rawDebounceMs === d.ms
                    return (
                      <button
                        key={d.ms}
                        onClick={() => void onUpdateSettings({ rawDebounceMs: d.ms })}
                        className="py-2 rounded-lg border font-medium"
                        style={{
                          borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                          backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                          color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                        }}
                      >
                        {d.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block font-medium">{t('settings.workspace.overflowLabel')}</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={overflowInput}
                    onChange={(e) => setOverflowInput(e.target.value)}
                    onBlur={() => {
                      const val = Math.max(1, Math.min(500, Number(overflowInput) || 20))
                      setOverflowInput(String(val))
                      if (val !== settings.syncOverflowThreshold) {
                        void onUpdateSettings({ syncOverflowThreshold: val })
                      }
                    }}
                    className="w-28 px-2.5 py-1.5 rounded-lg border mono"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                  />
                  <span className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                    {t('settings.workspace.overflowHint')}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-medium">{t('settings.workspace.externalEditorLabel')}</div>
                <div className="grid grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'obsidian', label: 'Obsidian' },
                      { id: 'vscode', label: 'VS Code' },
                      { id: 'cursor', label: 'Cursor' },
                      { id: 'typora', label: 'Typora' }
                    ] as { id: ExternalEditorApp; label: string }[]
                  ).map((ed) => {
                    const active = settings.externalEditor === ed.id
                    return (
                      <button
                        key={ed.id}
                        onClick={() => void onUpdateSettings({ externalEditor: ed.id })}
                        className="py-2 rounded-lg border font-medium"
                        style={{
                          borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                          backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                          color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                        }}
                      >
                        {ed.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {/* Ignored Raw Dirs */}
            <div className="space-y-2.5 pt-3 border-t text-xs" style={{ borderColor: 'var(--border-main)' }}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium">{t('settings.workspace.ignoredDirsTitle')}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                    {t('settings.workspace.ignoredDirsDesc')}
                  </div>
                </div>
                <button
                  onClick={() => void onUpdateSettings({ ignoredRawDirs: DEFAULT_IGNORED_DIRS })}
                  className="text-[11px] hover:underline"
                  style={{ color: 'var(--accent-blue)' }}
                >
                  {t('settings.workspace.restoreDefaultDirs')}
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {settings.ignoredRawDirs.map((dir) => (
                  <span
                    key={dir}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border mono text-[11px]"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                  >
                    {dir}
                    <button
                      onClick={() => handleRemoveIgnoredDir(dir)}
                      className="hover:opacity-70"
                      style={{ color: 'var(--text-faint)' }}
                      title={t('common.remove')}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex gap-2 max-w-[420px]">
                <input
                  value={newIgnoreDir}
                  onChange={(e) => setNewIgnoreDir(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleAddIgnoredDir()
                    }
                  }}
                  placeholder={t('settings.workspace.ignorePlaceholder')}
                  className="flex-1 px-2.5 py-1.5 rounded-lg border mono"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                />
                <button
                  onClick={handleAddIgnoredDir}
                  className="px-3 py-1.5 rounded-lg text-white font-medium"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  {t('common.add')}
                </button>
              </div>
            </div>
          </div>
        )}

        {section === 'editor' && (
          <div
            className="rounded-xl p-5 border space-y-4"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div>
              <h2 className="text-[15px] font-semibold">{t('settings.editor.title')}</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('settings.editor.subtitle')}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-[560px]">
              {(
                [
                  {
                    id: 'crepe',
                    title: t('settings.editor.crepeTitle'),
                    desc: t('settings.editor.crepeDesc')
                  },
                  {
                    id: 'source',
                    title: t('settings.editor.sourceTitle'),
                    desc: t('settings.editor.sourceDesc')
                  }
                ] as { id: DefaultEditorMode; title: string; desc: string }[]
              ).map((mode) => {
                const active = settings.defaultEditorMode === mode.id
                return (
                  <button
                    key={mode.id}
                    onClick={() => void onUpdateSettings({ defaultEditorMode: mode.id })}
                    className="p-3.5 rounded-xl border text-left space-y-1 transition"
                    style={{
                      borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                      backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)'
                    }}
                  >
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span>{mode.title}</span>
                      {active && <Check className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />}
                    </div>
                    <div className="text-[11px] leading-5" style={{ color: 'var(--text-muted)' }}>
                      {mode.desc}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {section === 'opencode' && (
          <div className="space-y-5">
            {/* Engine Status & Update & Source Rebuild */}
            <div
              className="rounded-xl p-5 border space-y-4"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: openCodeStatus?.installed
                        ? 'var(--accent-green)'
                        : 'var(--accent-red)'
                    }}
                  />
                  <div>
                    <div className="font-semibold text-[14px] flex items-center gap-2">
                      <span>{t('settings.opencode.engineTitle')}</span>
                      <span
                        className="mono text-xs px-2 py-0.5 rounded"
                        style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                      >
                        {openCodeStatus?.version ?? t('settings.opencode.notInstalled')} ·{' '}
                        {openCodeStatus?.source === 'userData'
                          ? t('settings.opencode.sourceHotfix')
                          : openCodeStatus?.source === 'bundled'
                            ? t('settings.opencode.sourceBundled')
                            : t('settings.opencode.sourceMissing')}
                      </span>
                    </div>
                    <div
                      className="text-[11px] mono mt-0.5 truncate max-w-[620px]"
                      style={{ color: 'var(--text-faint)' }}
                    >
                      {t('settings.opencode.pathsLine', {
                        bin: openCodeStatus?.binaryPath ?? t('common.none'),
                        cfg: openCodeStatus?.configPath ?? ''
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    disabled={updatingOc}
                    onClick={() => void handleCheckUpdate()}
                    className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1 disabled:opacity-60"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <Download className="w-3.5 h-3.5" /> {updatingOc ? t('settings.opencode.updatingBtn') : t('settings.opencode.checkUpdateBtn')}
                  </button>
                  <button
                    disabled={rebuildingOc}
                    onClick={() => void handleRebuild()}
                    className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1 disabled:opacity-60"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <Hammer className="w-3.5 h-3.5" /> {rebuildingOc ? t('settings.opencode.rebuildingBtn') : t('settings.opencode.rebuildBtn')}
                  </button>
                </div>
              </div>

              <div className="pt-3 border-t text-xs" style={{ borderColor: 'var(--border-main)' }}>
                <label className="block mb-1 font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.opencode.sourcePathLabel')}
                </label>
                <div className="flex gap-2">
                  <input
                    value={settings.opencodeSourcePath}
                    readOnly
                    className="flex-1 px-2.5 py-1.5 rounded-lg border mono"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                  />
                  <button
                    onClick={() => void onChooseOpenCodeSource()}
                    className="px-3 py-1.5 rounded-lg border font-medium"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                  >
                    {t('settings.opencode.pickDirBtn')}
                  </button>
                </div>
              </div>
            </div>

            {/* Providers & Model Detection */}
            <div
              className="rounded-xl p-5 border space-y-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
            >
              <div>
                <h3 className="text-[14px] font-semibold">{t('settings.opencode.providersTitle')}</h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {t('settings.opencode.providersSubtitle')}
                </p>
              </div>
              <OpenCodeProvidersSection
                onConfigChanged={() => void onRefreshOpenCodeStatus()}
                onToast={onToast}
              />
            </div>
          </div>
        )}

        {section === 'safety' && (
          <div
            className="rounded-xl p-5 border space-y-5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div>
              <h2 className="text-[15px] font-semibold">{t('settings.safety.title')}</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {t('settings.safety.subtitle')}
              </p>
            </div>

            {/* Snapshot limit */}
            <div className="space-y-2">
              <div className="text-xs font-medium">{t('settings.safety.snapshotLimitTitle')}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                {t('settings.safety.snapshotLimitDesc')}
              </div>
              <div className="grid grid-cols-4 gap-2.5 max-w-[460px]">
                {[
                  { limit: 20, label: t('settings.safety.limit20') },
                  { limit: 50, label: t('settings.safety.limit50') },
                  { limit: 100, label: t('settings.safety.limit100') },
                  { limit: 0, label: t('settings.safety.limit0') }
                ].map((opt) => {
                  const active = settings.maxSnapshots === opt.limit
                  return (
                    <button
                      key={opt.limit}
                      onClick={() => void onUpdateSettings({ maxSnapshots: opt.limit })}
                      className="py-2 rounded-lg border text-xs font-medium"
                      style={{
                        borderColor: active ? 'var(--accent-blue)' : 'var(--border-main)',
                        backgroundColor: active ? 'var(--accent-blue-soft)' : 'var(--bg-subtle)',
                        color: active ? 'var(--accent-blue)' : 'var(--text-main)'
                      }}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* UserData dir */}
            <div className="pt-3 border-t flex flex-wrap items-center justify-between gap-3 text-xs" style={{ borderColor: 'var(--border-main)' }}>
              <div>
                <div className="font-medium">{t('settings.safety.userDataTitle')}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                  {t('settings.safety.userDataDesc')}
                </div>
              </div>
              <button
                onClick={() => void window.api.openUserDataDir()}
                className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1.5 hover:opacity-85"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <FolderOpen className="w-3.5 h-3.5" /> {t('settings.safety.openInFinder')}
              </button>
            </div>

            {/* Clear OpenCode runs */}
            <div className="pt-3 border-t flex flex-wrap items-center justify-between gap-3 text-xs" style={{ borderColor: 'var(--border-main)' }}>
              <div>
                <div className="font-medium">{t('settings.safety.clearRunsTitle')}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                  {t('settings.safety.clearRunsDesc')}
                </div>
              </div>
              {confirmClearRuns ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setConfirmClearRuns(false)
                      void onClearOpenCodeRuns()
                    }}
                    className="px-3 py-1.5 rounded-lg text-white font-medium"
                    style={{ backgroundColor: 'var(--accent-amber)' }}
                  >
                    {t('settings.safety.confirmClearRuns')}
                  </button>
                  <button
                    onClick={() => setConfirmClearRuns(false)}
                    className="px-2.5 py-1.5 rounded-lg border"
                    style={{ borderColor: 'var(--border-main)' }}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmClearRuns(true)}
                  className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1.5 hover:opacity-85"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" /> {t('settings.safety.clearRunsBtn')}
                </button>
              )}
            </div>

            {/* Empty current vault trash (3-step confirmation) */}
            <div
              className="pt-3 border-t flex flex-wrap items-center justify-between gap-3 text-xs"
              style={{ borderColor: 'var(--border-main)' }}
            >
              <div>
                <div className="font-medium" style={{ color: 'var(--accent-red)' }}>
                  {t('settings.safety.emptyTrashTitle')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
                  {t('settings.safety.emptyTrashDesc', { count: trashItems.length, kb: totalTrashKB })}
                </div>
              </div>
              <button
                disabled={!settings.activeWorkspaceId}
                onClick={() => void openTrashConfirmFlow()}
                className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1.5 disabled:opacity-50 hover:opacity-85"
                style={{
                  borderColor: 'var(--accent-red)',
                  backgroundColor: 'var(--accent-red-soft)',
                  color: 'var(--accent-red)'
                }}
              >
                <Trash2 className="w-3.5 h-3.5" /> {t('settings.safety.emptyTrashBtn')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 3-Step Progressive Confirmation Modal for Emptying Trash */}
      {trashModalStep > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            className="w-full max-w-[440px] rounded-2xl border p-5 space-y-4 shadow-2xl"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="p-2 rounded-xl"
                  style={{ backgroundColor: 'var(--accent-red-soft)', color: 'var(--accent-red)' }}
                >
                  <AlertTriangle className="w-5 h-5" />
                </span>
                <div>
                  <div className="text-sm font-semibold">{t('settings.safety.trashModalTitle')}</div>
                  <div className="text-[11px] mono" style={{ color: 'var(--text-faint)' }}>
                    {t('settings.safety.trashModalStep', { step: trashModalStep })}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setTrashModalStep(0)}
                className="p-1 rounded-lg hover:opacity-75"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {trashModalStep === 1 && (
              <div className="space-y-3 text-xs">
                <p style={{ color: 'var(--text-main)' }}>
                  {t('settings.safety.trashStep1Desc', { count: trashItems.length, kb: totalTrashKB })}
                </p>
                <div
                  className="p-2.5 rounded-lg border max-h-[120px] overflow-y-auto mono text-[11px] space-y-1"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                >
                  {trashItems.slice(0, 8).map((item) => (
                    <div key={item.id} className="truncate">
                      {item.originalRelPath}
                    </div>
                  ))}
                  {trashItems.length > 8 && (
                    <div style={{ color: 'var(--text-faint)' }}>
                      {t('settings.safety.trashStep1More', { count: trashItems.length - 8 })}
                    </div>
                  )}
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    onClick={() => setTrashModalStep(0)}
                    className="px-3 py-1.5 rounded-lg border"
                    style={{ borderColor: 'var(--border-main)' }}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    onClick={() => setTrashModalStep(2)}
                    className="px-3.5 py-1.5 rounded-lg text-white font-medium"
                    style={{ backgroundColor: 'var(--accent-amber)' }}
                  >
                    {t('settings.safety.trashStep1Next')}
                  </button>
                </div>
              </div>
            )}

            {trashModalStep === 2 && (
              <div className="space-y-3 text-xs">
                <div
                  className="p-3 rounded-lg border leading-5"
                  style={{
                    borderColor: 'var(--accent-red)',
                    backgroundColor: 'var(--accent-red-soft)',
                    color: 'var(--accent-red)'
                  }}
                >
                  <strong>{t('settings.safety.trashStep2WarningPrefix')}</strong>
                  {t('settings.safety.trashStep2WarningBody1')}
                  <strong>{t('settings.safety.trashStep2WarningStrong')}</strong>
                  {t('settings.safety.trashStep2WarningBody2')}
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    onClick={() => setTrashModalStep(0)}
                    className="px-3 py-1.5 rounded-lg border"
                    style={{ borderColor: 'var(--border-main)' }}
                  >
                    {t('settings.safety.trashStep2Cancel')}
                  </button>
                  <button
                    onClick={() => setTrashModalStep(3)}
                    className="px-3.5 py-1.5 rounded-lg text-white font-medium"
                    style={{ backgroundColor: 'var(--accent-red)' }}
                  >
                    {t('settings.safety.trashStep2Next')}
                  </button>
                </div>
              </div>
            )}

            {trashModalStep === 3 && (
              <div className="space-y-3 text-xs">
                <p style={{ color: 'var(--text-main)' }}>
                  {t('settings.safety.trashStep3PromptPrefix')}
                  <code className="px-1.5 py-0.5 rounded mono font-semibold" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                    {expectedTrashPhrase}
                  </code>
                  {t('settings.safety.trashStep3PromptSuffix')}
                </p>
                <input
                  autoFocus
                  value={trashConfirmPhrase}
                  onChange={(e) => setTrashConfirmPhrase(e.target.value)}
                  placeholder={t('settings.safety.trashStep3Placeholder')}
                  className="w-full px-3 py-2 rounded-lg border text-xs"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
                />
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    onClick={() => setTrashModalStep(0)}
                    className="px-3 py-1.5 rounded-lg border"
                    style={{ borderColor: 'var(--border-main)' }}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    disabled={trashConfirmPhrase.trim() !== expectedTrashPhrase || emptyingTrash}
                    onClick={() => void handleExecuteEmptyTrash()}
                    className="px-3.5 py-1.5 rounded-lg text-white font-medium disabled:opacity-40"
                    style={{ backgroundColor: 'var(--accent-red)' }}
                  >
                    {emptyingTrash ? t('settings.safety.trashEmptying') : t('settings.safety.trashStep3Btn')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
