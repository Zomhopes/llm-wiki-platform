import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  protocol,
  screen,
  shell,
  Tray
} from 'electron'
import { pathToFileURL } from 'node:url'
import type {
  AppendLogInput,
  AppSettings,
  CreateWorkspaceInput,
  OpenCodeApiStyle,
  OpenCodeConfigData,
  OpenCodeTemplate,
  RawBatchImportItemResult,
  RawBatchImportResult,
  RawIngestCommitInput,
  RunOpenCodeTaskInput,
  SaveCustomOpenCodeTaskInput,
  WorkspaceInfo
} from '@shared/types'
import { translate } from '@shared/i18n'
import {
  detectBundledWinRuntime,
  resolveBundledOpenCodeBin,
  setBundledRuntimePaths
} from './services/runtime-env'
import {
  assertInsideVault,
  assertMaintenanceWritable,
  assertRawAttachmentPath,
  assertRawMarkdownPath,
  emptyTrash,
  listSnapshots,
  listTrash,
  manualGitCommit,
  normalizeRelPath,
  peekTrashItem,
  resolveRealOrLexical,
  restoreSnapshot,
  setDefaultMaxSnapshots
} from './services/safety'
import { parseMarkdownDoc, restoreSyntaxFromCrepe, serializeMarkdownDoc } from './services/markdown-codec'
import {
  archiveRawAttachment,
  assertSafePublicUrl,
  convertLocalFileToMarkdown,
  fetchWebUrlToMarkdown,
  isSupportedIngestFile,
  resolveUniqueRawMarkdownRel
} from './services/raw-ingest'
import {
  appendManualLogEntry,
  applyIndexSync,
  archiveWikiPage,
  getLogDocument,
  getOverviewStats,
  listWikiPages,
  previewIndexSync,
  readWikiPage,
  runWikiHealthCheck,
  saveWikiPage,
  searchVaultBM25
} from './services/wiki-engine'
import {
  deleteRawFileToTrash,
  detectExternalRawChanges,
  getRawTree,
  isIgnoredRawRel,
  previewRawDeleteImpact,
  readRawFileDetail,
  restoreDeletedRawFile,
  writeRawMarkdownFile
} from './services/raw-manager'
import { globalWriteQueue, RawWatcherManager } from './services/raw-sync'
import { OpenCodeManager } from './services/opencode-manager'
import {
  createWorkspaceScaffold,
  importWorkspace,
  loadSettings,
  removeWorkspace,
  renameWorkspace,
  resetAppPreferences,
  saveSettings
} from './services/workspace'

const execFileAsync = promisify(execFile)

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'wiki-asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true }
  }
])

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let hasUnsavedEditorChanges = false
let lastWindowBounds: Electron.Rectangle | null = null
let refreshTrayMenu: (() => void) | null = null

const stateDir = app.getPath('userData')
const isPackaged = app.isPackaged
const projectRoot = path.resolve(__dirname, '../..')

const defaultOpenCodeSource = path.join(projectRoot, 'opencode-dev')
const bundledOpenCodeBin = resolveBundledOpenCodeBin(isPackaged, projectRoot, process.resourcesPath)
if (process.platform === 'win32') {
  setBundledRuntimePaths(detectBundledWinRuntime(isPackaged, projectRoot, process.resourcesPath))
}
const buildOpenCodeScript = isPackaged
  ? path.join(process.resourcesPath, 'scripts', 'build-opencode.sh')
  : path.join(projectRoot, 'scripts', 'build-opencode.sh')
const appIconPngPath = isPackaged
  ? path.join(process.resourcesPath, 'icon.png')
  : path.join(projectRoot, 'build', 'icon.png')
const appIconIcoPath = isPackaged
  ? path.join(process.resourcesPath, 'icon.ico')
  : path.join(projectRoot, 'build', 'icon.ico')
const appIconPath =
  process.platform === 'win32' && fs.existsSync(appIconIcoPath) ? appIconIcoPath : appIconPngPath
const trayIconPath =
  process.platform === 'darwin'
    ? isPackaged
      ? path.join(process.resourcesPath, 'trayTemplate.png')
      : path.join(projectRoot, 'resources', 'trayTemplate.png')
    : appIconPngPath

let settings: AppSettings = loadSettings(stateDir, defaultOpenCodeSource)
setDefaultMaxSnapshots(settings.maxSnapshots)

