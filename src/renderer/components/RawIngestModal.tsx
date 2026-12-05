import React, { useEffect, useState } from 'react'
import type { RawIngestPreviewResult } from '@shared/types'
import { useI18n } from '../i18n/I18nContext'
import { AlertTriangle, FileText, Globe, Loader2, Paperclip, X } from 'lucide-react'

interface RawIngestModalProps {
  mode: 'url' | 'file'
  initialPreview: RawIngestPreviewResult | null
  existingDirs: string[]
  onClose: () => void
  onCommitted: (relPath: string, attachmentRelPath?: string) => void
  onToast: (msg: string) => void
}

export const RawIngestModal: React.FC<RawIngestModalProps> = ({
  mode,
  initialPreview,
  existingDirs,
  onClose,
  onCommitted,
  onToast
}) => {
  const { t } = useI18n()
  const [urlInput, setUrlInput] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [preview, setPreview] = useState<RawIngestPreviewResult | null>(initialPreview)
  const [targetDir, setTargetDir] = useState(initialPreview?.suggestedDirRel || 'raw/uploads')
  const [fileName, setFileName] = useState(initialPreview?.suggestedFileName || '')
  const [markdown, setMarkdown] = useState(initialPreview?.markdown || '')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (initialPreview) {
      setPreview(initialPreview)
      setTargetDir(initialPreview.suggestedDirRel || 'raw/uploads')
      setFileName(initialPreview.suggestedFileName)
      setMarkdown(initialPreview.markdown)
    }
  }, [initialPreview])

  const dirOptions = Array.from(new Set(['raw/uploads', 'raw/articles', ...existingDirs])).sort()

  const handleFetchUrl = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = urlInput.trim()
    if (!trimmed) return
    setFetching(true)
    setFetchError(null)
    try {
      const res = await window.api.previewRawUrlIngest(trimmed)
      setPreview(res)
      setTargetDir(res.suggestedDirRel || 'raw/uploads')
      setFileName(res.suggestedFileName)
      setMarkdown(res.markdown)
    } catch (err: unknown) {
      setFetchError(err instanceof Error ? err.message : String(err))
    } finally {
      setFetching(false)
    }
  }

  const handleCommit = async () => {
    if (!preview || submitting) return
    const cleanFile = fileName.trim() || preview.suggestedFileName
    setSubmitting(true)
    try {
      const res = await window.api.commitRawIngest({
        targetDirRel: targetDir.trim() || 'raw/uploads',
        fileName: cleanFile.toLowerCase().endsWith('.md') ? cleanFile : `${cleanFile}.md`,
        markdown,
        ...(preview.sourceFilePath ? { sourceFilePath: preview.sourceFilePath } : {})
      })
      onCommitted(res.detail.relPath, res.attachmentRelPath)
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div
        className="w-full max-w-[760px] max-h-[88vh] rounded-2xl border flex flex-col shadow-2xl overflow-hidden text-xs"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-main)' }}
        >
          <div className="flex items-center gap-2 font-semibold text-[15px]">
            {mode === 'url' ? (
              <Globe className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />
            ) : (
              <FileText className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />
            )}
            <span>{mode === 'url' ? t('raw.ingest.urlModalTitle') : t('raw.ingest.fileModalTitle')}</span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:opacity-75"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {mode === 'url' && (
            <form onSubmit={(e) => void handleFetchUrl(e)} className="space-y-2">
              <label className="block font-medium" style={{ color: 'var(--text-muted)' }}>
                {t('raw.ingest.urlInputLabel')}
              </label>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://example.com/article"
                  disabled={fetching}
                  className="flex-1 px-3 py-2 rounded-lg border mono text-xs"
                  style={{
                    borderColor: 'var(--border-main)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-main)'
                  }}
                />
                <button
                  type="submit"
                  disabled={fetching || !urlInput.trim()}
                  className="px-4 py-2 rounded-lg text-white font-medium flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  {fetching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {fetching ? t('raw.ingest.fetchingBtn') : t('raw.ingest.fetchBtn')}
                </button>
              </div>
              {fetchError && (
                <div
                  className="p-2.5 rounded-lg text-[11px]"
                  style={{ backgroundColor: 'var(--accent-red-soft, rgba(239,68,68,0.1))', color: 'var(--accent-red)' }}
                >
                  {fetchError}
                </div>
              )}
            </form>
          )}

          {preview && (
            <>
              {/* Metadata summary */}
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="px-2 py-0.5 rounded font-semibold uppercase text-[10px]"
                  style={{ backgroundColor: 'var(--accent-blue-soft)', color: 'var(--accent-blue)' }}
                >
                  {preview.sourceType}
                </span>
                <span style={{ color: 'var(--text-muted)' }}>
                  {t('raw.ingest.charCount', { count: preview.charCount })}
                </span>
                {preview.pageCount !== undefined && (
                  <span style={{ color: 'var(--text-muted)' }}>
                    · {t('raw.ingest.pageCount', { count: preview.pageCount })}
                  </span>
                )}
                {preview.sourceFileName && (
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px]"
                    style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
                  >
                    <Paperclip className="w-3 h-3" />
                    {t('raw.ingest.attachmentArchiveHint', { name: preview.sourceFileName })}
                  </span>
                )}
              </div>

              {/* Warnings */}
              {preview.warnings.length > 0 && (
                <div className="space-y-1.5">
                  {preview.warnings.map((w, idx) => {
                    const isInfo = w.code === 'spa_fallback'
                    return (
                      <div
                        key={`${w.code}-${idx}`}
                        className="p-2.5 rounded-lg flex items-start gap-2 text-[11px]"
                        style={{
                          backgroundColor: isInfo ? 'var(--accent-blue-soft)' : 'var(--accent-amber-soft)',
                          color: isInfo ? 'var(--accent-blue)' : 'var(--accent-amber)'
                        }}
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{w.message}</span>
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Target dir & file name */}
              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-5">
                  <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('raw.ingest.targetDirLabel')}
                  </label>
                  <input
                    list="raw-ingest-dir-options"
                    type="text"
                    value={targetDir}
                    onChange={(e) => setTargetDir(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border mono text-xs"
                    style={{
                      borderColor: 'var(--border-main)',
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--text-main)'
                    }}
                  />
                  <datalist id="raw-ingest-dir-options">
                    {dirOptions.map((d) => (
                      <option key={d} value={d} />
                    ))}
                  </datalist>
                </div>
                <div className="col-span-7">
                  <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('raw.ingest.fileNameLabel')}
                  </label>
                  <input
                    type="text"
                    value={fileName}
                    onChange={(e) => setFileName(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border mono text-xs"
                    style={{
                      borderColor: 'var(--border-main)',
                      backgroundColor: 'var(--bg-subtle)',
                      color: 'var(--text-main)'
                    }}
                  />
                </div>
              </div>

              {/* Markdown preview / edit */}
              <div>
                <label className="block mb-1" style={{ color: 'var(--text-muted)' }}>
                  {t('raw.ingest.previewLabel')}
                </label>
                <textarea
                  value={markdown}
                  onChange={(e) => setMarkdown(e.target.value)}
                  rows={14}
                  className="w-full p-3 rounded-xl border mono text-[11px] leading-relaxed resize-y"
                  style={{
                    borderColor: 'var(--border-main)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-main)'
                  }}
                />
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-main)' }}
        >
          <span className="text-[11px]" style={{ color: 'var(--text-faint)' }}>
            {t('raw.ingest.collisionNote')}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg border"
              style={{ borderColor: 'var(--border-main)' }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={!preview || submitting}
              onClick={() => void handleCommit()}
              className="px-4 py-1.5 rounded-lg text-white font-medium flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t('raw.ingest.saveBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
