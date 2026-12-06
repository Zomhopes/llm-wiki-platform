export type AppLanguage = 'zh-CN' | 'en'
export type ThemeMode = 'light' | 'dark' | 'system'
export type SyncMode = 'auto' | 'queue'
export type NavTabId = 'dashboard' | 'editor' | 'raw' | 'health' | 'index' | 'logs' | 'opencode' | 'settings'
export type StartupTabMode = 'last' | 'dashboard' | 'editor'
export type ExternalEditorApp = 'obsidian' | 'vscode' | 'cursor' | 'typora'
export type DefaultEditorMode = 'crepe' | 'source'
export type OpenCodeApiStyle = 'openai' | 'anthropic' | 'google'
export type PageType =
  | 'entity'
  | 'concept'
  | 'source'
  | 'comparison'
  | 'synthesis'
  | 'query'
  | 'internal'

export interface WorkspaceInfo {
  id: string
  name: string
  path: string
  createdAt: string
  lastOpenedAt: string
  exists: boolean
}

export interface AppSettings {
  language: AppLanguage
  theme: ThemeMode
  syncMode: SyncMode
  closeToTray: boolean
  launchAtLogin: boolean
  rawDebounceMs: number
  ignoredRawDirs: string[]
  opencodeSourcePath: string
  activeWorkspaceId: string | null
  workspaces: WorkspaceInfo[]
  enableNotifications: boolean
  defaultStartupTab: StartupTabMode
  lastActiveTab: NavTabId
  syncOverflowThreshold: number
  externalEditor: ExternalEditorApp
  defaultEditorMode: DefaultEditorMode
  maxSnapshots: number
}

export interface CreateWorkspaceInput {
  parentDir: string
  name: string
  initGit: boolean
  description?: string
}

export interface CategoryBreakdown {
  key: string
  label: string
  count: number
  subLabel: string
  samples: { name: string; relPath: string }[]
}

export interface LogEntry {
  date: string
  opType: string
  title: string
  bullets: string[]
  affectedCount?: number
  rawBlock: string
}

export interface LogDocumentData {
  exists: boolean
  totalCount: number
  opCounts: Record<string, number>
  months: string[]
  entries: LogEntry[]
  rawContent: string
}

export interface AppendLogInput {
  opType: string
  title: string
  bullets: string[]
  affectedCount: number
  date?: string
}

export interface OverviewStats {
  workspace: WorkspaceInfo
  totalPages: number
  activePages: number
  archivedPages: number
  categories: CategoryBreakdown[]
  rawStats: {
    totalMarkdown: number
    ingested: number
    uningested: number
    modified: number
  }
  recentLogs: LogEntry[]
  gitInfo: {
    isGitRepo: boolean
    changedFiles: number
    summary: string[]
  }
  uncommittedSnapshots: BackupSnapshot[]
}

export interface WikiFrontmatter {
  title?: string
  type?: PageType | string
  tags?: string[]
  sources?: string[]
  created?: string
  updated?: string
  confidence?: 'high' | 'medium' | 'low' | string
  archived?: boolean
  [key: string]: unknown
}

export interface WikiPageSummary {
  name: string
  relPath: string
  category: string
  subdir: string
  type: string
  tags: string[]
  updated: string
  created: string
  confidence: string
  archived: boolean
  folded: boolean
}

export interface WikiPageDetail extends WikiPageSummary {
  frontmatter: WikiFrontmatter
  body: string
  rawContent: string
  inboundLinks: { name: string; relPath: string }[]
  outboundLinks: { name: string; relPath: string | null }[]
  diskMtimeMs: number
}

export interface BrokenLinkItem {
  file: string
  target: string
  exempt: boolean
}

export interface BrokenLinkReport {
  checked: number
  maintainedBroken: BrokenLinkItem[]
  exemptBroken: BrokenLinkItem[]
}

export interface HealthIssue {
  kind: 'fm_missing' | 'fm_fields' | 'type_mismatch' | 'expiring'
  relPath: string
  message: string
}

export interface SynonymCandidate {
  pageA: { name: string; relPath: string }
  pageB: { name: string; relPath: string }
  score: number
  reasons: string[]
}

export interface BlindSpotItem {
  area: string
  kind: 'raw_uncovered' | 'needs_synthesis' | 'thin_page'
  detail: string
  suggestedAction: string
}

export interface HealthReport {
  timestamp: string
  wikiTotal: number
  activeCount: number
  archivedCount: number
  brokenLinks: BrokenLinkReport
  issues: HealthIssue[]
  orphans: { name: string; relPath: string }[]
  synonymCandidates: SynonymCandidate[]
  blindSpots: BlindSpotItem[]
}

export interface SearchHit {
  relPath: string
  name: string
  layer: 'wiki' | 'raw'
  score: number
  snippet: string
  category: string
}

