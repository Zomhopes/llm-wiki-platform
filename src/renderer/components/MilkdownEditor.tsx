import React, { useEffect, useRef, useState } from 'react'
import type { Crepe } from '@milkdown/crepe'
import type { EditorView } from '@codemirror/view'
import yaml from 'js-yaml'
import { normalizeFrontmatter, splitMarkdownFrontmatter } from '@shared/markdown-frontmatter'
import { postprocessWikilinkImages, preprocessWikilinkImages } from '@shared/wiki-images'
import { restoreSyntaxFromCrepe } from '@shared/markdown-syntax'
import type { DefaultEditorMode, WikiFrontmatter } from '@shared/types'
import { Code2, Eye, RefreshCw, Save, Sparkles } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'

interface MilkdownEditorProps {
  fileKey: string
  reloadVersion?: number
  relPath: string
  frontmatter: WikiFrontmatter
  initialBody: string
  initialRawContent: string
  isDark: boolean
  defaultMode?: DefaultEditorMode
  readOnlyProps?: boolean
  externalModified: boolean
  onReloadExternal: () => void
  onSave: (payload: {
    frontmatter: WikiFrontmatter
    body: string
    rawContent?: string
    fromCrepe: boolean
  }) => Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  onToast?: (msg: string) => void
  onOpenWikiLink?: (target: string) => void
  onRefineWithOpenCode?: () => void
}

function buildSourceWithFrontmatter(fm: WikiFrontmatter, body: string, hadOriginalFm: boolean): string {
  const cleanBody = body.replace(/\r\n/g, '\n').replace(/^\n+/, '')
  const cleanFm: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fm)) {
    if (v !== undefined) cleanFm[k] = v
  }
  if (!hadOriginalFm && Object.keys(cleanFm).length === 0) {
    return cleanBody.endsWith('\n') || cleanBody === '' ? cleanBody : cleanBody + '\n'
  }
  if (Object.keys(cleanFm).length === 0) {
    return cleanBody.endsWith('\n') || cleanBody === '' ? cleanBody : cleanBody + '\n'
  }
  const dumped = yaml.dump(cleanFm, { lineWidth: 120, noRefs: true, flowLevel: 1 }).trimEnd()
  const tail = cleanBody ? `\n${cleanBody.endsWith('\n') ? cleanBody : cleanBody + '\n'}` : '\n'
  return `---\n${dumped}\n---${tail}`
}

function splitRawSourceForCrepe(raw: string): {
  fm: WikiFrontmatter
  body: string
  hasFm: boolean
  invalidYaml?: boolean
} {
  const { yamlBlock, body } = splitMarkdownFrontmatter(raw)
  if (yamlBlock === undefined) return { fm: {}, body, hasFm: false }
  try {
    const loaded = yaml.load(yamlBlock)
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      return { fm: normalizeFrontmatter(loaded as Record<string, unknown>), body, hasFm: true }
    }
    if (loaded === null || loaded === undefined) {
      return { fm: {}, body, hasFm: true }
    }
    return { fm: {}, body, hasFm: true, invalidYaml: true }
  } catch {
    return { fm: {}, body, hasFm: true, invalidYaml: true }
  }
}

