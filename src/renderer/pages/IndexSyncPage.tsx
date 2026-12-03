import React, { useState } from 'react'
import type { IndexSyncPreview } from '@shared/types'
import { DiffViewer } from '../components/DiffViewer'
import { useI18n } from '../i18n/I18nContext'
import { Check, RefreshCw } from 'lucide-react'

interface IndexSyncPageProps {
  preview: IndexSyncPreview | null
  onRefresh: () => Promise<void>
  onApply: () => Promise<void>
}

export const IndexSyncPage: React.FC<IndexSyncPageProps> = ({ preview, onRefresh, onApply }) => {
  const { t } = useI18n()
  const [applying, setApplying] = useState(false)

  if (!preview) {
    return (
      <div className="py-20 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        {t('indexSync.loading')}
      </div>
    )
  }

  const handleApply = async () => {
    setApplying(true)
    try {
      await onApply()
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="max-w-[1200px] mx-auto space-y-5">
      <div
        className="rounded-xl p-4 border flex flex-wrap items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="flex items-center gap-3">
          <span
            className="w-3 h-3 rounded-full shrink-0"
            style={{ backgroundColor: preview.inSync ? 'var(--accent-green)' : 'var(--accent-amber)' }}
          />
          <div>
            <div className="font-semibold text-[14px]">
              {preview.inSync
                ? t('indexSync.inSync')
                : t('indexSync.diffDetected', { add: preview.additions, del: preview.deletions })}
            </div>
            <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('indexSync.stats', {
                total: preview.currentStats.total,
                active: preview.currentStats.active,
                archived: preview.currentStats.archived
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void onRefresh()}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)' }}
          >
            <RefreshCw className="w-3.5 h-3.5" /> {t('indexSync.recompare')}
          </button>
          {!preview.inSync && (
            <button
              disabled={applying}
              onClick={() => void handleApply()}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1 disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              <Check className="w-3.5 h-3.5" /> {applying ? t('indexSync.applying') : t('indexSync.applyBtn')}
            </button>
          )}
        </div>
      </div>

      <DiffViewer diffText={preview.unifiedDiff} emptyText={t('indexSync.diffEmpty')} />

      {!preview.inSync && (
        <div className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
          <div className="text-xs font-medium mb-2" style={{ color: 'var(--text-muted)' }}>
            {t('indexSync.logPreviewTitle')}
          </div>
          <pre
            className="mono text-xs p-3 rounded-lg border overflow-x-auto leading-5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-main)' }}
          >
            {preview.logPreview}
          </pre>
        </div>
      )}
    </div>
  )
}