export interface IndexSyncPreview {
  inSync: boolean
  additions: number
  deletions: number
  unifiedDiff: string
  logPreview: string
  proposedContent: string
  currentStats: { total: number; active: number; archived: number }
}

export interface RawTreeNode {
  name: string
  relPath: string
  isDir: boolean
  status?: 'ingested' | 'uningested' | 'modified'
  size?: number
  mtimeMs?: number
  children?: RawTreeNode[]
}

export interface RawFileDetail {
  relPath: string
  name: string
  content: string
  frontmatter?: WikiFrontmatter
  body?: string
  size: number
  mtimeMs: number
  status: 'ingested' | 'uningested' | 'modified'
  citations: { name: string; relPath: string; hasAnchor: boolean }[]
}

export type RawIngestSourceType = 'web' | 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'html' | 'txt'
export type RawIngestWarningCode =
  | 'spa_fallback'
  | 'scanned_pdf_suspected'
  | 'empty_content'
  | 'truncated_content'

export interface RawIngestWarning {
  code: RawIngestWarningCode
  message: string
}

export interface RawIngestPreviewResult {
  sourceType: RawIngestSourceType
  title: string
  suggestedFileName: string
  suggestedDirRel: string
  frontmatter: Record<string, unknown>
  body: string
  markdown: string
  charCount: number
  pageCount?: number
  warnings: RawIngestWarning[]
  sourceUrl?: string
  sourceFilePath?: string
  sourceFileName?: string
  usedBrowserFallback?: boolean
}

export interface RawIngestCommitInput {
  targetDirRel: string
  fileName: string
  markdown: string
  sourceFilePath?: string
}

export interface RawBatchImportItemResult {
  sourcePath: string
  sourceName: string
  status: 'ok' | 'warning' | 'error'
  relPath?: string
  attachmentRelPath?: string
  warnings?: RawIngestWarning[]
  error?: string
}

export interface RawBatchImportResult {
  items: RawBatchImportItemResult[]
  successCount: number
  warningCount: number
  errorCount: number
}

export interface DeleteImpactPreview {
  rawRelPath: string
  sourcePagesToDelete: { name: string; relPath: string }[]
  downstreamAnchorPages: { name: string; relPath: string }[]
  legacyNoAnchorPages: { name: string; relPath: string }[]
  attachmentToDelete?: {
    relPath: string
    exists: boolean
    sharedByOthers: boolean
    sharedBy?: string[]
  }
}

export interface SyncQueueItem {
  rawRelPath: string
  kind: 'added' | 'modified' | 'deleted'
  detectedAt: string
}

export interface SyncResult {
  timestamp: string
  processed: SyncQueueItem[]
  createdSources: string[]
  updatedPages: string[]
  deletedSources: string[]
  legacyFlaggedPages: string[]
  candidateConcepts: string[]
  snapshotId: string | null
  healthSummary: { broken: number; errors: number; orphans: number }
}

export interface BackupSnapshot {
  id: string
  createdAt: string
  reason: string
  status: 'pending' | 'committed' | 'rolled_back'
  files: string[]
  createdFiles?: string[]
}

export interface TrashItem {
  id: string
  deletedAt: string
  originalRelPath: string
  size: number
  attachmentRelPath?: string
  attachmentSize?: number
}

export interface OpenCodeStatus {
  installed: boolean
  binaryPath: string | null
  source: 'userData' | 'bundled' | 'none'
  version: string | null
  configPath: string
}

export interface OpenCodeProviderConfig {
  id: string
  name?: string
  apiKey: string
  baseURL: string
  npm?: string
  models: string[]
}

export interface OpenCodeConfigData {
  model: string
  providerName: string
  baseURL: string
  apiKey: string
  autoApprove: boolean
  rawJson: string
  providers: Record<string, OpenCodeProviderConfig>
}

export interface OpenCodeProviderItem {
  id: string
  name: string
  env: string[]
  defaultBaseURL: string
  apiStyle: OpenCodeApiStyle
  modelCount: number
  popularRank: number | null
  searchAliases: string[]
  featuredModels: string[]
  isCustom: boolean
  configured: boolean
  hasApiKey: boolean
  apiKey: string
  baseURL: string
  customModels: string[]
  npm?: string
}

export interface OpenCodeDetectedModel {
  id: string
  fullId: string
  name?: string
  source: 'both' | 'remote' | 'opencode'
}

export interface OpenCodeModelDetectResult {
  providerId: string
  ok: boolean
  probeStatus: 'verified' | 'auth_failed' | 'network_error' | 'catalog_only'
  message: string
  latencyMs: number
  models: OpenCodeDetectedModel[]
  remoteCount: number
  cliCount: number
}

export interface OpenCodeTemplate {
  id: string
  name: string
  badge: string
  description: string
  prompt: string
  builtin?: boolean
}

