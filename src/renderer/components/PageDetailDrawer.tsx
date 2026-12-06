import React, { useState } from 'react'
import type { ExternalEditorApp, WikiPageDetail } from '@shared/types'
import { Archive, ExternalLink, FolderOpen, Pencil, Sparkles, X } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

const EXTERNAL_EDITOR_NAMES: Record<ExternalEditorApp, string> = {
  obsidian: 'Obsidian',
  vscode: 'VS Code',
  cursor: 'Cursor',
  typora: 'Typora'
}

interface PageDetailDrawerProps {
  page: WikiPageDetail | null
  externalEditor?: ExternalEditorApp
  onClose: () => void
  onOpenInEditor: (relPath: string) => void
  onArchive: (relPath: string) => Promise<void>
  onSendToOpenCode: (page: WikiPageDetail) => void
  onJumpToPage: (nameOrRel: string) => void
}

export const PageDetailDrawer: React.FC<PageDetailDrawerProps> = ({
  page,
  externalEditor = 'obsidian',
  onClose,
  onOpenInEditor,
  onArchive,
  onSendToOpenCode,
  onJumpToPage
}) => {
  const { t } = useI18n()
  const [tab, setTab] = useState<'content' | 'links'>('content')
  if (!page) return null

  return (
    <>
      <div onClick={onClose} className="fixed inset-0 bg-black/30 z-40" />
      <aside
        className="fixed top-0 right-0 h-screen w-full max-w-[540px] z-50 border-l flex flex-col shadow-2xl"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="px-5 py-4 border-b flex items-start justify-between gap-3" style={{ borderColor: 'var(--border-main)' }}>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-[15px] truncate" style={{ color: 'var(--text-main)' }}>
                {page.name}
              </h3>
              <span
                className="text-[11px] px-1.5 py-0.5 rounded mono"
                style={{ backgroundColor: 'var(--accent-blue-soft)', color: 'var(--accent-blue)' }}
              >
                {page.archived ? `${page.type} · ${t('app.archivedStatus')}` : page.type}
              </span>
            </div>
            <div className="text-xs mono mt-1 truncate" style={{ color: 'var(--text-faint)' }}>
              {page.relPath} · {t('pageDetail.updated', { date: page.updated || t('common.unknown') })}
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg border hover:opacity-80"
            style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: 'var(--border-main)' }}>
          <div className="flex flex-wrap gap-1.5">
            {page.tags.slice(0, 5).map((t) => (
              <span
                key={t}
                className="px-1.5 py-0.5 rounded border mono text-[11px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
              >
                #{t}
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => void window.api.openInFinder(page.relPath).catch((e) => window.alert(String(e)))}
              title={t('pageDetail.showInFinder')}
              className="p-1.5 rounded-md border"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void window.api.openInExternalEditor(page.relPath).catch((e) => window.alert(String(e)))}
              title={t('common.openInEditor', { editor: EXTERNAL_EDITOR_NAMES[externalEditor] })}
              className="p-1.5 rounded-md border"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            {!page.archived && (
              <button
                onClick={() => void onArchive(page.relPath).catch((e) => window.alert(String(e)))}
                className="px-2.5 py-1 rounded-md border flex items-center gap-1"
                style={{ borderColor: 'var(--border-main)', color: 'var(--text-main)' }}
              >
                <Archive className="w-3 h-3" /> {t('pageDetail.archiveBtn')}
              </button>
            )}
            <button
              onClick={() => onOpenInEditor(page.relPath)}
              className="px-2.5 py-1 rounded-md border flex items-center gap-1"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-main)' }}
            >
              <Pencil className="w-3 h-3" /> {t('common.edit')}
            </button>
            <button
              onClick={() => onSendToOpenCode(page)}
              className="px-2.5 py-1 rounded-md text-white flex items-center gap-1"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              <Sparkles className="w-3 h-3" /> OpenCode
            </button>
          </div>
        </div>

        <div className="px-5 pt-2 border-b flex gap-4 text-xs" style={{ borderColor: 'var(--border-main)' }}>
          <button
            onClick={() => setTab('content')}
            className="pb-2 border-b-2 font-medium"
            style={{
              borderColor: tab === 'content' ? 'var(--accent-blue)' : 'transparent',
              color: tab === 'content' ? 'var(--accent-blue)' : 'var(--text-muted)'
            }}
          >
            {t('pageDetail.sourceTab')}
          </button>
          <button
            onClick={() => setTab('links')}
            className="pb-2 border-b-2 font-medium"
            style={{
              borderColor: tab === 'links' ? 'var(--accent-blue)' : 'transparent',
              color: tab === 'links' ? 'var(--accent-blue)' : 'var(--text-muted)'
            }}
          >
            {t('pageDetail.linksTab', {
              inbound: page.inboundLinks.length,
              outbound: page.outboundLinks.length
            })}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 text-[13px] leading-6">
          {tab === 'content' ? (
            <pre className="whitespace-pre-wrap font-sans text-[13px] leading-6" style={{ color: 'var(--text-main)' }}>
              {page.body}
            </pre>
          ) : (
            <div className="space-y-4">
              <div>
                <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
                  {t('pageDetail.inboundTitle', { count: page.inboundLinks.length })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {page.inboundLinks.length === 0 ? (
                    <span className="text-xs" style={{ color: 'var(--text-faint)' }}>{t('pageDetail.noInbound')}</span>
                  ) : (
                    page.inboundLinks.map((l) => (
                      <button
                        key={l.relPath}
                        onClick={() => onJumpToPage(l.relPath)}
                        className="px-2 py-1 rounded-md border text-xs mono hover:opacity-80"
                        style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                      >
                        [[{l.name}]]
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
                  {t('pageDetail.outboundTitle', { count: page.outboundLinks.length })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {page.outboundLinks.length === 0 ? (
                    <span className="text-xs" style={{ color: 'var(--text-faint)' }}>{t('pageDetail.noOutbound')}</span>
                  ) : (
                    page.outboundLinks.map((l, idx) => (
                      <button
                        key={`${l.name}-${idx}`}
                        disabled={!l.relPath}
                        onClick={() => l.relPath && onJumpToPage(l.relPath)}
                        className="px-2 py-1 rounded-md border text-xs mono disabled:opacity-50"
                        style={{
                          borderColor: l.relPath ? 'var(--border-main)' : 'var(--accent-red)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: l.relPath ? 'var(--text-main)' : 'var(--accent-red)'
                        }}
                      >
                        [[{l.name}]]
                      </button>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  )
}