function getActiveWorkspace(): WorkspaceInfo {
  const ws =
    settings.workspaces.find((w) => w.id === settings.activeWorkspaceId) ?? settings.workspaces[0]
  if (!ws || !fs.existsSync(ws.path)) {
    throw new Error(translate(settings.language, 'main.noActiveWorkspace'))
  }
  return ws
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

const openCodeManager = new OpenCodeManager(
  stateDir,
  bundledOpenCodeBin,
  (ev) => {
    sendToRenderer('opencode:stream', ev)
  },
  (running) => {
    if (running) rawWatcher.pauseAutoFlush()
    else rawWatcher.resumeAutoFlush()
  }
)
openCodeManager.setLanguage(settings.language)

function assertNoActiveAiExecute(): void {
  if (openCodeManager.hasActiveExecuteRun()) {
    throw new Error(translate(settings.language, 'main.aiExecutingLock'))
  }
}

const rawWatcher = new RawWatcherManager(
  stateDir,
  () => settings.rawDebounceMs,
  () => settings.syncMode,
  (queue) => {
    sendToRenderer('sync:queue', queue)
    refreshTrayMenu?.()
  },
  (res) => {
    sendToRenderer('sync:completed', res)
    if (settings.enableNotifications && Notification.isSupported()) {
      const n = new Notification({
        title: translate(settings.language, 'main.notify.syncedTitle'),
        body: translate(settings.language, 'main.notify.syncedBody', {
          count: res.processed.length,
          broken: res.healthSummary.broken,
          errors: res.healthSummary.errors
        })
      })
      n.show()
    }
  },
  (count) => {
    sendToRenderer('sync:overflow', count)
    const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
    if (!visible && settings.enableNotifications && Notification.isSupported()) {
      const n = new Notification({
        title: translate(settings.language, 'main.notify.overflowTitle'),
        body: translate(settings.language, 'main.notify.overflowBody', { count })
      })
      n.show()
    }
  },
  (relPath, mtimeMs) => sendToRenderer('file:externalChange', { relPath, mtimeMs }),
  400,
  () => settings.syncOverflowThreshold
)

async function restartWatcherForActiveWorkspace(): Promise<void> {
  try {
    const ws = getActiveWorkspace()
    await rawWatcher.start(ws.id, ws.path, settings.ignoredRawDirs)
  } catch {
    await rawWatcher.stop()
  }
}

function applyThemeSetting(): void {
  nativeTheme.themeSource = settings.theme
}

function openOrFocusMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  } else {
    createWindow()
  }
}

function createTray(): void {
  if (tray) return
  if (!fs.existsSync(trayIconPath)) return
  const img = nativeImage.createFromPath(trayIconPath).resize({ width: 18, height: 18 })
  tray = new Tray(img)
  tray.setToolTip('LLM Wiki Platform')

  const updateMenu = () => {
    if (!tray || tray.isDestroyed()) return
    const lang = settings.language
    const queueLen = rawWatcher.getQueue().length
    const isWindowActive = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
    const menu = Menu.buildFromTemplate([
      {
        label: translate(lang, 'main.tray.open'),
        click: () => openOrFocusMainWindow()
      },
      {
        label:
          queueLen > 0
            ? translate(lang, 'main.tray.flushQueue', { count: queueLen })
            : isWindowActive
              ? translate(lang, 'main.tray.watchingActive')
              : translate(lang, 'main.tray.watchingIdle'),
        enabled: queueLen > 0 && !openCodeManager.hasActiveExecuteRun(),
        click: () => {
          if (openCodeManager.hasActiveExecuteRun()) return
          void rawWatcher.flushQueue().catch((err) => {
            console.error('[tray] flushQueue failed:', err)
          })
        }
      },
      { type: 'separator' },
      {
        label: translate(lang, 'main.tray.quit'),
        click: () => {
          app.quit()
        }
      }
    ])
    tray.setContextMenu(menu)
  }

  refreshTrayMenu = updateMenu
  updateMenu()
  if (process.platform !== 'darwin') {
    tray.on('click', () => {
      updateMenu()
      openOrFocusMainWindow()
    })
  }
}