export type OpenCodeStepKind = 'read' | 'write' | 'search' | 'command' | 'web' | 'think' | 'task' | 'other'

export interface OpenCodeRunStep {
  id: string
  kind: OpenCodeStepKind
  label: string
  target?: string
  detail?: string
  status: 'running' | 'completed' | 'error'
  durationMs?: number
  error?: string
}

export interface OpenCodeFileChange {
  relPath: string
  kind: 'added' | 'modified' | 'deleted'
  additions: number
  deletions: number
  unifiedDiff: string
}

export interface OpenCodeRunUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cost: number
}

export type OpenCodeRunPhase = 'report' | 'execute'

export interface OpenCodeProposalItem {
  id: string
  title: string
  pages: string[]
  reason: string
  action: string
}

export interface OpenCodeProposalAdvisory {
  title: string
  detail: string
}

export interface OpenCodeProposalReport {
  source: 'structured' | 'fallback'
  summary: string
  items: OpenCodeProposalItem[]
  advisories: OpenCodeProposalAdvisory[]
  cleanMarkdown: string
}

export interface OpenCodeExecuteSelection {
  selectedItemIds?: string[]
  extraNotes?: string
}

export interface RunOpenCodeTaskInput {
  templateId: string
  title: string
  prompt: string
  phase?: OpenCodeRunPhase
  sourceRunId?: string
  createBackupSnapshot?: boolean
}

export interface SaveCustomOpenCodeTaskInput {
  id?: string
  name: string
  badge?: string
  description: string
  prompt: string
}

export interface OpenCodeRun {
  id: string
  workspaceId?: string
  startedAt: string
  endedAt: string | null
  status: 'running' | 'success' | 'error' | 'cancelled'
  templateId: string
  title: string
  prompt: string
  command: string
  exitCode: number | null
  output: string
  model?: string
  reportMarkdown?: string
  summary?: string
  steps?: OpenCodeRunStep[]
  activeStepText?: string
  fileChanges?: OpenCodeFileChange[]
  usage?: OpenCodeRunUsage
  errorMessage?: string
  phase?: OpenCodeRunPhase
  sourceRunId?: string
  snapshotId?: string
  snapshotRolledBack?: boolean
  snapshotWarning?: string
}

export interface OpenCodeStreamEvent {
  runId: string
  type: 'chunk' | 'update' | 'done' | 'status'
  chunk?: string
  run?: OpenCodeRun
}

export interface ExternalFileChangeEvent {
  relPath: string
  mtimeMs: number
}

