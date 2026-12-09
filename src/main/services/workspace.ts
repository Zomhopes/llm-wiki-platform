import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AppSettings, CreateWorkspaceInput, WorkspaceInfo } from '@shared/types'
import { DEFAULT_LANGUAGE, normalizeLanguage } from '@shared/i18n'
import { tMain } from './main-i18n'
import { buildAugmentedEnv } from './runtime-env'
import {
  BROKEN_LINK_DETECTOR_PY,
  buildClaudeMd,
  buildInitialIndexMd,
  buildInitialLogMd,
  buildSchemaMd,
  WIKI_HEALTH_CHECK_PY
} from '../templates/scaffold'
import { formatDateYYYYMMDD, pathCompareKey, resolveRealOrLexical, writeFileAtomic } from './safety'

const execFileAsync = promisify(execFile)

export const DEFAULT_VAULT_PATH = process.env.LLMWIKI_DEFAULT_VAULT?.trim() || ''

export function makeWorkspaceId(vaultPath: string): string {
  const resolved = resolveRealOrLexical(path.resolve(vaultPath))
  const canonical = process.platform === 'win32'
    ? resolved.replace(/^[a-z]:/i, (drive) => drive.toUpperCase())
    : resolved
  return crypto.createHash('sha1').update(canonical).digest('hex').slice(0, 12)
}

function getSettingsPath(stateDir: string): string {
  return path.join(stateDir, 'settings.json')
}

const NAV_TABS = ['dashboard', 'editor', 'raw', 'health', 'index', 'logs', 'opencode', 'settings'] as const
const UPDATABLE_PREFERENCE_KEYS = {
  language: ['zh-CN', 'en'],
  theme: ['light', 'dark', 'system'],
  syncMode: ['auto', 'queue'],
  defaultStartupTab: ['last', 'dashboard', 'editor'],
  lastActiveTab: NAV_TABS,
  externalEditor: ['obsidian', 'vscode', 'cursor', 'typora'],
  defaultEditorMode: ['crepe', 'source'],
  closeToTray: 'boolean',
  launchAtLogin: 'boolean',
  enableNotifications: 'boolean',
  rawDebounceMs: { min: 0, max: 60_000 },
  syncOverflowThreshold: { min: 1, max: 10_000 },
  maxSnapshots: { min: 0, max: 10_000 },
  ignoredRawDirs: 'paths'
} as const satisfies Partial<Record<keyof AppSettings, unknown>>

export function normalizePreferencePatch(input: unknown): Partial<AppSettings> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const source = input as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(UPDATABLE_PREFERENCE_KEYS) as (keyof typeof UPDATABLE_PREFERENCE_KEYS)[]) {
    if (!Object.hasOwn(source, key)) continue
    const value = source[key]
    const rule = UPDATABLE_PREFERENCE_KEYS[key]
    if (rule === 'boolean') {
      if (typeof value === 'boolean') result[key] = value
    } else if (rule === 'paths') {
      if (Array.isArray(value) && value.every((path) => typeof path === 'string')) {
        result[key] = [...new Set(value.map((path: string) => path.trim()).filter(Boolean))]
      }
    } else if ('min' in rule) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        result[key] = Math.max(rule.min, Math.min(rule.max, Math.floor(value)))
      }
    } else if ((rule as readonly unknown[]).includes(value)) {
      result[key] = value
    }
  }
  return result
}

