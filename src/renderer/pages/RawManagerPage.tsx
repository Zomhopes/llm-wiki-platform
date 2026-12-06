import React, { useEffect, useMemo, useRef, useState } from 'react'
import { wrapReportPrompt } from '@shared/opencode-proposal'
import type {
  DefaultEditorMode,
  DeleteImpactPreview,
  RawBatchImportResult,
  RawFileDetail,
  RawIngestPreviewResult,
  RawTreeNode,
  SyncMode,
  SyncQueueItem,
  SyncResult
} from '@shared/types'
import { MilkdownEditor } from '../components/MilkdownEditor'
import { RawIngestModal } from '../components/RawIngestModal'
import { useI18n } from '../i18n/I18nContext'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Loader2,
  Paperclip,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
  XCircle
} from 'lucide-react'

const SUPPORTED_RAW_EXTS = ['.md', '.pdf', '.docx', '.pptx', '.xlsx', '.html', '.htm', '.txt']

function hasSupportedRawExt(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return SUPPORTED_RAW_EXTS.some((ext) => lower.endsWith(ext))
}

function collectRawDirs(nodes: RawTreeNode[], acc: string[] = []): string[] {
  for (const n of nodes) {
    if (n.isDir) {
      acc.push(n.relPath)
      if (n.children) collectRawDirs(n.children, acc)
    }
  }
  return acc
}

interface RawManagerPageProps {
  isDark: boolean
  defaultEditorMode?: DefaultEditorMode
  syncMode: SyncMode
  syncQueue: SyncQueueItem[]
  lastSyncResult: SyncResult | null
  onToggleSyncMode: (mode: SyncMode) => void
  onOpenWikiPage: (relPath: string) => void
  onDispatchOpenCodePrompt: (title: string, prompt: string) => void
  onRefreshGlobal: () => Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  onToast: (msg: string) => void
}

const STATUS_STYLE: Record<string, { bg: string; color: string }> = {
  ingested: { bg: 'var(--accent-green-soft)', color: 'var(--accent-green)' },
  uningested: { bg: 'var(--accent-blue-soft)', color: 'var(--accent-blue)' },
  modified: { bg: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }
}