export interface ElectronAPI {
  platform: NodeJS.Platform
  getSettings: () => Promise<AppSettings>
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  resetPreferences: () => Promise<AppSettings>
  setEditorDirty: (dirty: boolean) => Promise<void>
  openUserDataDir: () => Promise<void>
  chooseOpenCodeSourceDirectory: () => Promise<AppSettings | null>
  pickDirectory: (title?: string) => Promise<string | null>
  pickRawFiles: () => Promise<string[]>
  getPathForFile: (file: File) => string
  importWorkspace: (dirPath: string) => Promise<{ settings: AppSettings; workspace: WorkspaceInfo }>
  createWorkspace: (input: CreateWorkspaceInput) => Promise<{ settings: AppSettings; workspace: WorkspaceInfo }>
  switchWorkspace: (workspaceId: string) => Promise<AppSettings>
  renameWorkspace: (workspaceId: string, name: string) => Promise<AppSettings>
  removeWorkspace: (workspaceId: string) => Promise<AppSettings>
  openInFinder: (relPath?: string) => Promise<void>
  openInObsidian: (relPath: string) => Promise<void>
  openInExternalEditor: (relPath: string) => Promise<void>
  getOverview: () => Promise<OverviewStats>
  listPages: () => Promise<WikiPageSummary[]>
  readPage: (relPath: string) => Promise<WikiPageDetail>
  savePage: (
    relPath: string,
    payload: { rawContent?: string; frontmatter?: Record<string, unknown>; body?: string; fromCrepe?: boolean }
  ) => Promise<WikiPageDetail>
  archivePage: (relPath: string) => Promise<WikiPageDetail>
  searchBM25: (query: string) => Promise<SearchHit[]>
  manualGitCommit: (message: string) => Promise<{ committed: boolean; output: string }>
  runHealthCheck: () => Promise<HealthReport>
  previewIndexSync: () => Promise<IndexSyncPreview>
  applyIndexSync: () => Promise<{ preview: IndexSyncPreview; health: HealthReport }>
  getLogs: () => Promise<LogDocumentData>
  appendLogEntry: (input: AppendLogInput) => Promise<LogDocumentData>
  getRawTree: () => Promise<{
    tree: RawTreeNode[]
    stats: { totalMarkdown: number; ingested: number; uningested: number; modified: number }
  }>
  readRawFile: (relPath: string) => Promise<RawFileDetail>
  saveRawFile: (
    relPath: string,
    content: string,
    opts?: { fromCrepe?: boolean; frontmatter?: Record<string, unknown>; createOnly?: boolean }
  ) => Promise<RawFileDetail>
  uploadRawFiles: (targetDirRel: string, sourcePaths: string[]) => Promise<string[]>
  previewRawUrlIngest: (url: string) => Promise<RawIngestPreviewResult>
  previewRawFileIngest: (sourcePath: string) => Promise<RawIngestPreviewResult>
  commitRawIngest: (
    input: RawIngestCommitInput
  ) => Promise<{ detail: RawFileDetail; attachmentRelPath?: string }>
  importRawFilesBatch: (targetDirRel: string, sourcePaths: string[]) => Promise<RawBatchImportResult>
  openRawAttachment: (relPath: string) => Promise<void>
  previewRawDelete: (relPath: string) => Promise<DeleteImpactPreview>
  deleteRawFile: (relPath: string, opts?: { deleteAttachment?: boolean }) => Promise<TrashItem>
  scanExternalRaw: () => Promise<{ added: string[]; modified: string[]; deleted: string[] }>
  getSyncQueue: () => Promise<SyncQueueItem[]>
  flushSyncQueue: () => Promise<SyncResult | null>
  clearSyncQueue: () => Promise<SyncQueueItem[]>
  listSnapshots: () => Promise<BackupSnapshot[]>
  restoreSnapshot: (snapshotId: string) => Promise<{ restored: string[]; removed?: string[] }>
  listTrash: () => Promise<TrashItem[]>
  restoreTrash: (trashId: string) => Promise<TrashItem>
  emptyTrash: (workspaceId?: string) => Promise<{ removedCount: number; freedBytes: number }>
  getOpenCodeStatus: () => Promise<OpenCodeStatus>
  readOpenCodeConfig: () => Promise<OpenCodeConfigData>
  saveOpenCodeConfig: (patch: Partial<OpenCodeConfigData>) => Promise<OpenCodeConfigData>
  listOpenCodeProviders: () => Promise<OpenCodeProviderItem[]>
  saveOpenCodeProvider: (input: {
    id: string
    apiKey: string
    baseURL?: string
    name?: string
    apiStyle?: OpenCodeApiStyle
    isCustom?: boolean
    customModels?: string[]
  }) => Promise<{ config: OpenCodeConfigData; providers: OpenCodeProviderItem[] }>
  removeOpenCodeProvider: (
    providerId: string
  ) => Promise<{ config: OpenCodeConfigData; providers: OpenCodeProviderItem[] }>
  setOpenCodeDefaultModel: (input: {
    fullModelId: string
    registerCustom?: boolean
    modelName?: string
  }) => Promise<OpenCodeConfigData>
  detectOpenCodeModels: (input: {
    providerId: string
    apiKey?: string
    baseURL?: string
    apiStyle?: OpenCodeApiStyle
    isCustom?: boolean
  }) => Promise<OpenCodeModelDetectResult>
  listOpenCodeTemplates: () => Promise<OpenCodeTemplate[]>
  saveOpenCodeTemplates: (templates: OpenCodeTemplate[]) => Promise<OpenCodeTemplate[]>
  resetOpenCodeTemplates: () => Promise<OpenCodeTemplate[]>
  saveCustomOpenCodeTask: (input: SaveCustomOpenCodeTaskInput) => Promise<OpenCodeTemplate[]>
  deleteCustomOpenCodeTask: (taskId: string) => Promise<OpenCodeTemplate[]>
  listOpenCodeRuns: () => Promise<OpenCodeRun[]>
  clearOpenCodeRuns: (workspaceId?: string) => Promise<OpenCodeRun[]>
  runOpenCodeTask: (input: RunOpenCodeTaskInput) => Promise<OpenCodeRun>
  cancelOpenCodeRun: (runId: string) => Promise<boolean>
  checkOpenCodeUpdate: () => Promise<{
    currentVersion: string | null
    latestVersion: string | null
    assetUrl: string | null
    hasUpdate: boolean
  }>
  installOpenCodeUpdate: (assetUrl: string) => Promise<OpenCodeStatus>
  rebuildOpenCodeFromSource: () => Promise<OpenCodeStatus>
  onQueueUpdate: (cb: (queue: SyncQueueItem[]) => void) => () => void
  onAutoSynced: (cb: (res: SyncResult) => void) => () => void
  onSyncOverflow: (cb: (count: number) => void) => () => void
  onExternalFileChange: (cb: (ev: ExternalFileChangeEvent) => void) => () => void
  onOpenCodeStream: (cb: (ev: OpenCodeStreamEvent) => void) => () => void
}