function clampBoundsToVisibleDisplay(bounds: Electron.Rectangle | null): {
  width: number
  height: number
  x?: number
  y?: number
} {
  const defaultWidth = 1360
  const defaultHeight = 860
  if (!bounds) return { width: defaultWidth, height: defaultHeight }

  const displays = screen.getAllDisplays()
  const width = Math.max(1080, bounds.width || defaultWidth)
  const height = Math.max(700, bounds.height || defaultHeight)

  const isVisible = displays.some((d) => {
    const wa = d.workArea
    const overlapX = Math.min(bounds.x + width, wa.x + wa.width) - Math.max(bounds.x, wa.x)
    const overlapY = Math.min(bounds.y + height, wa.y + wa.height) - Math.max(bounds.y, wa.y)
    const topBarVisible = bounds.y >= wa.y - 10 && bounds.y < wa.y + wa.height - 40
    return overlapX >= 120 && overlapY >= 120 && topBarVisible
  })

  if (isVisible) {
    return { width, height, x: bounds.x, y: bounds.y }
  }
  const primary = screen.getPrimaryDisplay().workArea
  return {
    width: Math.min(width, primary.width),
    height: Math.min(height, primary.height)
  }
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    openOrFocusMainWindow()
    return
  }

  const safeBounds = clampBoundsToVisibleDisplay(lastWindowBounds)

  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: safeBounds.width,
    height: safeBounds.height,
    x: safeBounds.x,
    y: safeBounds.y,
    minWidth: 1080,
    minHeight: 700,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 16 }
        }
      : {
          autoHideMenuBar: true
        }),
    icon: fs.existsSync(appIconPath) ? appIconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  const appIndexUrl = pathToFileURL(path.join(__dirname, '../renderer/index.html')).toString()
  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.webContents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) {
      hasUnsavedEditorChanges = false
    }
  })

  mainWindow.webContents.on('render-process-gone', () => {
    hasUnsavedEditorChanges = false
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devOrigin = process.env.ELECTRON_RENDERER_URL
    if (devOrigin && targetUrl.startsWith(devOrigin)) return
    if (
      !devOrigin &&
      (targetUrl === appIndexUrl ||
        targetUrl.startsWith(`${appIndexUrl}#`) ||
        targetUrl.startsWith(`${appIndexUrl}?`))
    ) {
      return
    }
    event.preventDefault()
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl)
    }
  })

  mainWindow.on('close', (e) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMinimized()) {
      lastWindowBounds = mainWindow.getNormalBounds()
    }

    if (!isQuitting && hasUnsavedEditorChanges && mainWindow && !mainWindow.isDestroyed()) {
      const lang = settings.language
      if (settings.closeToTray) {
        const choice = dialog.showMessageBoxSync(mainWindow, {
          type: 'warning',
          title: translate(lang, 'main.dialog.unsavedTitle'),
          message: translate(lang, 'main.dialog.unsavedMessage'),
          detail: translate(lang, 'main.dialog.unsavedTrayDetail'),
          buttons: [
            translate(lang, 'main.dialog.btnBackToSave'),
            translate(lang, 'main.dialog.btnHideOnly'),
            translate(lang, 'main.dialog.btnDiscardClose')
          ],
          defaultId: 0,
          cancelId: 0
        })
        if (choice === 0) {
          e.preventDefault()
          return
        }
        if (choice === 1) {
          e.preventDefault()
          if (mainWindow.isFullScreen()) {
            const win = mainWindow
            win.once('leave-full-screen', () => {
              if (!win.isDestroyed()) {
                win.hide()
                refreshTrayMenu?.()
              }
            })
            win.setFullScreen(false)
          } else {
            mainWindow.hide()
            refreshTrayMenu?.()
          }
          return
        }
        hasUnsavedEditorChanges = false
      } else {
        const choice = dialog.showMessageBoxSync(mainWindow, {
          type: 'warning',
          title: translate(lang, 'main.dialog.unsavedTitle'),
          message: translate(lang, 'main.dialog.unsavedMessage'),
          detail: translate(lang, 'main.dialog.unsavedCloseDetail'),
          buttons: [
            translate(lang, 'main.dialog.btnBackToSave'),
            translate(lang, 'main.dialog.btnDiscardClose')
          ],
          defaultId: 0,
          cancelId: 0
        })
        if (choice === 0) {
          e.preventDefault()
          return
        }
        hasUnsavedEditorChanges = false
      }
    }
  })

  mainWindow.on('show', () => {
    refreshTrayMenu?.()
  })

  mainWindow.on('hide', () => {
    refreshTrayMenu?.()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    hasUnsavedEditorChanges = false
    refreshTrayMenu?.()
  })

  refreshTrayMenu?.()
}

const ALLOWED_ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico', '.pdf'])