export function loadSettings(stateDir: string, defaultOpenCodeSource: string): AppSettings {
  const settingsPath = getSettingsPath(stateDir)
  let loaded: Partial<AppSettings> = {}
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        loaded = parsed as Partial<AppSettings>
      } else {
        throw new Error('Invalid settings root type')
      }
    } catch {
      try {
        fs.copyFileSync(settingsPath, `${settingsPath}.corrupted.${Date.now()}.bak`)
      } catch {
        // ignore backup error
      }
      loaded = {}
    }
  }

  const workspaces: WorkspaceInfo[] = (Array.isArray(loaded.workspaces) ? loaded.workspaces : []).filter((w) => w && typeof w.path === 'string').map((w) => ({
    ...w,
    exists: fs.existsSync(w.path)
  }))

  // Auto-discover user's existing LLM Wiki on first launch
  if (workspaces.length === 0 && DEFAULT_VAULT_PATH && fs.existsSync(DEFAULT_VAULT_PATH)) {
    const now = new Date().toISOString()
    workspaces.push({
      id: makeWorkspaceId(DEFAULT_VAULT_PATH),
      name: 'LLM Wiki',
      path: DEFAULT_VAULT_PATH,
      createdAt: now,
      lastOpenedAt: now,
      exists: true
    })
  }

  const activeWorkspaceId =
    loaded.activeWorkspaceId && workspaces.some((w) => w.id === loaded.activeWorkspaceId)
      ? loaded.activeWorkspaceId
      : (workspaces[0]?.id ?? null)

  const settings: AppSettings = {
    language: normalizeLanguage(loaded.language),
    theme: 'system',
    syncMode: 'auto',
    closeToTray: true,
    launchAtLogin: false,
    rawDebounceMs: 5000,
    ignoredRawDirs: ['c/linux', 'c/xv6-riscv', '.git', 'node_modules'],
    opencodeSourcePath: typeof loaded.opencodeSourcePath === 'string' ? loaded.opencodeSourcePath : defaultOpenCodeSource,
    activeWorkspaceId,
    workspaces,
    enableNotifications: true,
    defaultStartupTab: 'dashboard',
    lastActiveTab: 'dashboard',
    syncOverflowThreshold: 20,
    externalEditor: 'obsidian',
    defaultEditorMode: 'crepe',
    maxSnapshots: 50,
    ...normalizePreferencePatch(loaded)
  }

  saveSettings(stateDir, settings)
  return settings
}

export function saveSettings(stateDir: string, settings: AppSettings): AppSettings {
  const settingsPath = getSettingsPath(stateDir)
  writeFileAtomic(settingsPath, JSON.stringify(settings, null, 2))
  return settings
}

export function renameWorkspace(
  stateDir: string,
  settings: AppSettings,
  workspaceId: string,
  name: string
): AppSettings {
  const cleanName = name.trim()
  if (!cleanName) throw new Error(tMain('err.workspace.nameRequired'))
  const workspaces = settings.workspaces.map((w) => (w.id === workspaceId ? { ...w, name: cleanName } : w))
  return saveSettings(stateDir, { ...settings, workspaces })
}

export function removeWorkspace(stateDir: string, settings: AppSettings, workspaceId: string): AppSettings {
  const workspaces = settings.workspaces.filter((w) => w.id !== workspaceId)
  const activeWorkspaceId =
    settings.activeWorkspaceId === workspaceId ? (workspaces[0]?.id ?? null) : settings.activeWorkspaceId
  return saveSettings(stateDir, { ...settings, workspaces, activeWorkspaceId })
}

export function resetAppPreferences(
  stateDir: string,
  settings: AppSettings,
  defaultOpenCodeSource: string
): AppSettings {
  const next: AppSettings = {
    language: DEFAULT_LANGUAGE,
    theme: 'system',
    syncMode: 'auto',
    closeToTray: true,
    launchAtLogin: false,
    rawDebounceMs: 5000,
    ignoredRawDirs: ['c/linux', 'c/xv6-riscv', '.git', 'node_modules'],
    opencodeSourcePath: settings.opencodeSourcePath || defaultOpenCodeSource,
    activeWorkspaceId: settings.activeWorkspaceId,
    workspaces: settings.workspaces,
    enableNotifications: true,
    defaultStartupTab: 'dashboard',
    lastActiveTab: 'dashboard',
    syncOverflowThreshold: 20,
    externalEditor: 'obsidian',
    defaultEditorMode: 'crepe',
    maxSnapshots: 50
  }
  return saveSettings(stateDir, next)
}

