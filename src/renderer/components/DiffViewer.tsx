import React from 'react'
import { useI18n } from '../i18n/I18nContext'

interface DiffViewerProps {
  diffText: string
  emptyText?: string
  variant?: 'dark' | 'adaptive'
  title?: string
  maxHeightClass?: string
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  diffText,
  emptyText,
  variant = 'dark',
  title,
  maxHeightClass = 'max-h-[480px]'
}) => {
  const { t } = useI18n()
  const resolvedEmptyText = emptyText ?? t('diff.defaultEmpty')
  const isAdaptive = variant === 'adaptive'

  if (!diffText.trim()) {
    return (
      <div
        className="rounded-xl p-5 mono text-xs border"
        style={
          isAdaptive
            ? {
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-main)',
                color: 'var(--accent-green)'
              }
            : {
                backgroundColor: 'var(--term-bg)',
                borderColor: 'var(--term-border)',
                color: '#86EFAC'
              }
        }
      >
        {resolvedEmptyText}
      </div>
    )
  }

  const lines = diffText.split('\n')

  return (
    <div
      className="rounded-xl overflow-hidden border"
      style={
        isAdaptive
          ? { backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-main)' }
          : { backgroundColor: 'var(--term-bg)', borderColor: 'var(--term-border)' }
      }
    >
      <div
        className="px-4 py-2 border-b flex items-center justify-between text-xs mono"
        style={
          isAdaptive
            ? {
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-main)',
                color: 'var(--text-muted)'
              }
            : {
                backgroundColor: 'var(--term-header)',
                borderColor: 'var(--term-border)',
                color: '#A1A1AA'
              }
        }
      >
        <span className="truncate">
          {title ?? (isAdaptive ? t('diff.defaultAdaptiveTitle') : t('diff.defaultDarkTitle'))}
        </span>
        <span className="shrink-0">{t('diff.linesCount', { count: lines.length })}</span>
      </div>
      <div className={`p-3 mono text-xs leading-6 overflow-x-auto ${maxHeightClass} overflow-y-auto`}>
        {(() => {
          let inHunk = false
          return lines.map((line, i) => {
            let bg = 'transparent'
            let color = isAdaptive ? 'var(--text-main)' : '#D4D4D8'
            if (line.startsWith('@@')) {
              inHunk = true
              bg = isAdaptive ? 'var(--accent-blue-soft)' : 'rgba(59, 130, 246, 0.14)'
              color = isAdaptive ? 'var(--accent-blue)' : '#60A5FA'
            } else if (!inHunk && (line.startsWith('+++') || line.startsWith('---') || line.startsWith('Index:') || line.startsWith('==='))) {
              color = isAdaptive ? 'var(--text-muted)' : '#93C5FD'
            } else if (inHunk && line.startsWith('+')) {
              bg = isAdaptive ? 'var(--accent-green-soft)' : 'rgba(34, 197, 94, 0.14)'
              color = isAdaptive ? 'var(--accent-green)' : '#86EFAC'
            } else if (inHunk && line.startsWith('-')) {
              bg = isAdaptive ? 'var(--accent-red-soft)' : 'rgba(239, 68, 68, 0.15)'
              color = isAdaptive ? 'var(--accent-red)' : '#FCA5A5'
            }
            return (
              <div key={i} className="px-2 rounded whitespace-pre" style={{ backgroundColor: bg, color }}>
                <span
                  className="inline-block w-9 select-none text-right pr-3"
                  style={{ color: isAdaptive ? 'var(--text-faint)' : '#52525B' }}
                >
                  {i + 1}
                </span>
                {line || ' '}
              </div>
            )
          })
        })()}
      </div>
    </div>
  )
}
