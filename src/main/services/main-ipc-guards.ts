import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ExternalEditorApp } from '@shared/types'
import { isIgnoredRawRel } from './raw-manager'
import { assertInsideVault, normalizeRelPath, resolveRealOrLexical } from './safety'

const ALLOWED_ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico', '.pdf'])
const SAFE_EXTERNAL_OPEN_EXTS = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.csv', '.pdf',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico'
])

export function isSafeExternalOpenPath(absPath: string): boolean {
  return SAFE_EXTERNAL_OPEN_EXTS.has(path.extname(absPath).toLowerCase())
}

function isHiddenPath(relativePath: string): boolean {
  return relativePath.split('/').some((part) => !part || part.startsWith('.'))
}

export function resolveWikiAsset(root: string, requestUrl: string, ignoredRawDirs: string[]): string | null {
  const url = new URL(requestUrl)
  const encoded = url.hostname === 'vault'
    ? url.pathname.slice(1)
    : url.hostname + url.pathname
  const rel = decodeURIComponent(encoded)
  if (rel.includes('\\') || rel.includes('\0') || isHiddenPath(rel) ||
    !ALLOWED_ASSET_EXTS.has(path.extname(rel).toLowerCase())) {
    throw new Error('Invalid asset path')
  }
  const realRoot = resolveRealOrLexical(root)
  const findFile = (candidate: string) => {
    const abs = assertInsideVault(realRoot, candidate)
    if (isHiddenPath(normalizeRelPath(path.relative(realRoot, abs))) ||
      !ALLOWED_ASSET_EXTS.has(path.extname(abs).toLowerCase())) return null
    return fs.statSync(abs, { throwIfNoEntry: false })?.isFile() ? abs : null
  }

  for (const candidate of [rel, path.join('raw', rel)]) {
    const found = findFile(candidate)
    if (found) return found
  }

  const baseName = path.basename(rel).normalize('NFC').toLowerCase()
  const rawDir = assertInsideVault(realRoot, 'raw')
  if (isHiddenPath(normalizeRelPath(path.relative(realRoot, rawDir)))) return null
  const stack = fs.existsSync(rawDir) ? [rawDir] : []
  while (stack.length > 0) {
    const dir = stack.pop()!
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const abs = path.join(dir, entry.name)
      if (isIgnoredRawRel(normalizeRelPath(path.relative(rawDir, abs)), ignoredRawDirs)) continue
      if (entry.isDirectory()) stack.push(abs)
      else if (entry.isFile() && entry.name.normalize('NFC').toLowerCase() === baseName) {
        const found = findFile(abs)
        if (found) return found
      }
    }
  }
  return null
}

export function clampBoundsToVisibleDisplay(
  bounds: Electron.Rectangle | null,
  primary: Electron.Rectangle,
  displayWorkAreas: Electron.Rectangle[]
): {
  width: number
  height: number
  x?: number
  y?: number
} {
  const defaultWidth = 1360
  const defaultHeight = 860
  if (!bounds) return { width: Math.min(defaultWidth, primary.width), height: Math.min(defaultHeight, primary.height) }

  const width = Math.max(1080, bounds.width || defaultWidth)
  const height = Math.max(700, bounds.height || defaultHeight)

  const targetDisplay = displayWorkAreas.find((wa) => {
    const overlapX = Math.min(bounds.x + width, wa.x + wa.width) - Math.max(bounds.x, wa.x)
    const overlapY = Math.min(bounds.y + height, wa.y + wa.height) - Math.max(bounds.y, wa.y)
    const topBarVisible = bounds.y >= wa.y - 10 && bounds.y < wa.y + wa.height - 40
    return overlapX >= 120 && overlapY >= 120 && topBarVisible
  })

  if (targetDisplay) {
    const wa = targetDisplay
    const fitWidth = Math.min(width, wa.width)
    const fitHeight = Math.min(height, wa.height)
    return {
      width: fitWidth,
      height: fitHeight,
      x: Math.max(wa.x, Math.min(bounds.x, wa.x + wa.width - fitWidth)),
      y: Math.max(wa.y, Math.min(bounds.y, wa.y + wa.height - fitHeight))
    }
  }
  return {
    width: Math.min(width, primary.width),
    height: Math.min(height, primary.height)
  }
}

export function isAllowedAppNavigation(target: string, appEntry: string, devEntry?: string): boolean {
  try {
    const url = new URL(target)
    if (devEntry) return url.origin === new URL(devEntry).origin && ['http:', 'https:'].includes(url.protocol)
    url.hash = ''
    url.search = ''
    return url.href === appEntry
  } catch {
    return false
  }
}

export function getExternalEditorTarget(
  editor: ExternalEditorApp,
  platform: NodeJS.Platform,
  abs: string
): { command?: { file: string; args: string[] }; uri?: string } {
  if (editor === 'obsidian') return { uri: 'obsidian://open?path=' + encodeURIComponent(abs) }
  const editorInfo = {
    vscode: { app: 'Visual Studio Code', cli: 'code', scheme: 'vscode' },
    cursor: { app: 'Cursor', cli: 'cursor', scheme: 'cursor' },
    typora: { app: 'Typora', cli: 'typora', scheme: null }
  }[editor]
  if (platform === 'darwin') return { command: { file: 'open', args: ['-a', editorInfo.app, abs] } }
  let uri: string | undefined
  if (editorInfo.scheme) {
    const fileUrl = pathToFileURL(abs)
    const hostPrefix = fileUrl.hostname ? `//${fileUrl.hostname}` : ''
    uri = `${editorInfo.scheme}://file${hostPrefix}${fileUrl.pathname}`
  }
  return { command: { file: editorInfo.cli, args: [abs] }, uri }
}