export function importWorkspace(stateDir: string, settings: AppSettings, targetDir: string): {
  settings: AppSettings
  workspace: WorkspaceInfo
} {
  const resolved = resolveRealOrLexical(path.resolve(targetDir))
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(tMain('err.workspace.directoryMissing', { path: resolved }))
  }
  const existing = settings.workspaces.find((w) => pathCompareKey(resolveRealOrLexical(path.resolve(w.path))) === pathCompareKey(resolved))
  const now = new Date().toISOString()
  let workspace: WorkspaceInfo
  if (existing) {
    existing.lastOpenedAt = now
    existing.exists = true
    workspace = existing
  } else {
    workspace = {
      id: makeWorkspaceId(resolved),
      name: path.basename(resolved),
      path: resolved,
      createdAt: now,
      lastOpenedAt: now,
      exists: true
    }
    settings.workspaces.push(workspace)
  }
  settings.activeWorkspaceId = workspace.id
  return { settings: saveSettings(stateDir, settings), workspace }
}

export async function createWorkspaceScaffold(
  stateDir: string,
  settings: AppSettings,
  input: CreateWorkspaceInput,
  getCurrentSettings: () => AppSettings = () => settings
): Promise<{ settings: AppSettings; workspace: WorkspaceInfo }> {
  const cleanName = input.name.trim()
  if (!cleanName || cleanName === '.' || cleanName === '..' || /[/:\\]/.test(cleanName)) {
    throw new Error(tMain('err.workspace.invalidVaultName'))
  }
  const parentDir = input.parentDir.trim()
  if (!parentDir || !path.isAbsolute(parentDir)) throw new Error(tMain('err.workspace.invalidParentDirectory'))
  if (process.platform === 'win32' && (/[<>:"|?*\x00-\x1f]/.test(cleanName) ||
    cleanName.endsWith('.') || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(cleanName))) {
    throw new Error(tMain('err.workspace.reservedVaultName'))
  }
  const targetDir = path.resolve(parentDir, cleanName)
  if (fs.existsSync(targetDir)) {
    const stat = fs.statSync(targetDir)
    if (!stat.isDirectory()) {
      throw new Error(tMain('err.workspace.destinationIsFile', { path: targetDir }))
    }
    if (fs.readdirSync(targetDir).length > 0) {
      throw new Error(tMain('err.workspace.destinationNotEmpty', { path: targetDir }))
    }
  }

  const today = formatDateYYYYMMDD()
  const dirs = [
    'raw',
    'wiki/maps',
    'wiki/entities',
    'wiki/concepts',
    'wiki/sources',
    'wiki/comparisons',
    'wiki/synthesis',
    'wiki/queries',
    'scripts'
  ]
  for (const d of dirs) {
    fs.mkdirSync(path.join(targetDir, d), { recursive: true })
  }

  fs.writeFileSync(path.join(targetDir, 'claude.md'), buildClaudeMd(cleanName, today), 'utf-8')
  fs.writeFileSync(path.join(targetDir, 'SCHEMA.md'), buildSchemaMd(today), 'utf-8')
  fs.writeFileSync(path.join(targetDir, 'index.md'), buildInitialIndexMd(cleanName, today), 'utf-8')
  fs.writeFileSync(path.join(targetDir, 'log.md'), buildInitialLogMd(cleanName, today), 'utf-8')

  const detectorPath = path.join(targetDir, 'scripts', 'broken-link-detector.py')
  const healthPath = path.join(targetDir, 'scripts', 'wiki-health-check.py')
  fs.writeFileSync(detectorPath, BROKEN_LINK_DETECTOR_PY, 'utf-8')
  fs.writeFileSync(healthPath, WIKI_HEALTH_CHECK_PY, 'utf-8')
  if (process.platform !== 'win32') {
    fs.chmodSync(detectorPath, 0o755)
    fs.chmodSync(healthPath, 0o755)
  }

  if (input.initGit) {
    try {
      const gitEnv = buildAugmentedEnv()
      await execFileAsync('git', ['init'], { cwd: targetDir, env: gitEnv })
      await execFileAsync('git', ['add', '-A'], { cwd: targetDir, env: gitEnv })
      await execFileAsync('git', ['commit', '-m', `chore: initialize ${cleanName} LLM Wiki scaffold`], {
        cwd: targetDir,
        env: gitEnv
      })
    } catch {
      // Git init is best-effort if user git config lacks name/email
    }
  }

  return importWorkspace(stateDir, getCurrentSettings(), targetDir)
}
