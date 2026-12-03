import React, { useEffect, useState } from 'react'
import { FolderPlus, FolderOpen, X } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface WorkspaceModalProps {
  open: boolean
  onClose: () => void
  onImport: (dirPath: string) => Promise<void>
  onCreate: (input: { parentDir: string; name: string; initGit: boolean }) => Promise<void>
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  open,
  onClose,
  onImport,
  onCreate
}) => {
  const { t } = useI18n()
  const [tab, setTab] = useState<'create' | 'import'>('create')
  const [parentDir, setParentDir] = useState('')
  const [name, setName] = useState('')
  const [initGit, setInitGit] = useState(true)
  const [importPath, setImportPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (open) setErr('')
  }, [open])

  if (!open) return null

  const pickParent = async () => {
    const dir = await window.api.pickDirectory(t('workspaceModal.pickParentTitle'))
    if (dir) setParentDir(dir)
  }

  const pickImport = async () => {
    const dir = await window.api.pickDirectory(t('workspaceModal.pickImportTitle'))
    if (dir) setImportPath(dir)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      if (tab === 'create') {
        if (!parentDir || !name.trim()) {
          throw new Error(t('workspaceModal.errCreateRequired'))
        }
        await onCreate({ parentDir, name: name.trim(), initGit })
      } else {
        if (!importPath) throw new Error(t('workspaceModal.errImportRequired'))
        await onImport(importPath)
      }
      onClose()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="w-full max-w-[480px] rounded-2xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}
      >
        <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-main)' }}>
          <h3 className="font-semibold text-[15px]" style={{ color: 'var(--text-main)' }}>
            {t('workspaceModal.title')}
          </h3>
          <button onClick={onClose} className="p-1 rounded-md hover:opacity-75" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 flex gap-4 border-b text-xs" style={{ borderColor: 'var(--border-main)' }}>
          <button
            type="button"
            onClick={() => { setTab('create'); setErr('') }}
            className="pb-2.5 border-b-2 font-medium flex items-center gap-1.5"
            style={{
              borderColor: tab === 'create' ? 'var(--accent-blue)' : 'transparent',
              color: tab === 'create' ? 'var(--accent-blue)' : 'var(--text-muted)'
            }}
          >
            <FolderPlus className="w-3.5 h-3.5" /> {t('workspaceModal.tabCreate')}
          </button>
          <button
            type="button"
            onClick={() => { setTab('import'); setErr('') }}
            className="pb-2.5 border-b-2 font-medium flex items-center gap-1.5"
            style={{
              borderColor: tab === 'import' ? 'var(--accent-blue)' : 'transparent',
              color: tab === 'import' ? 'var(--accent-blue)' : 'var(--text-muted)'
            }}
          >
            <FolderOpen className="w-3.5 h-3.5" /> {t('workspaceModal.tabImport')}
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 text-xs">
          {tab === 'create' ? (
            <>
              <div>
                <label className="block font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('workspaceModal.parentDirLabel')}</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={parentDir}
                    onChange={(e) => setParentDir(e.target.value)}
                    placeholder="~/Documents/My-Vaults"
                    className="flex-1 px-3 py-2 rounded-lg border mono text-xs"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                  />
                  <button
                    type="button"
                    onClick={() => void pickParent()}
                    className="px-3 py-2 rounded-lg border font-medium"
                    style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
                  >
                    {t('common.selectEllipsis')}
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('workspaceModal.nameLabel')}</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('workspaceModal.namePlaceholder')}
                  className="w-full px-3 py-2 rounded-lg border text-xs"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                />
                <p className="mt-1.5" style={{ color: 'var(--text-faint)' }}>
                  {t('workspaceModal.scaffoldHint')}
                </p>
              </div>

              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input type="checkbox" checked={initGit} onChange={(e) => setInitGit(e.target.checked)} />
                <span style={{ color: 'var(--text-main)' }}>{t('workspaceModal.initGit')}</span>
              </label>
            </>
          ) : (
            <div>
              <label className="block font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('workspaceModal.importRootLabel')}</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={importPath}
                  onChange={(e) => setImportPath(e.target.value)}
                  placeholder="~/Documents/My-Vaults/LLM-Wiki"
                  className="flex-1 px-3 py-2 rounded-lg border mono text-xs"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                />
                <button
                  type="button"
                  onClick={() => void pickImport()}
                  className="px-3 py-2 rounded-lg border font-medium"
                  style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
                >
                  {t('common.selectEllipsis')}
                </button>
              </div>
              <p className="mt-1.5" style={{ color: 'var(--text-faint)' }}>
                {t('workspaceModal.importHint')}
              </p>
            </div>
          )}

          {err && (
            <div className="p-2.5 rounded-lg text-xs" style={{ backgroundColor: 'var(--accent-red-soft)', color: 'var(--accent-red)' }}>
              {err}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border font-medium"
              style={{ borderColor: 'var(--border-main)', color: 'var(--text-main)' }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg text-white font-medium disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              {busy
                ? t('common.processing')
                : tab === 'create'
                  ? t('workspaceModal.createSubmit')
                  : t('workspaceModal.importSubmit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
