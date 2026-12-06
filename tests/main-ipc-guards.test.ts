import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  clampBoundsToVisibleDisplay,
  getExternalEditorTarget,
  isAllowedAppNavigation,
  isSafeExternalOpenPath,
  resolveWikiAsset
} from '../src/main/services/main-ipc-guards'
import { assertInsideVault, resolveRealOrLexical } from '../src/main/services/safety'
import { normalizePreferencePatch } from '../src/main/services/workspace'

const fixtures: string[] = []
afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

it('accepts only supported preference values and preserves workspace and source fields', () => {
  expect(normalizePreferencePatch({
    workspaces: [], activeWorkspaceId: 'other', opencodeSourcePath: '/other',
    language: 'en', theme: 'invalid', rawDebounceMs: -10, maxSnapshots: 25.9,
    enableNotifications: 'false', ignoredRawDirs: [' raw/cache ', '', 'raw/cache']
  })).toEqual({ language: 'en', rawDebounceMs: 0, maxSnapshots: 25, ignoredRawDirs: ['raw/cache'] })
})

it('keeps application navigation on the exact development origin or packaged entry', () => {
  const entry = 'file:///app/renderer/index.html'
  expect(isAllowedAppNavigation(entry + '#settings', entry)).toBe(true)
  expect(isAllowedAppNavigation('file:///app/renderer/other.html', entry)).toBe(false)
  expect(isAllowedAppNavigation('http://localhost:5173/raw', entry, 'http://localhost:5173')).toBe(true)
  expect(isAllowedAppNavigation('http://localhost:5174/raw', entry, 'http://localhost:5173')).toBe(false)
})

it('resolves Chinese asset names and keeps assets within the vault and its visible directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-ipc-'))
  fixtures.push(root)
  const vault = path.join(root, 'vault')
  const dirname = path.join(vault, 'raw/notes')
  fs.mkdirSync(dirname, { recursive: true })
  const asset = path.join(dirname, '封面.png')
  fs.writeFileSync(asset, '')
  expect(resolveWikiAsset(vault, 'wiki-asset://vault/' + encodeURIComponent('封面.png'), []))
    .toBe(resolveRealOrLexical(asset))
  expect(() => resolveWikiAsset(vault, 'wiki-asset://vault/notes%5Cimage.png', [])).toThrow()
  expect(assertInsideVault(path.parse(vault).root, vault)).toBe(resolveRealOrLexical(vault))
})

it.skipIf(process.platform === 'win32')('rejects a Raw directory pointing to another directory outside the vault', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-ipc-'))
  fixtures.push(root)
  const vault = path.join(root, 'vault')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(vault)
  fs.mkdirSync(outside)
  fs.symlinkSync(outside, path.join(vault, 'raw'), 'dir')
  expect(() => resolveWikiAsset(vault, 'wiki-asset://vault/cover.png', [])).toThrow()
})

it('clamps a restored window on a smaller secondary display and chooses platform-native editor commands', () => {
  const primary = { x: 0, y: 20, width: 1500, height: 1000 }
  const secondary = { x: -720, y: 20, width: 720, height: 600 }
  const result = clampBoundsToVisibleDisplay({ x: -500, y: 80, width: 1600, height: 900 }, primary, [secondary, primary])
  expect(result).toEqual(secondary)
  const file = path.resolve('notes/test page.md')
  expect(getExternalEditorTarget('vscode', 'darwin', file).command)
    .toEqual({ file: 'open', args: ['-a', 'Visual Studio Code', file] })
  expect(getExternalEditorTarget('cursor', 'win32', file).command)
    .toEqual({ file: 'cursor', args: [file] })
  expect(getExternalEditorTarget('typora', 'linux', file).command)
    .toEqual({ file: 'typora', args: [file] })
})

it('preserves UNC hostnames in editor URIs, normalizes NFD asset names, and restricts fallback open extensions', () => {
  const uncTarget = getExternalEditorTarget('vscode', 'win32', '\\\\fileserver\\share\\vault\\note.md')
  expect(uncTarget.uri).toContain('vscode://file')
  expect(uncTarget.uri).toContain('fileserver')

  expect(isSafeExternalOpenPath('/vault/wiki/note.md')).toBe(true)
  expect(isSafeExternalOpenPath('/vault/scripts/run.bat')).toBe(false)
  expect(isSafeExternalOpenPath('/vault/scripts/run.command')).toBe(false)
  expect(isSafeExternalOpenPath('/vault/scripts/tool.exe')).toBe(false)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-nfd-'))
  fixtures.push(root)
  const rawDir = path.join(root, 'raw/notes')
  fs.mkdirSync(rawDir, { recursive: true })
  const nfdName = 'cafe\u0301.png'
  const nfcName = 'caf\u00e9.png'
  const asset = path.join(rawDir, nfdName)
  fs.writeFileSync(asset, '')
  expect(resolveWikiAsset(root, 'wiki-asset://vault/' + encodeURIComponent(nfcName), []))
    .toBe(resolveRealOrLexical(asset))
})
