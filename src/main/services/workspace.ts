import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AppSettings, CreateWorkspaceInput, WorkspaceInfo } from '@shared/types'
import { DEFAULT_LANGUAGE, normalizeLanguage } from '@shared/i18n'
import { buildAugmentedEnv } from './runtime-env'
import {
  BROKEN_LINK_DETECTOR_PY,
  buildClaudeMd,
  buildInitialIndexMd,
  buildInitialLogMd,
  buildSchemaMd,
  WIKI_HEALTH_CHECK_PY
} from '../templates/scaffold'
import { formatDateYYYYMMDD, resolveRealOrLexical, writeFileAtomic } from './safety'

const execFileAsync = promisify(execFile)

export const DEFAULT_VAULT_PATH = process.env.LLMWIKI_DEFAULT_VAULT?.trim() || ''

export function makeWorkspaceId(vaultPath: string): string {
  return crypto.createHash('sha1').update(resolveRealOrLexical(path.resolve(vaultPath))).digest('hex').slice(0, 12)
}

function getSettingsPath(stateDir: string): string {
  return path.join(stateDir, 'settings.json')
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

  const workspaces: WorkspaceInfo[] = (loaded.workspaces ?? []).map((w) => ({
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
    theme: loaded.theme ?? 'system',
    syncMode: loaded.syncMode ?? 'auto',
    closeToTray: loaded.closeToTray ?? true,
    launchAtLogin: loaded.launchAtLogin ?? false,
    rawDebounceMs: loaded.rawDebounceMs ?? 5000,
    ignoredRawDirs: loaded.ignoredRawDirs ?? ['c/linux', 'c/xv6-riscv', '.git', 'node_modules'],
    opencodeSourcePath: loaded.opencodeSourcePath ?? defaultOpenCodeSource,
    activeWorkspaceId,
    workspaces,
    enableNotifications: loaded.enableNotifications ?? true,
    defaultStartupTab: loaded.defaultStartupTab ?? 'dashboard',
    lastActiveTab: loaded.lastActiveTab ?? 'dashboard',
    syncOverflowThreshold:
      typeof loaded.syncOverflowThreshold === 'number' && loaded.syncOverflowThreshold > 0
        ? loaded.syncOverflowThreshold
        : 20,
    externalEditor: loaded.externalEditor ?? 'obsidian',
    defaultEditorMode: loaded.defaultEditorMode ?? 'crepe',
    maxSnapshots: typeof loaded.maxSnapshots === 'number' && loaded.maxSnapshots >= 0 ? loaded.maxSnapshots : 50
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
  if (!cleanName) throw new Error('工作区名称不能为空')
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
    throw new Error(`目录不存在：${resolved}`)
  }
  const existing = settings.workspaces.find((w) => resolveRealOrLexical(path.resolve(w.path)) === resolved)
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
  input: CreateWorkspaceInput
): Promise<{ settings: AppSettings; workspace: WorkspaceInfo }> {
  const cleanName = input.name.trim()
  if (!cleanName || cleanName === '.' || cleanName === '..' || /[/:\\]/.test(cleanName)) {
    throw new Error('知识库名称不能为空、不能为 . / .. 且不能包含斜杠')
  }
  const targetDir = path.resolve(input.parentDir, cleanName)
  if (fs.existsSync(targetDir)) {
    const stat = fs.statSync(targetDir)
    if (!stat.isDirectory()) {
      throw new Error(`目标路径已存在同名文件：${targetDir}`)
    }
    if (fs.readdirSync(targetDir).length > 0) {
      throw new Error(`目标目录已存在且非空：${targetDir}`)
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

  return importWorkspace(stateDir, settings, targetDir)
}
