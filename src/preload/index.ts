import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppendLogInput,
  AppSettings,
  CreateWorkspaceInput,
  ElectronAPI,
  ExternalFileChangeEvent,
  OpenCodeApiStyle,
  OpenCodeConfigData,
  OpenCodeStreamEvent,
  OpenCodeTemplate,
  RawIngestCommitInput,
  RunOpenCodeTaskInput,
  SaveCustomOpenCodeTaskInput,
  SyncQueueItem,
  SyncResult
} from '@shared/types'

const api: ElectronAPI = {
  platform: process.platform,
  // Settings & Workspaces
  getSettings: () => ipcRenderer.invoke('app:getSettings'),
  updateSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('app:updateSettings', patch),
  resetPreferences: () => ipcRenderer.invoke('app:resetPreferences'),
  setEditorDirty: (dirty: boolean) => ipcRenderer.invoke('app:setEditorDirty', dirty),
  openUserDataDir: () => ipcRenderer.invoke('app:openUserDataDir'),
  chooseOpenCodeSourceDirectory: () => ipcRenderer.invoke('opencode:chooseSourceDirectory'),
  pickDirectory: (title?: string) => ipcRenderer.invoke('app:pickDirectory', title),
  pickRawFiles: () => ipcRenderer.invoke('app:pickRawFiles'),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  importWorkspace: (dirPath: string) => ipcRenderer.invoke('workspace:import', dirPath),
  createWorkspace: (input: CreateWorkspaceInput) => ipcRenderer.invoke('workspace:create', input),
  switchWorkspace: (workspaceId: string) => ipcRenderer.invoke('workspace:switch', workspaceId),
  renameWorkspace: (workspaceId: string, name: string) =>
    ipcRenderer.invoke('workspace:rename', workspaceId, name),
  removeWorkspace: (workspaceId: string) => ipcRenderer.invoke('workspace:remove', workspaceId),
  openInFinder: (relPath?: string) => ipcRenderer.invoke('app:openInFinder', relPath),
  openInObsidian: (relPath: string) => ipcRenderer.invoke('app:openInObsidian', relPath),
  openInExternalEditor: (relPath: string) => ipcRenderer.invoke('app:openInExternalEditor', relPath),

  // Overview & Wiki Pages
  getOverview: () => ipcRenderer.invoke('wiki:getOverview'),
  listPages: () => ipcRenderer.invoke('wiki:listPages'),
  readPage: (relPath: string) => ipcRenderer.invoke('wiki:readPage', relPath),
  savePage: (
    relPath: string,
    payload: { rawContent?: string; frontmatter?: Record<string, unknown>; body?: string; fromCrepe?: boolean }
  ) => ipcRenderer.invoke('wiki:savePage', relPath, payload),
  archivePage: (relPath: string) => ipcRenderer.invoke('wiki:archivePage', relPath),
  searchBM25: (query: string) => ipcRenderer.invoke('wiki:searchBM25', query),
  manualGitCommit: (message: string) => ipcRenderer.invoke('wiki:manualGitCommit', message),

  // Health & Index Sync
  runHealthCheck: () => ipcRenderer.invoke('health:run'),
  previewIndexSync: () => ipcRenderer.invoke('index:preview'),
  applyIndexSync: () => ipcRenderer.invoke('index:apply'),

  // Logs (log.md)
  getLogs: () => ipcRenderer.invoke('log:list'),
  appendLogEntry: (input: AppendLogInput) => ipcRenderer.invoke('log:append', input),

  // Raw Manager & Sync
  getRawTree: () => ipcRenderer.invoke('raw:getTree'),
  readRawFile: (relPath: string) => ipcRenderer.invoke('raw:readFile', relPath),
  saveRawFile: (
    relPath: string,
    content: string,
    opts?: { fromCrepe?: boolean; frontmatter?: Record<string, unknown>; createOnly?: boolean }
  ) => ipcRenderer.invoke('raw:saveFile', relPath, content, opts),
  uploadRawFiles: (targetDirRel: string, sourcePaths: string[]) =>
    ipcRenderer.invoke('raw:uploadFiles', targetDirRel, sourcePaths),
  previewRawUrlIngest: (url: string) => ipcRenderer.invoke('raw:previewUrlIngest', url),
  previewRawFileIngest: (sourcePath: string) => ipcRenderer.invoke('raw:previewFileIngest', sourcePath),
  commitRawIngest: (input: RawIngestCommitInput) => ipcRenderer.invoke('raw:commitIngest', input),
  importRawFilesBatch: (targetDirRel: string, sourcePaths: string[]) =>
    ipcRenderer.invoke('raw:importFilesBatch', targetDirRel, sourcePaths),
  openRawAttachment: (relPath: string) => ipcRenderer.invoke('raw:openAttachment', relPath),
  previewRawDelete: (relPath: string) => ipcRenderer.invoke('raw:previewDelete', relPath),
  deleteRawFile: (relPath: string, opts?: { deleteAttachment?: boolean }) =>
    ipcRenderer.invoke('raw:deleteFile', relPath, opts),
  scanExternalRaw: () => ipcRenderer.invoke('raw:scanExternal'),
  getSyncQueue: () => ipcRenderer.invoke('raw:getQueue'),
  flushSyncQueue: () => ipcRenderer.invoke('raw:flushQueue'),
  clearSyncQueue: () => ipcRenderer.invoke('raw:clearQueue'),

  // Snapshots & Trash
  listSnapshots: () => ipcRenderer.invoke('backup:listSnapshots'),
  restoreSnapshot: (snapshotId: string) => ipcRenderer.invoke('backup:restoreSnapshot', snapshotId),
  listTrash: () => ipcRenderer.invoke('backup:listTrash'),
  restoreTrash: (trashId: string) => ipcRenderer.invoke('backup:restoreTrash', trashId),
  emptyTrash: (workspaceId?: string) => ipcRenderer.invoke('backup:emptyTrash', workspaceId),

  // OpenCode Engine
  getOpenCodeStatus: () => ipcRenderer.invoke('opencode:getStatus'),
  readOpenCodeConfig: () => ipcRenderer.invoke('opencode:readConfig'),
  saveOpenCodeConfig: (patch: Partial<OpenCodeConfigData>) => ipcRenderer.invoke('opencode:saveConfig', patch),
  listOpenCodeProviders: () => ipcRenderer.invoke('opencode:listProviders'),
  saveOpenCodeProvider: (input: {
    id: string
    apiKey: string
    baseURL?: string
    name?: string
    apiStyle?: OpenCodeApiStyle
    isCustom?: boolean
    customModels?: string[]
  }) => ipcRenderer.invoke('opencode:saveProvider', input),
  removeOpenCodeProvider: (providerId: string) => ipcRenderer.invoke('opencode:removeProvider', providerId),
  setOpenCodeDefaultModel: (input: {
    fullModelId: string
    registerCustom?: boolean
    modelName?: string
  }) => ipcRenderer.invoke('opencode:setDefaultModel', input),
  detectOpenCodeModels: (input: {
    providerId: string
    apiKey?: string
    baseURL?: string
    apiStyle?: OpenCodeApiStyle
    isCustom?: boolean
  }) => ipcRenderer.invoke('opencode:detectModels', input),
  listOpenCodeTemplates: () => ipcRenderer.invoke('opencode:listTemplates'),
  saveOpenCodeTemplates: (templates: OpenCodeTemplate[]) => ipcRenderer.invoke('opencode:saveTemplates', templates),
  resetOpenCodeTemplates: () => ipcRenderer.invoke('opencode:resetTemplates'),
  saveCustomOpenCodeTask: (input: SaveCustomOpenCodeTaskInput) =>
    ipcRenderer.invoke('opencode:saveCustomTask', input),
  deleteCustomOpenCodeTask: (taskId: string) => ipcRenderer.invoke('opencode:deleteCustomTask', taskId),
  listOpenCodeRuns: () => ipcRenderer.invoke('opencode:listRuns'),
  clearOpenCodeRuns: (workspaceId?: string) => ipcRenderer.invoke('opencode:clearRuns', workspaceId),
  runOpenCodeTask: (input: RunOpenCodeTaskInput) => ipcRenderer.invoke('opencode:runTask', input),
  cancelOpenCodeRun: (runId: string) => ipcRenderer.invoke('opencode:cancelRun', runId),
  checkOpenCodeUpdate: () => ipcRenderer.invoke('opencode:checkUpdate'),
  installOpenCodeUpdate: (assetUrl: string) => ipcRenderer.invoke('opencode:installUpdate', assetUrl),
  rebuildOpenCodeFromSource: () => ipcRenderer.invoke('opencode:rebuildFromSource'),

  // Events
  onQueueUpdate: (cb: (queue: SyncQueueItem[]) => void) => {
    const handler = (_e: unknown, q: SyncQueueItem[]) => cb(q)
    ipcRenderer.on('sync:queue', handler)
    return () => {
      ipcRenderer.removeListener('sync:queue', handler)
    }
  },
  onAutoSynced: (cb: (res: SyncResult) => void) => {
    const handler = (_e: unknown, res: SyncResult) => cb(res)
    ipcRenderer.on('sync:completed', handler)
    return () => {
      ipcRenderer.removeListener('sync:completed', handler)
    }
  },
  onSyncOverflow: (cb: (count: number) => void) => {
    const handler = (_e: unknown, c: number) => cb(c)
    ipcRenderer.on('sync:overflow', handler)
    return () => {
      ipcRenderer.removeListener('sync:overflow', handler)
    }
  },
  onExternalFileChange: (cb: (ev: ExternalFileChangeEvent) => void) => {
    const handler = (_e: unknown, ev: ExternalFileChangeEvent) => cb(ev)
    ipcRenderer.on('file:externalChange', handler)
    return () => {
      ipcRenderer.removeListener('file:externalChange', handler)
    }
  },
  onOpenCodeStream: (cb: (ev: OpenCodeStreamEvent) => void) => {
    const handler = (_e: unknown, ev: OpenCodeStreamEvent) => cb(ev)
    ipcRenderer.on('opencode:stream', handler)
    return () => {
      ipcRenderer.removeListener('opencode:stream', handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