export const RawManagerPage: React.FC<RawManagerPageProps> = ({
  isDark,
  defaultEditorMode = 'crepe',
  syncMode,
  syncQueue,
  lastSyncResult,
  onToggleSyncMode,
  onOpenWikiPage,
  onDispatchOpenCodePrompt,
  onRefreshGlobal,
  onDirtyChange,
  onToast
}) => {
  const { t, language } = useI18n()
  const [tree, setTree] = useState<RawTreeNode[]>([])
  const [stats, setStats] = useState({ totalMarkdown: 0, ingested: 0, uningested: 0, modified: 0 })
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<RawFileDetail | null>(null)
  const [deleteModal, setDeleteModal] = useState<DeleteImpactPreview | null>(null)
  const [deleting, setDeleting] = useState(false)
  const deletingRef = useRef(false)
  const rawReadSeqRef = useRef(0)
  const treeReadSeqRef = useRef(0)
  const [deleteAttachmentChecked, setDeleteAttachmentChecked] = useState(true)
  const [newModalOpen, setNewModalOpen] = useState(false)
  const [newPath, setNewPath] = useState(() => t('raw.defaultNewPath'))
  const [dragOver, setDragOver] = useState(false)
  const [reloadVersion, setReloadVersion] = useState(0)
  const [ingestBusy, setIngestBusy] = useState(false)
  const [ingestModal, setIngestModal] = useState<{
    mode: 'url' | 'file'
    preview: RawIngestPreviewResult | null
  } | null>(null)
  const [batchResult, setBatchResult] = useState<RawBatchImportResult | null>(null)
  const dirtyRef = useRef(false)
  const selectedRelRef = useRef<string | null>(null)
  selectedRelRef.current = selected?.relPath ?? null

  const existingRawDirs = useMemo(() => collectRawDirs(tree), [tree])

  const handleDirtyChange = (dirty: boolean) => {
    dirtyRef.current = dirty
    onDirtyChange?.(dirty)
  }

  const stableFrontmatter = useMemo(
    () => selected?.frontmatter ?? { title: selected?.name.replace(/\.md$/i, '') ?? '' },
    [selected?.relPath, selected?.frontmatter, selected?.name]
  )

  const loadTree = async () => {
    const seq = ++treeReadSeqRef.current
    try {
      const res = await window.api.getRawTree()
      if (seq !== treeReadSeqRef.current) return
      setTree(res.tree)
      setStats(res.stats)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    void loadTree()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSyncResult])

  useEffect(() => () => {
    ++rawReadSeqRef.current
    ++treeReadSeqRef.current
  }, [])

  const openRawFile = async (relPath: string, forceReload = false) => {
    if (relPath !== selectedRelRef.current && dirtyRef.current) {
      if (!window.confirm(t('raw.confirmSwitchUnsaved'))) {
        return
      }
    }
    const seq = ++rawReadSeqRef.current
    try {
      const detail = await window.api.readRawFile(relPath)
      if (seq !== rawReadSeqRef.current) return
      setSelected(detail)
      if (forceReload) setReloadVersion((v) => v + 1)
    } catch (e: unknown) {
      if (seq === rawReadSeqRef.current) onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const processIncomingPaths = async (paths: string[]) => {
    if (paths.length === 0) return
    const bad = paths.find((p) => !hasSupportedRawExt(p))
    if (bad) {
      onToast(t('raw.unsupportedFormat', { name: bad.split(/[/\\]/).pop() ?? bad }))
      return
    }
    const allMarkdown = paths.every((p) => p.toLowerCase().endsWith('.md'))
    if (allMarkdown) {
      const uploaded = await window.api.uploadRawFiles('raw/uploads', paths)
      onToast(t('raw.uploadedToast', { count: uploaded.length }))
      await loadTree()
      if (uploaded[0]) await openRawFile(uploaded[0], true)
      return
    }
    if (paths.length === 1) {
      setIngestBusy(true)
      try {
        const preview = await window.api.previewRawFileIngest(paths[0])
        setIngestModal({ mode: 'file', preview })
      } finally {
        setIngestBusy(false)
      }
      return
    }
    setIngestBusy(true)
    try {
      const result = await window.api.importRawFilesBatch('raw/uploads', paths)
      setBatchResult(result)
      await loadTree()
      const firstOk = result.items.find((it) => it.relPath)
      if (firstOk?.relPath) {
        await openRawFile(firstOk.relPath, true)
      }
    } finally {
      setIngestBusy(false)
    }
  }

  const handleUploadPick = async () => {
    try {
      const paths = await window.api.pickRawFiles()
      await processIncomingPaths(paths)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    const paths = files
      .map((f) => {
        try {
          return window.api.getPathForFile(f)
        } catch {
          return ''
        }
      })
      .filter((p): p is string => Boolean(p))
    if (paths.length === 0) {
      onToast(t('raw.dragPathFailed'))
      return
    }
    try {
      await processIncomingPaths(paths)
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCreateNew = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newPath.toLowerCase().endsWith('.md')) {
      onToast(t('raw.onlyMdAllowed'))
      return
    }
    if (dirtyRef.current && !window.confirm(t('raw.confirmNewUnsaved'))) {
      return
    }
    try {
      const title = newPath.split(/[/\\]/).pop()?.replace(/\.md$/i, '') ?? t('raw.defaultNewTitle')
      const detail = await window.api.saveRawFile(
        newPath,
        `---\ntitle: ${JSON.stringify(title)}\ncreated: ${new Date().toISOString().slice(0, 10)}\n---\n# ${title}\n\n${t('raw.defaultNewBodyHint')}\n`,
        { createOnly: true }
      )
      setNewModalOpen(false)
      setSelected(detail)
      handleDirtyChange(false)
      await loadTree()
      onToast(t('raw.createdToast', { relPath: detail.relPath }))
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRequestDelete = async () => {
    if (!selected) return
    try {
      const impact = await window.api.previewRawDelete(selected.relPath)
      setDeleteAttachmentChecked(
        Boolean(impact.attachmentToDelete?.exists && !impact.attachmentToDelete.sharedByOthers)
      )
      setDeleteModal(impact)
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteModal || deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await window.api.deleteRawFile(deleteModal.rawRelPath, {
        deleteAttachment: Boolean(deleteModal.attachmentToDelete?.exists && deleteAttachmentChecked)
      })
      setDeleteModal(null)
      if (selectedRelRef.current === deleteModal.rawRelPath) {
        ++rawReadSeqRef.current
        setSelected(null)
        handleDirtyChange(false)
      }
      await loadTree()
      await onRefreshGlobal()
      onToast(t('raw.deletedToast'))
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  const renderTree = (nodes: RawTreeNode[], depth = 0) => {
    const q = filter.trim().toLowerCase()
    return nodes.map((node) => {
      if (node.isDir) {
        const isOpen = expandedDirs.has(node.relPath) || q.length > 0
        const childrenEl = renderTree(node.children ?? [], depth + 1)
        if (q && childrenEl.length === 0 && !node.name.toLowerCase().includes(q)) {
          return null
        }
        return (
          <div key={node.relPath}>
            <button
              onClick={() => {
                const next = new Set(expandedDirs)
                if (next.has(node.relPath)) next.delete(node.relPath)
                else next.add(node.relPath)
                setExpandedDirs(next)
              }}
              className="w-full text-left py-1 px-2 rounded-md flex items-center gap-1.5 text-xs hover:opacity-80"
              style={{ paddingLeft: `${depth * 12 + 8}px`, color: 'var(--text-main)' }}
            >
              {isOpen ? <ChevronDown className="w-3.5 h-3.5 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0" />}
              <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-amber)' }} />
              <span className="truncate font-medium">{node.name}</span>
            </button>
            {isOpen && <div>{childrenEl}</div>}
          </div>
        )
      }

      if (q && !node.relPath.toLowerCase().includes(q)) return null
      const active = selected?.relPath === node.relPath
      const statusKey = node.status ?? 'uningested'
      const st = STATUS_STYLE[statusKey] ?? STATUS_STYLE.uningested
      const statusLabel =
        statusKey === 'ingested'
          ? t('raw.status.ingested')
          : statusKey === 'modified'
            ? t('raw.status.modified')
            : t('raw.status.uningested')
      return (
        <button
          key={node.relPath}
          onClick={() => void openRawFile(node.relPath)}
          className="w-full text-left py-1.5 px-2 rounded-md flex items-center justify-between gap-2 text-xs transition"
          style={{
            paddingLeft: `${depth * 12 + 12}px`,
            backgroundColor: active ? 'var(--accent-blue-soft)' : 'transparent',
            color: active ? 'var(--accent-blue)' : 'var(--text-main)'
          }}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-faint)' }} />
            <span className="truncate">{node.name}</span>
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded shrink-0" style={{ backgroundColor: st.bg, color: st.color }}>
            {statusLabel}
          </span>
        </button>
      )
    }).filter(Boolean)
  }

  return (
    <div className="space-y-4">
      {/* Top Control Bar */}
      <div
        className="rounded-xl p-4 border flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span>
            <strong className="tabular">{stats.totalMarkdown}</strong> {t('raw.statsTotal')}
          </span>
          <span style={{ color: 'var(--accent-green)' }}>{t('raw.statsIngested', { count: stats.ingested })}</span>
          <span style={{ color: 'var(--accent-blue)' }}>{t('raw.statsUningested', { count: stats.uningested })}</span>
          <span style={{ color: 'var(--accent-amber)' }}>{t('raw.statsModified', { count: stats.modified })}</span>

          <div className="inline-flex p-0.5 rounded-lg border" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
            <button
              onClick={() => onToggleSyncMode('auto')}
              className="px-2.5 py-1 rounded-md font-medium"
              style={{
                backgroundColor: syncMode === 'auto' ? 'var(--bg-surface)' : 'transparent',
                color: syncMode === 'auto' ? 'var(--text-main)' : 'var(--text-muted)'
              }}
            >
              {t('raw.modeAuto')}
            </button>
            <button
              onClick={() => onToggleSyncMode('queue')}
              className="px-2.5 py-1 rounded-md font-medium"
              style={{
                backgroundColor: syncMode === 'queue' ? 'var(--bg-surface)' : 'transparent',
                color: syncMode === 'queue' ? 'var(--text-main)' : 'var(--text-muted)'
              }}
            >
              {t('raw.modeQueue')}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            onClick={() =>
              void window.api
                .scanExternalRaw()
                .then(() => {
                  onToast(t('raw.scanDoneToast'))
                  void loadTree()
                })
                .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
            }
            className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
          >
            <RefreshCw className="w-3.5 h-3.5" /> {t('raw.scanExternal')}
          </button>
          <button
            onClick={() => {
              setNewPath(t('raw.defaultNewPath'))
              setNewModalOpen(true)
            }}
            className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
          >
            <FilePlus className="w-3.5 h-3.5" /> {t('raw.newMd')}
          </button>
          <button
            onClick={() => setIngestModal({ mode: 'url', preview: null })}
            disabled={ingestBusy}
            className="px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1 disabled:opacity-50"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
          >
            <Globe className="w-3.5 h-3.5" /> {t('raw.ingest.clipUrlBtn')}
          </button>
          <button
            onClick={() => void handleUploadPick()}
            disabled={ingestBusy}
            className="px-3 py-1.5 rounded-lg text-white font-medium flex items-center gap-1 disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            {ingestBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}{' '}
            {ingestBusy ? t('raw.ingest.convertingBtn') : t('raw.uploadMd')}
          </button>
          {syncQueue.length > 0 && (
            <button
              onClick={() =>
                void window.api
                  .flushSyncQueue()
                  .then(() => {
                    void loadTree()
                    void onRefreshGlobal()
                  })
                  .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
              }
              className="px-3 py-1.5 rounded-lg text-white font-medium flex items-center gap-1"
              style={{ backgroundColor: 'var(--accent-green)' }}
            >
              <Play className="w-3.5 h-3.5" /> {t('raw.flushNow', { count: syncQueue.length })}
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Tree + Content Editor */}
      <div className="h-[calc(100vh-205px)] grid grid-cols-12 gap-4">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => void handleDropFiles(e)}
          className="col-span-4 rounded-xl border flex flex-col overflow-hidden transition"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: dragOver ? 'var(--accent-blue)' : 'var(--border-main)'
          }}
        >
          <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--border-main)' }}>
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-faint)' }} />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('raw.filterPlaceholder')}
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border text-xs"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2">{renderTree(tree)}</div>
        </div>

        <div className="col-span-8 flex flex-col gap-3 min-h-0">
          {selected ? (
            <>
              {/* Citations & Actions Header */}
              <div
                className="rounded-xl p-3 border flex flex-wrap items-center justify-between gap-2 text-xs"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
              >
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span style={{ color: 'var(--text-muted)' }}>{t('raw.citations', { count: selected.citations.length })}</span>
                  {selected.citations.length === 0 ? (
                    <span style={{ color: 'var(--text-faint)' }}>{t('raw.noCitations')}</span>
                  ) : (
                    selected.citations.slice(0, 6).map((c) => (
                      <button
                        key={c.relPath}
                        onClick={() => onOpenWikiPage(c.relPath)}
                        className="px-2 py-0.5 rounded border mono text-[11px] hover:opacity-80"
                        style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                      >
                        [[{c.name}]]
                      </button>
                    ))
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {typeof selected.frontmatter?.attachment === 'string' && selected.frontmatter.attachment.trim() && (
                    <>
                      <button
                        onClick={() =>
                          void window.api
                            .openRawAttachment(String(selected.frontmatter?.attachment))
                            .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
                        }
                        className="px-2.5 py-1 rounded-lg border font-medium flex items-center gap-1"
                        style={{ borderColor: 'var(--border-main)', color: 'var(--text-main)' }}
                        title={String(selected.frontmatter.attachment)}
                      >
                        <ExternalLink className="w-3.5 h-3.5" /> {t('raw.openAttachmentBtn')}
                      </button>
                      <button
                        onClick={() =>
                          void window.api
                            .openInFinder(String(selected.frontmatter?.attachment))
                            .catch((err: unknown) => onToast(err instanceof Error ? err.message : String(err)))
                        }
                        className="px-2 py-1 rounded-lg border font-medium flex items-center gap-1"
                        style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
                        title={t('raw.revealAttachmentBtn')}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    onClick={() =>
                      onDispatchOpenCodePrompt(
                        t('raw.deepIngestTitle', { name: selected.name }),
                        wrapReportPrompt(
                          t('prompts.ingestRaw', { path: selected.relPath }),
                          { allowCreatePages: true, language }
                        )
                      )
                    }
                    className="px-2.5 py-1 rounded-lg border font-medium flex items-center gap-1"
                    style={{ borderColor: 'var(--border-main)', color: 'var(--accent-blue)' }}
                  >
                    <Sparkles className="w-3.5 h-3.5" /> {t('raw.deepIngestBtn')}
                  </button>
                  <button
                    onClick={() => void handleRequestDelete()}
                    className="px-2.5 py-1 rounded-lg text-white font-medium flex items-center gap-1"
                    style={{ backgroundColor: 'var(--accent-red)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {t('raw.deleteCascadeBtn')}
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0">
                <MilkdownEditor
                  key={`${selected.relPath}:${reloadVersion}`}
                  fileKey={selected.relPath}
                  reloadVersion={reloadVersion}
                  relPath={selected.relPath}
                  frontmatter={stableFrontmatter}
                  initialBody={selected.body ?? selected.content}
                  initialRawContent={selected.content}
                  isDark={isDark}
                  defaultMode={defaultEditorMode}
                  readOnlyProps={true}
                  externalModified={false}
                  onReloadExternal={() => void openRawFile(selected.relPath, true)}
                  onDirtyChange={handleDirtyChange}
                  onToast={onToast}
                  onSave={async (payload) => {
                    const targetRel = selected.relPath
                    const updated =
                      payload.rawContent !== undefined
                        ? await window.api.saveRawFile(targetRel, payload.rawContent)
                        : await window.api.saveRawFile(targetRel, payload.body, {
                            fromCrepe: true,
                            frontmatter: payload.frontmatter
                          })
                    if (selectedRelRef.current === targetRel) {
                      setSelected(updated)
                    }
                    await loadTree()
                    onToast(t('raw.savedQueueToast', { relPath: targetRel }))
                  }}
                />
              </div>
            </>
          ) : (
            <div
              className="flex-1 rounded-xl border flex flex-col items-center justify-center gap-2 text-xs p-6 text-center"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)', color: 'var(--text-faint)' }}
            >
              <Upload className="w-7 h-7 opacity-60" />
              <div>{t('raw.emptyHint1')}</div>
              <div>{t('raw.emptyHint2')}</div>
            </div>
          )}
        </div>
      </div>

      {/* New Raw Markdown Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form
            onSubmit={(e) => void handleCreateNew(e)}
            className="w-full max-w-[440px] rounded-2xl border p-5 space-y-4 text-xs shadow-2xl"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <h3 className="font-semibold text-[15px]">{t('raw.newModalTitle')}</h3>
            <div>
              <label className="block mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('raw.newModalPathLabel')}</label>
              <input
                type="text"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border mono"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNewModalOpen(false)} className="px-3 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-main)' }}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-lg text-white font-medium" style={{ backgroundColor: 'var(--accent-blue)' }}>
                {t('raw.createAndOpen')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Impact Confirmation Modal (Option A) */}
      {deleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            className="w-full max-w-[500px] rounded-2xl border p-5 space-y-4 text-xs shadow-2xl"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <h3 className="font-semibold text-[15px]" style={{ color: 'var(--accent-red)' }}>
              {t('raw.deleteModalTitle')}
            </h3>
            <div className="mono p-2.5 rounded-lg border" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
              {deleteModal.rawRelPath}
            </div>
            <div className="space-y-2 max-h-[240px] overflow-y-auto">
              <div>
                <div className="font-semibold mb-1">{t('raw.deleteSourcePages', { count: deleteModal.sourcePagesToDelete.length })}</div>
                <div className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {deleteModal.sourcePagesToDelete.map((x) => x.relPath).join(', ') || t('common.none')}
                </div>
              </div>
              <div>
                <div className="font-semibold mb-1">{t('raw.deleteDownstream', { count: deleteModal.downstreamAnchorPages.length })}</div>
                <div className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {deleteModal.downstreamAnchorPages.map((x) => x.relPath).join(', ') || t('common.none')}
                </div>
              </div>
              {deleteModal.legacyNoAnchorPages.length > 0 && (
                <div className="p-2.5 rounded-lg" style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                  {t('raw.deleteLegacyWarning', { count: deleteModal.legacyNoAnchorPages.length })}
                  <div className="mono mt-1">{deleteModal.legacyNoAnchorPages.map((x) => x.relPath).join(', ')}</div>
                </div>
              )}
              {deleteModal.attachmentToDelete?.exists && (
                <div
                  className="p-2.5 rounded-lg border space-y-1.5"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteAttachmentChecked}
                      disabled={deleteModal.attachmentToDelete.sharedByOthers}
                      onChange={(e) => setDeleteAttachmentChecked(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span className="min-w-0">
                      <span className="font-medium flex items-center gap-1">
                        <Paperclip className="w-3 h-3 shrink-0" />
                        {t('raw.deleteAttachmentCheckbox')}
                      </span>
                      <span className="block mono text-[11px] mt-0.5 break-all" style={{ color: 'var(--text-muted)' }}>
                        {deleteModal.attachmentToDelete.relPath}
                      </span>
                    </span>
                  </label>
                  {deleteModal.attachmentToDelete.sharedByOthers && (
                    <div className="text-[11px]" style={{ color: 'var(--accent-amber)' }}>
                      {t('raw.deleteAttachmentSharedNote', {
                        files: (deleteModal.attachmentToDelete.sharedBy ?? []).join(', ')
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
              {t('raw.deleteSafetyNote')}
            </div>
            <div className="flex justify-end gap-2">
              <button disabled={deleting} onClick={() => setDeleteModal(null)} className="px-3 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-main)' }}>
                {t('common.cancel')}
              </button>
              <button disabled={deleting} onClick={() => void handleConfirmDelete()} className="px-4 py-1.5 rounded-lg text-white font-medium" style={{ backgroundColor: 'var(--accent-red)' }}>
                {t('raw.confirmDeleteBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single File / URL Ingest Preview Modal */}
      {ingestModal && (
        <RawIngestModal
          mode={ingestModal.mode}
          initialPreview={ingestModal.preview}
          existingDirs={existingRawDirs}
          onClose={() => setIngestModal(null)}
          onToast={onToast}
          onCommitted={(relPath, attachmentRelPath) => {
            setIngestModal(null)
            void loadTree()
            void openRawFile(relPath, true)
            onToast(
              attachmentRelPath
                ? t('raw.ingest.savedWithAttachmentToast', { relPath })
                : t('raw.ingest.savedToast', { relPath })
            )
          }}
        />
      )}

      {/* Batch Import Summary Modal */}
      {batchResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div
            className="w-full max-w-[560px] max-h-[80vh] rounded-2xl border flex flex-col shadow-2xl overflow-hidden text-xs"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border-main)' }}
            >
              <h3 className="font-semibold text-[15px]">{t('raw.ingest.batchTitle')}</h3>
              <button onClick={() => setBatchResult(null)} className="p-1 rounded-lg hover:opacity-75">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 overflow-y-auto">
              <div className="flex flex-wrap gap-3 text-xs">
                <span style={{ color: 'var(--accent-green)' }}>
                  {t('raw.ingest.batchSuccess', { count: batchResult.successCount })}
                </span>
                {batchResult.warningCount > 0 && (
                  <span style={{ color: 'var(--accent-amber)' }}>
                    {t('raw.ingest.batchWarning', { count: batchResult.warningCount })}
                  </span>
                )}
                {batchResult.errorCount > 0 && (
                  <span style={{ color: 'var(--accent-red)' }}>
                    {t('raw.ingest.batchError', { count: batchResult.errorCount })}
                  </span>
                )}
              </div>
              <div className="space-y-2">
                {batchResult.items.map((it, idx) => (
                  <div
                    key={`${it.sourcePath}-${idx}`}
                    className="p-2.5 rounded-xl border space-y-1"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-medium truncate">
                        {it.status === 'ok' && (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-green)' }} />
                        )}
                        {it.status === 'warning' && (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-amber)' }} />
                        )}
                        {it.status === 'error' && (
                          <XCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-red)' }} />
                        )}
                        <span className="truncate">{it.sourceName}</span>
                      </span>
                      {it.relPath && (
                        <button
                          onClick={() => {
                            const target = it.relPath!
                            setBatchResult(null)
                            void openRawFile(target, true)
                          }}
                          className="text-[11px] font-medium shrink-0 hover:underline"
                          style={{ color: 'var(--accent-blue)' }}
                        >
                          {t('raw.ingest.openImportedBtn')}
                        </button>
                      )}
                    </div>
                    {it.relPath && (
                      <div className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        → {it.relPath}
                      </div>
                    )}
                    {it.warnings?.map((w, wi) => (
                      <div key={wi} className="text-[11px]" style={{ color: 'var(--accent-amber)' }}>
                        {w.message}
                      </div>
                    ))}
                    {it.error && (
                      <div className="text-[11px]" style={{ color: 'var(--accent-red)' }}>
                        {it.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div className="px-5 py-3 border-t flex justify-end" style={{ borderColor: 'var(--border-main)' }}>
              <button
                onClick={() => setBatchResult(null)}
                className="px-4 py-1.5 rounded-lg text-white font-medium"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
