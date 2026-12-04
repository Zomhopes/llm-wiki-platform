import React from 'react'
import type { AppSettings, NavTabId, OpenCodeStatus } from '@shared/types'
import { useI18n } from '../i18n/I18nContext'
import logoUrl from '../assets/logo.png'
import {
  Activity,
  Bot,
  ChevronDown,
  FileEdit,
  FolderKanban,
  GitBranch,
  History,
  LayoutGrid,
  Plus,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles
} from 'lucide-react'

export type NavTab = NavTabId

interface LayoutProps {
  activeTab: NavTab
  onSelectTab: (tab: NavTab) => void
  settings: AppSettings
  openCodeStatus: OpenCodeStatus | null
  healthIssueCount: number
  indexInSync: boolean
  pendingQueueCount: number
  isAgentRunning: boolean
  onSwitchWorkspace: (id: string) => void
  onOpenWorkspaceModal: () => void
  onOpenBackupDrawer: () => void
  onOpenTaskDrawer: () => void
  onQuickHealthCheck: () => void
  children: React.ReactNode
}

export const Layout: React.FC<LayoutProps> = ({
  activeTab,
  onSelectTab,
  settings,
  openCodeStatus,
  healthIssueCount,
  indexInSync,
  pendingQueueCount,
  isAgentRunning,
  onSwitchWorkspace,
  onOpenWorkspaceModal,
  onOpenBackupDrawer,
  onOpenTaskDrawer,
  onQuickHealthCheck,
  children
}) => {
  const { t } = useI18n()
  const activeWs =
    settings.workspaces.find((w) => w.id === settings.activeWorkspaceId) ?? settings.workspaces[0]

  const tabTitles: Record<NavTab, string> = {
    dashboard: t('header.title.dashboard'),
    editor: t('header.title.editor'),
    raw: t('header.title.raw'),
    health: t('header.title.health'),
    index: t('header.title.index'),
    logs: t('header.title.logs'),
    opencode: t('header.title.opencode'),
    settings: t('header.title.settings')
  }

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: React.ReactNode }[] = [
    { id: 'dashboard', label: t('nav.dashboard'), icon: <LayoutGrid className="w-4 h-4" /> },
    { id: 'editor', label: t('nav.editor'), icon: <FileEdit className="w-4 h-4" /> },
    {
      id: 'raw',
      label: t('nav.raw'),
      icon: <FolderKanban className="w-4 h-4" />,
      badge:
        pendingQueueCount > 0 ? (
          <span className="mono tabular text-[11px] px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
            {pendingQueueCount}
          </span>
        ) : undefined
    },
    {
      id: 'health',
      label: t('nav.health'),
      icon: <ShieldCheck className="w-4 h-4" />,
      badge: (
        <span
          className="mono tabular text-[11px] px-1.5 py-0.5 rounded font-medium"
          style={{
            backgroundColor: healthIssueCount > 0 ? 'var(--accent-red-soft)' : 'var(--accent-green-soft)',
            color: healthIssueCount > 0 ? 'var(--accent-red)' : 'var(--accent-green)'
          }}
        >
          {healthIssueCount}
        </span>
      )
    },
    {
      id: 'index',
      label: t('nav.index'),
      icon: <RefreshCw className="w-4 h-4" />,
      badge: (
        <span
          className="w-2 h-2 rounded-full"
          style={{ backgroundColor: indexInSync ? 'var(--accent-green)' : 'var(--accent-amber)' }}
        />
      )
    },
    {
      id: 'logs',
      label: t('nav.logs'),
      icon: <ScrollText className="w-4 h-4" />
    },
    {
      id: 'opencode',
      label: t('nav.opencode'),
      icon: <Bot className="w-4 h-4" />,
      badge: isAgentRunning ? (
        <span className="w-2 h-2 rounded-full animate-pulse" style={{ backgroundColor: 'var(--accent-blue)' }} />
      ) : undefined
    },
    {
      id: 'settings',
      label: t('nav.settings'),
      icon: <Settings className="w-4 h-4" />
    }
  ]

  return (
    <div className="h-screen w-screen flex overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-main)' }}>
      {/* Left Sidebar (macOS hiddenInset top padding for traffic lights) */}
      <aside
        className="w-[236px] shrink-0 border-r flex flex-col justify-between select-none"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div>
          {/* Drag Region + Brand */}
          <div
            className={`${window.api.platform === 'darwin' ? 'pt-9 drag-region' : 'pt-4'} pb-3 px-4 border-b`}
            style={{ borderColor: 'var(--border-main)' }}
          >
            <div className="flex items-center gap-2.5 no-drag">
              <img src={logoUrl} alt="LLM Wiki Platform" className="w-7 h-7 rounded-lg shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold text-[13.5px] leading-tight truncate">LLM Wiki Platform</div>
                <div className="text-[11px] mono truncate" style={{ color: 'var(--text-faint)' }}>
                  {t('layout.brandSub')}
                </div>
              </div>
            </div>

            {/* Workspace Switcher */}
            <div className="mt-3 flex items-center gap-1.5 no-drag">
              <div className="relative flex-1 min-w-0">
                <select
                  value={activeWs?.id ?? ''}
                  onChange={(e) => onSwitchWorkspace(e.target.value)}
                  className="w-full appearance-none pl-2.5 pr-6 py-1.5 rounded-lg border text-xs font-medium truncate cursor-pointer"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                >
                  {settings.workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-faint)' }} />
              </div>
              <button
                onClick={onOpenWorkspaceModal}
                title={t('layout.newOrImportWs')}
                className="p-1.5 rounded-lg border hover:opacity-80"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Nav Links */}
          <nav className="p-2.5 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id
              return (
                <button
                  key={item.id}
                  onClick={() => onSelectTab(item.id)}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-[13px] transition"
                  style={{
                    backgroundColor: active ? 'var(--accent-blue-soft)' : 'transparent',
                    color: active ? 'var(--accent-blue)' : 'var(--text-muted)',
                    fontWeight: active ? 600 : 400
                  }}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  {item.badge}
                </button>
              )
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-3 border-t space-y-2" style={{ borderColor: 'var(--border-main)' }}>
          <button
            onClick={onOpenBackupDrawer}
            className="w-full px-2.5 py-1.5 rounded-lg border flex items-center justify-between text-xs hover:opacity-85"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
          >
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              {t('layout.snapshotsTrash')}
            </span>
            <span className="text-[11px]" style={{ color: 'var(--text-faint)' }}>{t('layout.rollback')}</span>
          </button>

          <button
            onClick={() => onSelectTab('opencode')}
            className="w-full px-2.5 py-1.5 rounded-lg border flex items-center justify-between text-xs hover:opacity-85"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: openCodeStatus?.installed ? 'var(--accent-green)' : 'var(--accent-amber)' }}
              />
              <span className="truncate font-medium">OpenCode</span>
            </span>
            <span className="mono text-[11px] shrink-0" style={{ color: 'var(--text-faint)' }}>
              {openCodeStatus?.version?.replace(/^opencode\s+/i, 'v') ?? (openCodeStatus?.installed ? t('common.ready') : t('common.notReady'))}
            </span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header
          className="h-[52px] px-6 border-b flex items-center justify-between shrink-0 drag-region"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
        >
          <div className="flex items-center gap-3 min-w-0 no-drag">
            <h1 className="font-semibold text-[15px] truncate">{tabTitles[activeTab]}</h1>
            <span
              className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] mono border"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
            >
              <GitBranch className="w-3 h-3" />
              {settings.syncMode === 'auto' ? t('layout.syncMode.auto') : t('layout.syncMode.queue')}
            </span>
            {activeWs && (
              <span className="hidden lg:inline text-xs mono truncate max-w-[300px]" style={{ color: 'var(--text-faint)' }}>
                {activeWs.path}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 no-drag">
            <button
              onClick={onQuickHealthCheck}
              className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 hover:opacity-85"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
            >
              <Activity className="w-3.5 h-3.5" />
              {t('layout.quickHealth')}
            </button>
            <button
              onClick={onOpenTaskDrawer}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1.5 hover:opacity-90"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              {isAgentRunning ? (
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              {isAgentRunning ? t('layout.taskRunning') : t('layout.taskProgress')}
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">{children}</main>
      </div>
    </div>
  )
}
