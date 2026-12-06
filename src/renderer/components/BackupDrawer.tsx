import React, { useEffect, useRef, useState } from 'react'
import type { BackupSnapshot, TrashItem } from '@shared/types'
import { History, RotateCcw, Trash2, X } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface BackupDrawerProps {
  open: boolean
  onClose: () => void
  onRestored: (msg: string) => Promise<void>
}

export const BackupDrawer: React.FC<BackupDrawerProps> = ({ open, onClose, onRestored }) => {
  const { t, formatDateTime } = useI18n()
  const [tab, setTab] = useState<'snapshots' | 'trash'>('snapshots')
  const [snapshots, setSnapshots] = useState<BackupSnapshot[]>([])
  const [trash, setTrash] = useState<TrashItem[]>([])
  const restoreInFlightRef = useRef(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [errMsg, setErrMsg] = useState<string | null>(null)

  const load = async () => {
    setErrMsg(null)
    try {
      const [s, t] = await Promise.all([window.api.listSnapshots(), window.api.listTrash()])
      setSnapshots(s)
      setTrash(t)
    } catch (e: unknown) {
      setErrMsg(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    if (open) void load()
  }, [open])

  if (!open) return null

  const handleRestoreSnapshot = async (id: string) => {
    if (restoreInFlightRef.current) return
    restoreInFlightRef.current = true
    setBusyId(id)
    setErrMsg(null)
    try {
      const res = await window.api.restoreSnapshot(id)
      await load()
      await onRestored(t('backup.restoredSnapshot', { id, count: res.restored.length }))
    } catch (e: unknown) {
      setErrMsg(e instanceof Error ? e.message : String(e))
    } finally {
      restoreInFlightRef.current = false
      setBusyId(null)
    }
  }

  const handleRestoreTrash = async (id: string) => {
    if (restoreInFlightRef.current) return
    restoreInFlightRef.current = true
    setBusyId(id)
    setErrMsg(null)
    try {
      const item = await window.api.restoreTrash(id)
      await load()
      await onRestored(t('backup.restoredTrash', { relPath: item.originalRelPath }))
    } catch (e: unknown) {
      setErrMsg(e instanceof Error ? e.message : String(e))
    } finally {
      restoreInFlightRef.current = false
      setBusyId(null)
    }
  }

  return (
    <>
      <div onClick={onClose} className="fixed inset-0 bg-black/30 z-40" />
      <aside
        className="fixed top-0 right-0 h-screen w-full max-w-[520px] z-50 border-l flex flex-col shadow-2xl"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-main)' }}>
          <div className="flex items-center gap-2">
            <History className="w-4 h-4" style={{ color: 'var(--accent-blue)' }} />
            <h3 className="font-semibold text-[15px]" style={{ color: 'var(--text-main)' }}>
              {t('backup.title')}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md border"
            style={{ borderColor: 'var(--border-main)', color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-2.5 border-b flex gap-4 text-xs" style={{ borderColor: 'var(--border-main)' }}>
          <button
            onClick={() => setTab('snapshots')}
            className="pb-2 border-b-2 font-medium flex items-center gap-1.5"
            style={{
              borderColor: tab === 'snapshots' ? 'var(--accent-blue)' : 'transparent',
              color: tab === 'snapshots' ? 'var(--accent-blue)' : 'var(--text-muted)'
            }}
          >
            <History className="w-3.5 h-3.5" /> {t('backup.tabSnapshots', { count: snapshots.length })}
          </button>
          <button
            onClick={() => setTab('trash')}
            className="pb-2 border-b-2 font-medium flex items-center gap-1.5"
            style={{
              borderColor: tab === 'trash' ? 'var(--accent-blue)' : 'transparent',
              color: tab === 'trash' ? 'var(--accent-blue)' : 'var(--text-muted)'
            }}
          >
            <Trash2 className="w-3.5 h-3.5" /> {t('backup.tabTrash', { count: trash.length })}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 text-xs">
          {errMsg && (
            <div className="p-2.5 rounded-lg border" style={{ backgroundColor: 'var(--accent-red-soft)', borderColor: 'var(--accent-red)', color: 'var(--accent-red)' }}>
              {errMsg}
            </div>
          )}
          {tab === 'snapshots' ? (
            snapshots.length === 0 ? (
              <div className="py-12 text-center" style={{ color: 'var(--text-faint)' }}>{t('backup.noSnapshots')}</div>
            ) : (
              snapshots.map((s) => (
                <div
                  key={s.id}
                  className="p-3 rounded-xl border flex items-center justify-between gap-3"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate" style={{ color: 'var(--text-main)' }}>
                      {s.reason}
                    </div>
                    <div className="mono text-[11px] mt-0.5" style={{ color: 'var(--text-faint)' }}>
                      {t('backup.snapshotMeta', { id: s.id, count: s.files.length, status: s.status })}
                    </div>
                  </div>
                  <button
                    disabled={busyId !== null}
                    onClick={() => void handleRestoreSnapshot(s.id)}
                    className="px-2.5 py-1.5 rounded-lg border font-medium shrink-0 flex items-center gap-1"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
                  >
                    <RotateCcw className="w-3 h-3" /> {t('backup.rollbackBtn')}
                  </button>
                </div>
              ))
            )
          ) : trash.length === 0 ? (
            <div className="py-12 text-center" style={{ color: 'var(--text-faint)' }}>{t('backup.noTrash')}</div>
          ) : (
            trash.map((item) => (
              <div
                key={item.id}
                className="p-3 rounded-xl border flex items-center justify-between gap-3"
                style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <div className="min-w-0">
                  <div className="mono font-medium truncate" style={{ color: 'var(--text-main)' }}>
                    {item.originalRelPath}
                  </div>
                  <div className="mono text-[11px] mt-0.5" style={{ color: 'var(--text-faint)' }}>
                    {t('backup.trashMeta', {
                      time: formatDateTime(item.deletedAt),
                      kb: (item.size / 1024).toFixed(1)
                    })}
                  </div>
                  {item.attachmentRelPath && (
                    <div className="mono text-[11px] mt-0.5 truncate" style={{ color: 'var(--accent-blue)' }}>
                      + {item.attachmentRelPath}
                    </div>
                  )}
                </div>
                <button
                  disabled={busyId !== null}
                  onClick={() => void handleRestoreTrash(item.id)}
                  className="px-2.5 py-1.5 rounded-lg border font-medium shrink-0 flex items-center gap-1"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
                >
                  <RotateCcw className="w-3 h-3" /> {t('backup.restoreBtn')}
                </button>
              </div>
            ))
          )}
        </div>
      </aside>
    </>
  )
}