function registerProtocols(): void {
  protocol.handle('wiki-asset', (request) => {
    try {
      const ws = getActiveWorkspace()
      const url = new URL(request.url)
      const rawJoined =
        url.hostname === 'vault'
          ? url.pathname.replace(/^\/+/, '')
          : `${url.hostname}${url.pathname}`.replace(/^\/+/, '')
      const rel = rawJoined
        .split('/')
        .map((seg) => {
          try {
            return decodeURIComponent(seg)
          } catch {
            return seg
          }
        })
        .join('/')
        .replace(/^\/+/, '')
      if (!rel || rel.split('/').some((seg) => seg.startsWith('.'))) {
        return new Response('Forbidden', { status: 403 })
      }
      const ext = path.extname(rel).toLowerCase()
      if (!ALLOWED_ASSET_EXTS.has(ext)) {
        return new Response('Forbidden', { status: 403 })
      }

      const candidates = [rel, path.join('raw', rel)]
      for (const cand of candidates) {
        try {
          const abs = assertInsideVault(ws.path, cand)
          if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
            return net.fetch(pathToFileURL(abs).toString())
          }
        } catch {
          // check next candidate
        }
      }
      // Try basename search under raw/
      const baseName = path.basename(rel).toLowerCase()
      const rawDir = path.join(ws.path, 'raw')
      const stack = fs.existsSync(rawDir) ? [rawDir] : []
      while (stack.length > 0) {
        const cur = stack.pop()!
        for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
          if (e.name.startsWith('.')) continue
          const p = path.join(cur, e.name)
          const subRel = normalizeRelPath(path.relative(rawDir, p))
          if (isIgnoredRawRel(subRel, settings.ignoredRawDirs)) continue
          if (e.isDirectory()) stack.push(p)
          else if (e.isFile() && e.name.toLowerCase() === baseName) {
            return net.fetch(pathToFileURL(p).toString())
          }
        }
      }
      return new Response('Not Found', { status: 404 })
    } catch {
      return new Response('Forbidden', { status: 403 })
    }
  })
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:getSettings', () => settings)
  ipcMain.handle('app:updateSettings', async (_e, patch: Partial<AppSettings>) => {
    settings = saveSettings(stateDir, { ...settings, ...patch })
    applyThemeSetting()
    setDefaultMaxSnapshots(settings.maxSnapshots)
    openCodeManager.setLanguage(settings.language)
    if (patch.language !== undefined) {
      refreshTrayMenu?.()
    }
    if (patch.launchAtLogin !== undefined && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin })
    }
    if (patch.ignoredRawDirs !== undefined) {
      await restartWatcherForActiveWorkspace()
    }
    return settings
  })
  ipcMain.handle('app:resetPreferences', async () => {
    settings = resetAppPreferences(stateDir, settings, defaultOpenCodeSource)
    applyThemeSetting()
    setDefaultMaxSnapshots(settings.maxSnapshots)
    openCodeManager.setLanguage(settings.language)
    refreshTrayMenu?.()
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin })
    }
    await restartWatcherForActiveWorkspace()
    return settings
  })
  ipcMain.handle('app:setEditorDirty', (_e, dirty: boolean) => {
    hasUnsavedEditorChanges = Boolean(dirty)
  })
  ipcMain.handle('app:openUserDataDir', async () => {
    fs.mkdirSync(stateDir, { recursive: true })
    await shell.openPath(stateDir)
  })

  ipcMain.handle('app:pickDirectory', async (_e, title?: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: title ?? translate(settings.language, 'main.dialog.pickDirDefault'),
      properties: ['openDirectory', 'createDirectory']
    }
    const res =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts)
    return res.canceled ? null : res.filePaths[0]
  })

  ipcMain.handle('app:pickRawFiles', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: translate(settings.language, 'main.dialog.pickRawFilesTitle'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: translate(settings.language, 'main.dialog.filterSupportedDocs'),
          extensions: ['md', 'pdf', 'docx', 'pptx', 'xlsx', 'html', 'htm', 'txt']
        },
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Documents (PDF/Office)', extensions: ['pdf', 'docx', 'pptx', 'xlsx'] },
        { name: 'HTML / Text', extensions: ['html', 'htm', 'txt'] }
      ]
    }
    const res =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts)
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('workspace:import', async (_e, dirPath: string) => {
    const out = importWorkspace(stateDir, settings, dirPath)
    settings = out.settings
    await restartWatcherForActiveWorkspace()
    return out
  })

  ipcMain.handle('workspace:create', async (_e, input: CreateWorkspaceInput) => {
    const out = await createWorkspaceScaffold(stateDir, settings, input)
    settings = out.settings
    await restartWatcherForActiveWorkspace()
    return out
  })

  ipcMain.handle('workspace:switch', async (_e, workspaceId: string) => {
    const found = settings.workspaces.find((w) => w.id === workspaceId)
    if (!found) throw new Error(translate(settings.language, 'main.err.workspaceNotFound'))
    found.lastOpenedAt = new Date().toISOString()
    found.exists = fs.existsSync(found.path)
    settings = saveSettings(stateDir, { ...settings, activeWorkspaceId: workspaceId })
    await restartWatcherForActiveWorkspace()
    return settings
  })

  ipcMain.handle('workspace:rename', (_e, workspaceId: string, name: string) => {
    settings = renameWorkspace(stateDir, settings, workspaceId, name)
    return settings
  })

  ipcMain.handle('workspace:remove', async (_e, workspaceId: string) => {
    const prevActive = settings.activeWorkspaceId
    settings = removeWorkspace(stateDir, settings, workspaceId)
    if (prevActive === workspaceId) {
      await restartWatcherForActiveWorkspace()
    }
    return settings
  })

  ipcMain.handle('app:openInFinder', (_e, relPath?: string) => {
    const ws = getActiveWorkspace()
    const target = relPath ? assertInsideVault(ws.path, relPath) : ws.path
    shell.showItemInFolder(target)
  })

  ipcMain.handle('app:openInObsidian', async (_e, relPath: string) => {
    const ws = getActiveWorkspace()
    const abs = assertInsideVault(ws.path, relPath)
    await shell.openExternal(`obsidian://open?path=${encodeURIComponent(abs)}`)
  })

  ipcMain.handle('app:openInExternalEditor', async (_e, relPath: string) => {
    const ws = getActiveWorkspace()
    const abs = assertInsideVault(ws.path, relPath)
    const appMap: Record<string, string> = {
      vscode: 'Visual Studio Code',
      cursor: 'Cursor',
      typora: 'Typora'
    }
    const targetApp = appMap[settings.externalEditor]
    if (targetApp) {
      await execFileAsync('open', ['-a', targetApp, abs])
      return
    }
    await shell.openExternal(`obsidian://open?path=${encodeURIComponent(abs)}`)
  })

  // Wiki overview & pages
  ipcMain.handle('wiki:getOverview', async () => {
    const ws = getActiveWorkspace()
    const { stats } = getRawTree(stateDir, ws.id, ws.path, settings.ignoredRawDirs)
    return getOverviewStats(stateDir, ws, stats, settings.language)
  })
  ipcMain.handle('wiki:listPages', () => listWikiPages(getActiveWorkspace().path))
  ipcMain.handle('wiki:readPage', (_e, relPath: string) => readWikiPage(getActiveWorkspace().path, relPath))
  ipcMain.handle(
    'wiki:savePage',
    (
      _e,
      relPath: string,
      payload: { rawContent?: string; frontmatter?: Record<string, unknown>; body?: string; fromCrepe?: boolean }
    ) => {
      assertNoActiveAiExecute()
      return globalWriteQueue.run(async () => {
        const ws = getActiveWorkspace()
        const realRoot = resolveRealOrLexical(ws.path)
        const abs = assertMaintenanceWritable(realRoot, relPath)
        rawWatcher.suppressPath(normalizeRelPath(path.relative(realRoot, abs)))
        return saveWikiPage(stateDir, ws.id, ws.path, relPath, payload)
      })
    }
  )
  ipcMain.handle('wiki:archivePage', (_e, relPath: string) => {
    assertNoActiveAiExecute()
    return globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      const realRoot = resolveRealOrLexical(ws.path)
      const abs = assertMaintenanceWritable(realRoot, relPath)
      rawWatcher.suppressPath(normalizeRelPath(path.relative(realRoot, abs)))
      rawWatcher.suppressPath('log.md')
      return archiveWikiPage(stateDir, ws.id, ws.path, relPath)
    })
  })
  ipcMain.handle('wiki:searchBM25', (_e, query: string) => searchVaultBM25(getActiveWorkspace().path, query))
  ipcMain.handle('wiki:manualGitCommit', (_e, message: string) =>
    manualGitCommit(getActiveWorkspace().path, message)
  )

  // Health & Index sync
  ipcMain.handle('health:run', () =>
    runWikiHealthCheck(getActiveWorkspace().path, settings.ignoredRawDirs, settings.language)
  )
  ipcMain.handle('index:preview', () => previewIndexSync(getActiveWorkspace().path))
  ipcMain.handle('index:apply', () => {
    assertNoActiveAiExecute()
    return globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      rawWatcher.suppressPath('index.md')
      rawWatcher.suppressPath('log.md')
      return applyIndexSync(stateDir, ws.id, ws.path, settings.ignoredRawDirs)
    })
  })

  // Logs (log.md)
  ipcMain.handle('log:list', () => getLogDocument(getActiveWorkspace().path))
  ipcMain.handle('log:append', (_e, input: AppendLogInput) => {
    assertNoActiveAiExecute()
    return globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      rawWatcher.suppressPath('log.md')
      return appendManualLogEntry(stateDir, ws.id, ws.path, input)
    })
  })

  // Raw Manager & Sync
  ipcMain.handle('raw:getTree', () => {
    const ws = getActiveWorkspace()
    return getRawTree(stateDir, ws.id, ws.path, settings.ignoredRawDirs)
  })
  ipcMain.handle('raw:readFile', (_e, relPath: string) => {
    const ws = getActiveWorkspace()
    return readRawFileDetail(stateDir, ws.id, ws.path, relPath, settings.ignoredRawDirs)
  })
  ipcMain.handle(
    'raw:saveFile',
    (
      _e,
      relPath: string,
      content: string,
      opts?: { fromCrepe?: boolean; frontmatter?: Record<string, unknown>; createOnly?: boolean }
    ) =>
      globalWriteQueue.run(async () => {
        const ws = getActiveWorkspace()
        const realRoot = resolveRealOrLexical(ws.path)
        const abs = assertRawMarkdownPath(realRoot, relPath, settings.ignoredRawDirs)
        const cleanRel = normalizeRelPath(path.relative(realRoot, abs))
        const existed = fs.existsSync(abs)
        if (opts?.createOnly && existed) {
          throw new Error(translate(settings.language, 'main.err.rawFileExists', { relPath: cleanRel }))
        }
        let finalContent = content
        if (opts?.fromCrepe) {
          const restoredBody = restoreSyntaxFromCrepe(content)
          const fm =
            opts.frontmatter && Object.keys(opts.frontmatter).length > 0 ? opts.frontmatter : null
          finalContent = fm ? serializeMarkdownDoc(fm, restoredBody) : restoredBody
        }
        rawWatcher.suppressPath(cleanRel)
        const writtenRel = writeRawMarkdownFile(ws.path, cleanRel, finalContent, settings.ignoredRawDirs)
        rawWatcher.ensureRawWatcher()
        rawWatcher.enqueue(writtenRel, existed ? 'modified' : 'added')
        return readRawFileDetail(stateDir, ws.id, ws.path, writtenRel, settings.ignoredRawDirs)
      })
  )
  ipcMain.handle('raw:uploadFiles', (_e, targetDirRel: string, sourcePaths: string[]) =>
    globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      const realRoot = resolveRealOrLexical(ws.path)
      const cleanDir = normalizeRelPath(targetDirRel || 'raw').replace(/\/+$/, '')
      const baseDir = cleanDir === 'raw' || cleanDir.startsWith('raw/') ? cleanDir : `raw/${cleanDir}`
      const uploaded: string[] = []
      for (const src of sourcePaths) {
        if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
          throw new Error(translate(settings.language, 'main.err.rawSourceMissing', { name: path.basename(src) }))
        }
        if (!src.toLowerCase().endsWith('.md')) {
          throw new Error(translate(settings.language, 'main.err.rawUnsupportedExt', { name: path.basename(src) }))
        }
        const targetRel = `${baseDir}/${path.basename(src)}`
        const targetAbs = assertRawMarkdownPath(realRoot, targetRel, settings.ignoredRawDirs)
        const normTargetRel = normalizeRelPath(path.relative(realRoot, targetAbs))
        const content = fs.readFileSync(src, 'utf-8')
        const existed = fs.existsSync(targetAbs)
        rawWatcher.suppressPath(normTargetRel)
        const written = writeRawMarkdownFile(ws.path, normTargetRel, content, settings.ignoredRawDirs)
        rawWatcher.ensureRawWatcher()
        rawWatcher.enqueue(written, existed ? 'modified' : 'added')
        uploaded.push(written)
      }
      return uploaded
    })
  )
  const renderWebPageInHiddenWindow = async (targetUrl: string): Promise<string> => {
    const safeUrl = await assertSafePublicUrl(targetUrl, settings.language)
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: 'ingest-ephemeral'
      }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (ev, navUrl) => {
      try {
        const u = new URL(navUrl)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          ev.preventDefault()
        }
      } catch {
        ev.preventDefault()
      }
    })
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        let renderWaitTimer: ReturnType<typeof setTimeout> | null = null
        const cleanupTimers = () => {
          clearTimeout(loadTimer)
          if (renderWaitTimer) {
            clearTimeout(renderWaitTimer)
            renderWaitTimer = null
          }
        }
        const finishResolve = () => {
          if (settled) return
          settled = true
          cleanupTimers()
          resolve()
        }
        const finishReject = (err: Error) => {
          if (settled) return
          settled = true
          cleanupTimers()
          reject(err)
        }
        const loadTimer = setTimeout(() => {
          finishReject(new Error(translate(settings.language, 'main.err.ingestFetchTimeout')))
        }, 15_000)
        win.webContents.once('did-finish-load', () => {
          renderWaitTimer = setTimeout(finishResolve, 1200)
        })
        win.webContents.on('did-fail-load', (_ev, errorCode, desc, _validatedUrl, isMainFrame) => {
          if (!isMainFrame || errorCode === -3) return
          finishReject(new Error(desc || 'Load failed'))
        })
        void win.loadURL(safeUrl.toString()).catch((err) => {
          finishReject(err instanceof Error ? err : new Error(String(err)))
        })
      })
      const html = await win.webContents.executeJavaScript('document.documentElement.outerHTML', true)
      return typeof html === 'string' ? html : ''
    } finally {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    }
  }

  ipcMain.handle('raw:previewUrlIngest', (_e, url: string) =>
    fetchWebUrlToMarkdown(url, {
      language: settings.language,
      renderHtmlFallback: renderWebPageInHiddenWindow
    })
  )

  ipcMain.handle('raw:previewFileIngest', (_e, sourcePath: string) =>
    convertLocalFileToMarkdown(sourcePath, settings.language)
  )

  ipcMain.handle('raw:commitIngest', (_e, input: RawIngestCommitInput) =>
    globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      const targetRel = resolveUniqueRawMarkdownRel(
        ws.path,
        input.targetDirRel || 'raw/uploads',
        input.fileName,
        settings.ignoredRawDirs
      )
      let attachmentRelPath: string | undefined
      let finalMarkdown = input.markdown
      if (input.sourceFilePath) {
        attachmentRelPath = archiveRawAttachment(ws.path, input.sourceFilePath)
        const parsed = parseMarkdownDoc(finalMarkdown)
        const nextFm = {
          ...parsed.frontmatter,
          attachment: attachmentRelPath
        }
        finalMarkdown = serializeMarkdownDoc(nextFm, parsed.body)
      }
      rawWatcher.suppressPath(targetRel)
      let writtenRel: string
      try {
        writtenRel = writeRawMarkdownFile(ws.path, targetRel, finalMarkdown, settings.ignoredRawDirs)
      } catch (err) {
        if (attachmentRelPath) {
          try {
            const attachAbs = assertRawAttachmentPath(ws.path, attachmentRelPath)
            if (fs.existsSync(attachAbs)) fs.unlinkSync(attachAbs)
          } catch {
            // best-effort cleanup
          }
        }
        throw err
      }
      rawWatcher.ensureRawWatcher()
      rawWatcher.enqueue(writtenRel, 'added')
      const detail = readRawFileDetail(stateDir, ws.id, ws.path, writtenRel, settings.ignoredRawDirs)
      return { detail, ...(attachmentRelPath ? { attachmentRelPath } : {}) }
    })
  )

  ipcMain.handle('raw:importFilesBatch', (_e, targetDirRel: string, sourcePaths: string[]) =>
    globalWriteQueue.run(async (): Promise<RawBatchImportResult> => {
      const ws = getActiveWorkspace()
      const items: RawBatchImportItemResult[] = []
      let successCount = 0
      let warningCount = 0
      let errorCount = 0

      for (const src of sourcePaths) {
        const sourceName = path.basename(src)
        try {
          if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
            throw new Error(translate(settings.language, 'main.err.rawSourceMissing', { name: sourceName }))
          }
          if (src.toLowerCase().endsWith('.md')) {
            const targetRel = resolveUniqueRawMarkdownRel(
              ws.path,
              targetDirRel || 'raw/uploads',
              sourceName,
              settings.ignoredRawDirs
            )
            const content = fs.readFileSync(src, 'utf-8')
            rawWatcher.suppressPath(targetRel)
            const written = writeRawMarkdownFile(ws.path, targetRel, content, settings.ignoredRawDirs)
            rawWatcher.ensureRawWatcher()
            rawWatcher.enqueue(written, 'added')
            successCount++
            items.push({ sourcePath: src, sourceName, status: 'ok', relPath: written })
          } else if (isSupportedIngestFile(src)) {
            const preview = await convertLocalFileToMarkdown(src, settings.language)
            const attachmentRelPath = archiveRawAttachment(ws.path, src)
            const parsed = parseMarkdownDoc(preview.markdown)
            const finalMarkdown = serializeMarkdownDoc(
              { ...parsed.frontmatter, attachment: attachmentRelPath },
              parsed.body
            )
            const targetRel = resolveUniqueRawMarkdownRel(
              ws.path,
              targetDirRel || 'raw/uploads',
              preview.suggestedFileName,
              settings.ignoredRawDirs
            )
            rawWatcher.suppressPath(targetRel)
            const written = writeRawMarkdownFile(ws.path, targetRel, finalMarkdown, settings.ignoredRawDirs)
            rawWatcher.ensureRawWatcher()
            rawWatcher.enqueue(written, 'added')
            const hasWarn = preview.warnings.length > 0
            if (hasWarn) warningCount++
            else successCount++
            items.push({
              sourcePath: src,
              sourceName,
              status: hasWarn ? 'warning' : 'ok',
              relPath: written,
              attachmentRelPath,
              ...(hasWarn ? { warnings: preview.warnings } : {})
            })
          } else {
            throw new Error(translate(settings.language, 'main.err.rawUnsupportedExt', { name: sourceName }))
          }
        } catch (err: unknown) {
          errorCount++
          items.push({
            sourcePath: src,
            sourceName,
            status: 'error',
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }

      return { items, successCount, warningCount, errorCount }
    })
  )

  ipcMain.handle('raw:openAttachment', async (_e, relPath: string) => {
    const ws = getActiveWorkspace()
    const abs = assertRawAttachmentPath(ws.path, relPath)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(translate(settings.language, 'main.err.rawAttachmentMissing', { relPath }))
    }
    const openErr = await shell.openPath(abs)
    if (openErr) {
      throw new Error(openErr)
    }
  })

  ipcMain.handle('raw:previewDelete', (_e, relPath: string) =>
    previewRawDeleteImpact(getActiveWorkspace().path, relPath, settings.ignoredRawDirs)
  )
  ipcMain.handle('raw:deleteFile', (_e, relPath: string, opts?: { deleteAttachment?: boolean }) =>
    globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      const realRoot = resolveRealOrLexical(ws.path)
      const abs = assertRawMarkdownPath(realRoot, relPath, settings.ignoredRawDirs)
      const cleanRel = normalizeRelPath(path.relative(realRoot, abs))
      rawWatcher.suppressPath(cleanRel)
      const item = deleteRawFileToTrash(stateDir, ws.id, ws.path, cleanRel, settings.ignoredRawDirs, opts)
      rawWatcher.enqueue(item.originalRelPath, 'deleted')
      return item
    })
  )
  ipcMain.handle('raw:scanExternal', () => {
    const ws = getActiveWorkspace()
    const diff = detectExternalRawChanges(stateDir, ws.id, ws.path, settings.ignoredRawDirs)
    for (const r of diff.added) rawWatcher.enqueue(r, 'added')
    for (const r of diff.modified) rawWatcher.enqueue(r, 'modified')
    for (const r of diff.deleted) rawWatcher.enqueue(r, 'deleted')
    return diff
  })
  ipcMain.handle('raw:getQueue', () => rawWatcher.getQueue())
  ipcMain.handle('raw:flushQueue', () => {
    assertNoActiveAiExecute()
    return rawWatcher.flushQueue()
  })
  ipcMain.handle('raw:clearQueue', () => {
    rawWatcher.clearQueue()
    return []
  })

  // Backups & Trash
  ipcMain.handle('backup:listSnapshots', () => {
    const ws = getActiveWorkspace()
    return listSnapshots(stateDir, ws.id)
  })
  ipcMain.handle('backup:restoreSnapshot', (_e, snapshotId: string) => {
    assertNoActiveAiExecute()
    return globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      const snap = listSnapshots(stateDir, ws.id).find((s) => s.id === snapshotId)
      if (snap) {
        for (const f of snap.files) rawWatcher.suppressPath(f)
        for (const f of snap.createdFiles ?? []) rawWatcher.suppressPath(f)
      }
      const res = restoreSnapshot(stateDir, ws.id, ws.path, snapshotId)
      openCodeManager.markSnapshotRolledBack(snapshotId)
      return res
    })
  })
  ipcMain.handle('backup:listTrash', () => {
    const ws = getActiveWorkspace()
    return listTrash(stateDir, ws.id)
  })
  ipcMain.handle('backup:restoreTrash', (_e, trashId: string) =>
    globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      const peek = peekTrashItem(stateDir, ws.id, trashId)
      if (peek?.originalRelPath) {
        rawWatcher.suppressPath(peek.originalRelPath)
      }
      const item = restoreDeletedRawFile(stateDir, ws.id, ws.path, trashId, settings.ignoredRawDirs)
      rawWatcher.suppressPath(item.originalRelPath)
      rawWatcher.ensureRawWatcher()
      rawWatcher.enqueue(item.originalRelPath, 'added')
      return item
    })
  )
  ipcMain.handle('backup:emptyTrash', () =>
    globalWriteQueue.run(async () => {
      const ws = getActiveWorkspace()
      return emptyTrash(stateDir, ws.id)
    })
  )

  // OpenCode Engine
  ipcMain.handle('opencode:getStatus', () => openCodeManager.getStatus())
  ipcMain.handle('opencode:readConfig', () => openCodeManager.readConfig())
  ipcMain.handle('opencode:saveConfig', (_e, patch: Partial<OpenCodeConfigData>) =>
    openCodeManager.saveConfig(patch)
  )
  ipcMain.handle('opencode:listProviders', () => openCodeManager.listProviders())
  ipcMain.handle(
    'opencode:saveProvider',
    (
      _e,
      input: {
        id: string
        apiKey: string
        baseURL?: string
        name?: string
        apiStyle?: OpenCodeApiStyle
        isCustom?: boolean
        customModels?: string[]
      }
    ) => openCodeManager.saveProviderConfig(input)
  )
  ipcMain.handle('opencode:removeProvider', (_e, providerId: string) =>
    openCodeManager.removeProviderConfig(providerId)
  )
  ipcMain.handle(
    'opencode:setDefaultModel',
    (_e, input: { fullModelId: string; registerCustom?: boolean; modelName?: string }) =>
      openCodeManager.setDefaultModel(input)
  )
  ipcMain.handle(
    'opencode:detectModels',
    (
      _e,
      input: {
        providerId: string
        apiKey?: string
        baseURL?: string
        apiStyle?: OpenCodeApiStyle
        isCustom?: boolean
      }
    ) => openCodeManager.detectProviderModels(input)
  )
  ipcMain.handle('opencode:listTemplates', () => openCodeManager.listTemplates())
  ipcMain.handle('opencode:saveTemplates', (_e, templates: OpenCodeTemplate[]) =>
    openCodeManager.saveTemplates(templates)
  )
  ipcMain.handle('opencode:resetTemplates', () => openCodeManager.resetTemplates())
  ipcMain.handle('opencode:saveCustomTask', (_e, input: SaveCustomOpenCodeTaskInput) =>
    openCodeManager.saveCustomTask(input)
  )
  ipcMain.handle('opencode:deleteCustomTask', (_e, taskId: string) =>
    openCodeManager.deleteCustomTask(taskId)
  )
  ipcMain.handle('opencode:listRuns', () => openCodeManager.listRuns())
  ipcMain.handle('opencode:clearRuns', () => openCodeManager.clearRuns())
  ipcMain.handle('opencode:runTask', async (_e, input: RunOpenCodeTaskInput) => {
    const ws = getActiveWorkspace()
    if (input.phase === 'execute') {
      await globalWriteQueue.run(async () => undefined)
    }
    return openCodeManager.runTask(ws.path, input, ws.id)
  })
  ipcMain.handle('opencode:cancelRun', (_e, runId: string) => openCodeManager.cancelRun(runId))
  ipcMain.handle('opencode:checkUpdate', () => openCodeManager.checkLatestRelease())
  ipcMain.handle('opencode:installUpdate', (_e, assetUrl: string) =>
    openCodeManager.installReleaseUpdate(assetUrl)
  )
  ipcMain.handle('opencode:rebuildFromSource', () =>
    openCodeManager.rebuildFromSource(settings.opencodeSourcePath, buildOpenCodeScript)
  )
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    openOrFocusMainWindow()
  })

  app.whenReady().then(async () => {
    applyThemeSetting()
    registerProtocols()
    registerIpcHandlers()
    createTray()
    createWindow()
    await restartWatcherForActiveWorkspace()

    app.on('activate', () => {
      openOrFocusMainWindow()
    })
  })
}

app.on('before-quit', (event) => {
  if (!isQuitting && hasUnsavedEditorChanges && mainWindow && !mainWindow.isDestroyed()) {
    openOrFocusMainWindow()
    const lang = settings.language
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      title: translate(lang, 'main.dialog.unsavedTitle'),
      message: translate(lang, 'main.dialog.unsavedQuitMessage'),
      detail: translate(lang, 'main.dialog.unsavedQuitDetail'),
      buttons: [
        translate(lang, 'main.dialog.btnBackToSave'),
        translate(lang, 'main.dialog.btnDiscardQuit')
      ],
      defaultId: 0,
      cancelId: 0
    })
    if (choice === 0) {
      event.preventDefault()
      return
    }
    hasUnsavedEditorChanges = false
  }
  isQuitting = true
  openCodeManager.cancelAllRuns()
  void rawWatcher.stop()
  refreshTrayMenu = null
  if (tray && !tray.isDestroyed()) {
    tray.destroy()
    tray = null
  }
})

app.on('window-all-closed', () => {
  if (!settings.closeToTray) {
    app.quit()
  }
})