export const MilkdownEditor: React.FC<MilkdownEditorProps> = ({
  fileKey,
  reloadVersion = 0,
  relPath,
  frontmatter,
  initialBody,
  initialRawContent,
  isDark,
  defaultMode = 'crepe',
  readOnlyProps = false,
  externalModified,
  onReloadExternal,
  onSave,
  onDirtyChange,
  onToast,
  onOpenWikiLink,
  onRefineWithOpenCode
}) => {
  const { t } = useI18n()
  const [mode, setMode] = useState<'crepe' | 'source'>(defaultMode)
  const [fm, setFm] = useState<WikiFrontmatter>(frontmatter)
  const [body, setBody] = useState<string>(initialBody)
  const [rawSource, setRawSource] = useState<string>(initialRawContent)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [engineLoading, setEngineLoading] = useState(false)
  const [tagsInput, setTagsInput] = useState((frontmatter.tags ?? []).join(', '))

  const crepeContainerRef = useRef<HTMLDivElement | null>(null)
  const crepeInstanceRef = useRef<Crepe | null>(null)
  const cmContainerRef = useRef<HTMLDivElement | null>(null)
  const cmViewRef = useRef<EditorView | null>(null)
  const savingRef = useRef(false)
  const editRevisionRef = useRef(0)
  const mountedRef = useRef(false)
  const lastSavedMdRef = useRef<string | null>(null)
  const savingMdRef = useRef<string | null>(null)
  const hadOriginalFmRef = useRef(/^---\r?\n/.test(initialRawContent.replace(/^\uFEFF/, '')))

  const propsRef = useRef({ frontmatter, initialBody, initialRawContent, defaultMode })
  propsRef.current = { frontmatter, initialBody, initialRawContent, defaultMode }

  const latestRef = useRef({ fm, body, rawSource, mode, dirty, tagsInput, onSave, onToast, onDirtyChange })
  latestRef.current = { fm, body, rawSource, mode, dirty, tagsInput, onSave, onToast, onDirtyChange }

  const markDirty = (next: boolean) => {
    if (next) editRevisionRef.current++
    setDirty(next)
    latestRef.current.onDirtyChange?.(next)
  }

  // Ensure editor dirty flag is cleared when unmounting
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      editRevisionRef.current++
      latestRef.current.onDirtyChange?.(false)
    }
  }, [])

  // Reset only when fileKey or explicit reloadVersion changes
  useEffect(() => {
    editRevisionRef.current++
    lastSavedMdRef.current = null
    const p = propsRef.current
    hadOriginalFmRef.current = /^---\r?\n/.test(p.initialRawContent.replace(/^\uFEFF/, ''))
    setMode(p.defaultMode)
    setFm(p.frontmatter)
    setBody(p.initialBody)
    setRawSource(p.initialRawContent)
    setTagsInput((p.frontmatter.tags ?? []).join(', '))
    setDirty(false)
    onDirtyChange?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey, reloadVersion])

  // Mount Milkdown Crepe on demand when in crepe mode
  useEffect(() => {
    if (mode !== 'crepe' || !crepeContainerRef.current) return
    const container = crepeContainerRef.current
    const wrapper = document.createElement('div')
    container.innerHTML = ''
    container.appendChild(wrapper)
    let cancelled = false
    let localCrepe: Crepe | null = null
    let created = false
    setEngineLoading(true)

    void import('@milkdown/crepe')
      .then(async ({ Crepe }) => {
        if (cancelled) return
        const crepe = new Crepe({
          root: wrapper,
          defaultValue: preprocessWikilinkImages(latestRef.current.body)
        })
        localCrepe = crepe

        crepe.on((listener) => {
          listener.markdownUpdated((_ctx, md, prev) => {
            if (md !== prev && !cancelled) {
              const clean = postprocessWikilinkImages(md)
              setBody(clean)
              if (
                clean === savingMdRef.current ||
                (lastSavedMdRef.current !== null && clean === lastSavedMdRef.current)
              ) {
                return
              }
              lastSavedMdRef.current = null
              markDirty(true)
            }
          })
        })

        await crepe.create()
        created = true
        if (cancelled) {
          await crepe.destroy().catch(() => undefined)
          wrapper.remove()
          return
        }
        crepeInstanceRef.current = crepe
        setEngineLoading(false)
      })
      .catch((err) => {
        if (!cancelled) setEngineLoading(false)
        console.error('[MilkdownEditor] crepe create failed:', err)
      })

    return () => {
      cancelled = true
      if (created && localCrepe) {
        if (crepeInstanceRef.current === localCrepe) {
          crepeInstanceRef.current = null
        }
        void localCrepe.destroy().catch(() => undefined)
      }
      wrapper.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey, reloadVersion, mode])

  // Mount CodeMirror 6 on demand when in source mode
  useEffect(() => {
    if (mode !== 'source' || !cmContainerRef.current) return
    const container = cmContainerRef.current
    const wrapper = document.createElement('div')
    wrapper.style.height = '100%'
    container.innerHTML = ''
    container.appendChild(wrapper)
    let cancelled = false
    let localView: EditorView | null = null
    setEngineLoading(true)

    void Promise.all([
      import('codemirror'),
      import('@codemirror/view'),
      import('@codemirror/state'),
      import('@codemirror/lang-markdown'),
      import('@codemirror/theme-one-dark')
    ])
      .then(([{ basicSetup }, { EditorView }, { EditorState }, { markdown }, { oneDark }]) => {
        if (cancelled) return
        const extensions = [
          basicSetup,
          markdown(),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !cancelled) {
              setRawSource(update.state.doc.toString())
              markDirty(true)
            }
          }),
          EditorView.theme({
            '&': { height: '100%', fontSize: '13px', fontFamily: '"SF Mono", ui-monospace, Menlo, monospace' },
            '.cm-scroller': { overflow: 'auto', padding: '16px' }
          })
        ]
        if (isDark) extensions.push(oneDark)

        const view = new EditorView({
          state: EditorState.create({ doc: latestRef.current.rawSource, extensions }),
          parent: wrapper
        })
        localView = view
        cmViewRef.current = view
        setEngineLoading(false)
      })
      .catch((err) => {
        if (!cancelled) setEngineLoading(false)
        console.error('[MilkdownEditor] codemirror create failed:', err)
      })

    return () => {
      cancelled = true
      if (localView) {
        localView.destroy()
        if (cmViewRef.current === localView) {
          cmViewRef.current = null
        }
      }
      wrapper.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey, reloadVersion, mode, isDark])

  const handleToggleMode = () => {
    const cur = latestRef.current
    if (cur.mode === 'crepe') {
      const liveMd = crepeInstanceRef.current
        ? restoreSyntaxFromCrepe(postprocessWikilinkImages(crepeInstanceRef.current.getMarkdown()))
        : cur.body
      const parsedTags = cur.tagsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const nextFm: WikiFrontmatter = readOnlyProps ? cur.fm : { ...cur.fm, tags: parsedTags }
      const nextRaw = buildSourceWithFrontmatter(nextFm, liveMd, hadOriginalFmRef.current)
      setBody(liveMd)
      setFm(nextFm)
      setRawSource(nextRaw)
      setMode('source')
    } else {
      const liveRaw = cmViewRef.current ? cmViewRef.current.state.doc.toString() : cur.rawSource
      const parsed = splitRawSourceForCrepe(liveRaw)
      if (parsed.invalidYaml) {
        cur.onToast?.(t('milkdown.invalidYaml'))
        return
      }
      setRawSource(liveRaw)
      if (parsed.hasFm) {
        hadOriginalFmRef.current = true
        setFm(parsed.fm)
        setTagsInput(Array.isArray(parsed.fm.tags) ? parsed.fm.tags.join(', ') : '')
      } else {
        hadOriginalFmRef.current = false
        setFm({})
        setTagsInput('')
      }
      setBody(parsed.body)
      setMode('crepe')
    }
  }

  const handleSave = async () => {
    if (savingRef.current) return
    const cur = latestRef.current
    const saveRev = editRevisionRef.current
    let savedMarkdown: string | undefined
    const readLiveMarkdown = () => crepeInstanceRef.current
      ? postprocessWikilinkImages(crepeInstanceRef.current.getMarkdown())
      : latestRef.current.body
    savingRef.current = true
    setSaving(true)
    try {
      const parsedTags = cur.tagsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const nextFm: WikiFrontmatter = readOnlyProps ? cur.fm : { ...cur.fm, tags: parsedTags }

      if (cur.mode === 'source') {
        const liveRaw = cmViewRef.current ? cmViewRef.current.state.doc.toString() : cur.rawSource
        await cur.onSave({
          frontmatter: nextFm,
          body: cur.body,
          rawContent: liveRaw,
          fromCrepe: false
        })
      } else {
        savedMarkdown = readLiveMarkdown()
        savingMdRef.current = savedMarkdown
        await cur.onSave({
          frontmatter: nextFm,
          body: savedMarkdown,
          fromCrepe: true
        })
      }
      if (mountedRef.current && editRevisionRef.current === saveRev &&
        (savedMarkdown === undefined || readLiveMarkdown() === savedMarkdown)) {
        lastSavedMdRef.current = savedMarkdown ?? null
        if (savedMarkdown !== undefined) setBody(savedMarkdown)
        markDirty(false)
      }
    } catch (err: unknown) {
      if (mountedRef.current) cur.onToast?.(t('milkdown.saveFailed', { error: err instanceof Error ? err.message : String(err) }))
    } finally {
      savingMdRef.current = null
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleSaveRef = useRef(handleSave)
  handleSaveRef.current = handleSave

  // Cmd+S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSaveRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [fileKey])

  // Allow clicking [[wikilinks]] inside Crepe preview
  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onOpenWikiLink) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const target = e.target as HTMLElement
    if (target?.textContent) {
      const m = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/.exec(target.textContent)
      if (m && (e.metaKey || e.altKey)) {
        e.preventDefault()
        onOpenWikiLink(m[1].trim())
      }
    }
  }

  return (
    <div className="flex flex-col h-full rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }}>
      {/* Top Toolbar */}
      <div className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-subtle)' }}>
        <div className="flex items-center gap-2 min-w-0">
          <span className="mono text-xs truncate font-medium" style={{ color: 'var(--text-main)' }}>
            {relPath}
          </span>
          {dirty && (
            <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-md font-medium" style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
              {t('milkdown.unsavedBadge')}
            </span>
          )}
          <span className="hidden xl:inline text-[11px]" style={{ color: 'var(--text-faint)' }}>
            {t('milkdown.shortcutsHint')}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onRefineWithOpenCode && (
            <button
              onClick={onRefineWithOpenCode}
              className="px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1 hover:opacity-85 transition"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--accent-blue)' }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              {t('milkdown.refineWithOpenCode')}
            </button>
          )}
          <button
            onClick={handleToggleMode}
            className="px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1 hover:opacity-85 transition"
            style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
          >
            {mode === 'crepe' ? <Code2 className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {mode === 'crepe' ? t('milkdown.sourceMode') : t('milkdown.crepeMode')}
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={saving}
            className="px-3 py-1 rounded-lg text-xs font-medium text-white flex items-center gap-1 disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent-blue)' }}
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </div>

      {/* External Obsidian change conflict bar */}
      {externalModified && (
        <div
          className="px-4 py-2 border-b flex items-center justify-between gap-2 text-xs"
          style={{ backgroundColor: 'var(--accent-amber-soft)', borderColor: 'var(--border-main)', color: 'var(--accent-amber)' }}
        >
          <span>{t('milkdown.externalModified')}</span>
          <div className="flex items-center gap-2">
            <button
              onClick={onReloadExternal}
              className="px-2 py-0.5 rounded font-medium flex items-center gap-1 border"
              style={{ borderColor: 'var(--accent-amber)', backgroundColor: 'var(--bg-surface)' }}
            >
              <RefreshCw className="w-3 h-3" /> {t('milkdown.reload')}
            </button>
          </div>
        </div>
      )}

      {/* Obsidian-style Properties Bar (Crepe mode) */}
      {mode === 'crepe' && !readOnlyProps && (
        <div
          className="px-6 py-2.5 border-b grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs"
          style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <div className="flex items-center gap-1.5">
            <span style={{ color: 'var(--text-faint)' }}>type</span>
            <select
              value={String(fm.type ?? 'concept')}
              onChange={(e) => {
                setFm({ ...fm, type: e.target.value })
                markDirty(true)
              }}
              className="px-2 py-0.5 rounded border text-xs mono flex-1"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
            >
              {['entity', 'concept', 'source', 'comparison', 'synthesis', 'query', 'internal'].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span style={{ color: 'var(--text-faint)' }}>confidence</span>
            <select
              value={String(fm.confidence ?? 'medium')}
              onChange={(e) => {
                setFm({ ...fm, confidence: e.target.value })
                markDirty(true)
              }}
              className="px-2 py-0.5 rounded border text-xs mono flex-1"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
            >
              <option value="high">high</option>
              <option value="medium">medium</option>
              <option value="low">low</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 col-span-2 lg:col-span-1">
            <span style={{ color: 'var(--text-faint)' }}>tags</span>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => {
                setTagsInput(e.target.value)
                markDirty(true)
              }}
              placeholder="tag1, tag2"
              className="px-2 py-0.5 rounded border text-xs mono flex-1 min-w-0"
              style={{ borderColor: 'var(--border-main)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-main)' }}
            />
          </div>

          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={fm.archived === true}
              onChange={(e) => {
                setFm({ ...fm, archived: e.target.checked ? true : undefined })
                markDirty(true)
              }}
            />
            <span style={{ color: 'var(--text-muted)' }}>archived</span>
            <span className="ml-auto mono text-[11px]" style={{ color: 'var(--text-faint)' }}>
              {fm.updated ? `upd ${fm.updated}` : ''}
            </span>
          </label>
        </div>
      )}

      {/* Editor Surface */}
      <div className="flex-1 overflow-y-auto relative" onClick={handleContainerClick}>
        {engineLoading && (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center text-xs pointer-events-none"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-faint)' }}
          >
            {t('milkdown.loadingEditor')}
          </div>
        )}
        {mode === 'crepe' ? (
          <div ref={crepeContainerRef} className="min-h-full" />
        ) : (
          <div ref={cmContainerRef} className="h-full" style={{ backgroundColor: isDark ? '#282c34' : 'var(--bg-surface)' }} />
        )}
      </div>
    </div>
  )
}
