import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { createSnapshotFromBuffers, renameReplacingFile, writeFileAtomic } from './safety'
import {
  OPENCODE_BIN_NAME,
  buildAugmentedEnv,
  matchOpenCodeReleaseAsset
} from './runtime-env'
import {
  OpenCodeJsonStreamParser,
  captureVaultMetaSnapshot,
  captureMaintenanceBackupBaseline,
  collectMaintenanceSnapshotDelta,
  diffVaultSnapshots,
  formatFriendlyError,
  normalizeLegacyRun
} from './opencode-stream-parser'
import {
  BUILTIN_TASK_IDS,
  LEGACY_BUILTIN_TEMPLATE_IDS,
  wrapReportPrompt
} from '@shared/opencode-proposal'
import { translate, type AppLanguage } from '@shared/i18n'
import { tMain } from './main-i18n'
import type {
  OpenCodeApiStyle,
  OpenCodeConfigData,
  OpenCodeDetectedModel,
  OpenCodeModelDetectResult,
  OpenCodeProviderConfig,
  OpenCodeProviderItem,
  OpenCodeRun,
  OpenCodeStatus,
  OpenCodeStreamEvent,
  OpenCodeTemplate,
  RunOpenCodeTaskInput,
  SaveCustomOpenCodeTaskInput
} from '@shared/types'
import builtinProvidersRaw from '../data/opencode-providers.json'

interface BuiltinProviderCatalogEntry {
  id: string
  name: string
  env: string[]
  defaultBaseURL: string
  apiStyle: OpenCodeApiStyle
  modelCount: number
  popularRank: number | null
  searchAliases: string[]
  featuredModels: string[]
}

const BUILTIN_PROVIDERS = builtinProvidersRaw as BuiltinProviderCatalogEntry[]
const BUILTIN_PROVIDER_MAP = new Map<string, BuiltinProviderCatalogEntry>(
  BUILTIN_PROVIDERS.map((p) => [p.id, p])
)

const execFileAsync = promisify(execFile)

export const BUILTIN_TEMPLATES: OpenCodeTemplate[] = [
  {
    id: 'semantic-audit',
    name: '语义纠错与矛盾排查',
    badge: '纠错排查',
    description: '查跨页事实冲突、过时结论与口径打架，先给精简修正提案',
    prompt: wrapReportPrompt(
      '检查 wiki/ 中各页面之间是否存在事实冲突、过时结论、口径打架或自相矛盾之处，列出需要修正的具体条目与改法。'
    )
  },
  {
    id: 'structure-cleanup',
    name: '知识去重与结构整理',
    badge: '结构整理',
    description: '识别同义重复页、断链/孤儿页与老页残留废句，先给整理提案',
    prompt: wrapReportPrompt(
      '排查 wiki/ 中的同义重复页面、断链与孤儿页，以及老页面中因来源删除残留的无效陈述，给出合并、归档、修链或清理提案。'
    )
  },
  {
    id: 'source-fusion',
    name: '新资料深度融合',
    badge: '深度融合',
    description: '对照近期新增或更新的 raw/ 与来源页，规划融入对应实体概念页',
    prompt: wrapReportPrompt(
      '对照近期新增或更新的 raw/ 原始资料及其 wiki/sources/ 摘要页，评估应如何将新知识点深度融合改写进对应的实体页与概念页主结构。'
    )
  },
  {
    id: 'gap-synthesis',
    name: '知识盲区与综合页提案',
    badge: '综合拓展',
    description: '发掘可新建的对比/综合页提案，并将缺资料盲区列为只读参考',
    prompt: wrapReportPrompt(
      '扫描当前知识库主题覆盖情况：1) 找出值得新建的对比页或综合页（放入 items 供用户勾选新建）；2) 总结 3-5 个缺少 raw/ 一手资料的知识盲区及推荐调研问题（仅放入 advisories 作为只读参考）。',
      { allowCreatePages: true, hasAdvisories: true }
    )
  }
]

export class OpenCodeManager {
  private activeProcs = new Map<string, ChildProcess>()
  private activeRunCompletions = new Map<string, Promise<void>>()
  private cancellingRuns = new Map<string, Promise<void>>()
  private executeReserved = false
  private activeExecuteRunIds = new Set<string>()
  private activeTempConfigDirs = new Map<string, string>()
  private runs: OpenCodeRun[] = []
  private binaryOpRunning = false
  private language: AppLanguage = 'zh-CN'

  constructor(
    private stateDir: string,
    private bundledBinPath: string,
    private onStream: (ev: OpenCodeStreamEvent) => void,
    private onExecuteStateChange?: (running: boolean) => void
  ) {
    this.loadRunHistory()
  }

  setLanguage(lang: AppLanguage): void {
    this.language = lang
  }

  hasActiveExecuteRun(): boolean {
    return this.executeReserved || this.activeExecuteRunIds.size > 0
  }

  hasActiveRuns(): boolean {
    return this.activeProcs.size > 0
  }

  beginExecuteReservation(): () => void {
    if (this.executeReserved || this.hasActiveRuns() || this.binaryOpRunning) {
      throw new Error(translate(this.language, 'ocManager.binaryBusy'))
    }
    this.executeReserved = true
    this.onExecuteStateChange?.(true)
    return () => {
      this.executeReserved = false
      if (!this.hasActiveExecuteRun()) this.onExecuteStateChange?.(false)
    }
  }

  private cleanupTempConfigDir(runId: string): void {
    const dir = this.activeTempConfigDirs.get(runId)
    if (!dir) return
    this.activeTempConfigDirs.delete(runId)
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    } catch {
      // ignore temp dir cleanup failure
    }
  }

  private markExecuteEnded(runId: string): void {
    if (!this.activeExecuteRunIds.has(runId)) return
    this.activeExecuteRunIds.delete(runId)
    if (!this.hasActiveExecuteRun()) {
      this.onExecuteStateChange?.(false)
    }
  }

  private get userBinPath(): string {
    return path.join(this.stateDir, 'bin', OPENCODE_BIN_NAME)
  }

  private get runtimeIsolatedEnv(): Record<string, string> {
    const runtimeRoot = path.join(this.stateDir, 'opencode-runtime')
    return {
      XDG_DATA_HOME: path.join(runtimeRoot, 'data'),
      XDG_CACHE_HOME: path.join(runtimeRoot, 'cache'),
      XDG_STATE_HOME: path.join(runtimeRoot, 'state')
    }
  }

  private get configDir(): string {
    return path.join(this.stateDir, 'opencode')
  }

  private get configPath(): string {
    return path.join(this.configDir, 'opencode.json')
  }

  private get runsFile(): string {
    return path.join(this.stateDir, 'runs', 'opencode-runs.json')
  }

  private get templatesFile(): string {
    return path.join(this.configDir, 'templates.json')
  }

  resolveBinary(): { path: string | null; source: 'userData' | 'bundled' | 'none' } {
    if (fs.existsSync(this.userBinPath)) {
      return { path: this.userBinPath, source: 'userData' }
    }
    if (fs.existsSync(this.bundledBinPath)) {
      return { path: this.bundledBinPath, source: 'bundled' }
    }
    return { path: null, source: 'none' }
  }

  async getStatus(): Promise<OpenCodeStatus> {
    this.ensureConfigExists()
    const resolved = this.resolveBinary()
    if (!resolved.path) {
      return {
        installed: false,
        binaryPath: null,
        source: 'none',
        version: null,
        configPath: this.configPath
      }
    }
    let version: string | null = null
    try {
      const { stdout } = await execFileAsync(resolved.path, ['--version'], {
        env: buildAugmentedEnv(this.runtimeIsolatedEnv),
        timeout: 8000
      })
      version = stdout.trim().split('\n')[0] || null
    } catch {
      version = null
    }
    return {
      installed: true,
      binaryPath: resolved.path,
      source: resolved.source,
      version,
      configPath: this.configPath
    }
  }

  private ensureConfigExists(): void {
    if (fs.existsSync(this.configPath)) return
    const initial = {
      $schema: 'https://opencode.ai/config.json',
      model: '',
      provider: {},
      permission: {
        '*': 'allow',
        bash: 'ask'
      }
    }
    writeFileAtomic(this.configPath, JSON.stringify(initial, null, 2), 0o600)
  }

  private readParsedConfig(): Record<string, unknown> {
    this.ensureConfigExists()
    const rawJson = fs.readFileSync(this.configPath, 'utf-8')
    try {
      const parsed = JSON.parse(rawJson)
      return isPlainObject(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  private writeRawConfigObject(obj: Record<string, unknown>): void {
    writeFileAtomic(this.configPath, JSON.stringify(obj, null, 2), 0o600)
  }

  readConfig(): OpenCodeConfigData {
    this.ensureConfigExists()
    const rawJson = fs.readFileSync(this.configPath, 'utf-8')
    let parsed: Record<string, unknown> = {}
    try {
      const candidate = JSON.parse(rawJson)
      if (isPlainObject(candidate)) parsed = candidate
    } catch {
      parsed = {}
    }

    const rawProviders = isPlainObject(parsed.provider) ? parsed.provider : {}
    const providers: Record<string, OpenCodeProviderConfig> = {}
    for (const [id, entry] of Object.entries(rawProviders)) {
      if (!isPlainObject(entry)) continue
      const opts = isPlainObject(entry.options) ? entry.options : {}
      const rawModels = isPlainObject(entry.models) ? entry.models : {}
      providers[id] = {
        id,
        name: typeof entry.name === 'string' ? entry.name : undefined,
        apiKey: typeof opts.apiKey === 'string' ? opts.apiKey : '',
        baseURL: typeof opts.baseURL === 'string' ? opts.baseURL : '',
        npm: typeof entry.npm === 'string' ? entry.npm : undefined,
        models: Object.keys(rawModels)
      }
    }

    const modelStr = String(parsed.model ?? '')
    const modelProvId = modelStr.includes('/') ? modelStr.split('/')[0] : ''
    const primaryKey =
      (modelProvId && providers[modelProvId] ? modelProvId : Object.keys(providers)[0]) ?? ''
    const primaryProv = primaryKey ? providers[primaryKey] : undefined
    const perm = isPlainObject(parsed.permission) ? parsed.permission : {}

    return {
      model: modelStr,
      providerName: primaryKey,
      baseURL: primaryProv?.baseURL ?? '',
      apiKey: primaryProv?.apiKey ?? '',
      autoApprove: perm['*'] === 'allow' && perm.bash === 'allow',
      rawJson,
      providers
    }
  }

  saveConfig(data: Partial<OpenCodeConfigData>): OpenCodeConfigData {
    this.ensureConfigExists()
    if (typeof data.rawJson === 'string' && data.rawJson.trim()) {
      let check: unknown
      try {
        check = JSON.parse(data.rawJson)
      } catch (e) {
        throw new Error(tMain('err.oc.configJsonSyntax', { detail: e instanceof Error ? e.message : String(e) }, this.language))
      }
      if (!isPlainObject(check)) {
        throw new Error(tMain('err.oc.configMustBeObject', undefined, this.language))
      }
      this.writeRawConfigObject(check)
      return this.readConfig()
    }

    const cur = this.readParsedConfig()
    if (data.model !== undefined) cur.model = data.model.trim()
    if (data.providerName !== undefined || data.baseURL !== undefined || data.apiKey !== undefined) {
      const provName = (data.providerName ?? 'custom').trim() || 'custom'
      const providers = isPlainObject(cur.provider) ? { ...cur.provider } : {}
      const existingProv = isPlainObject(providers[provName]) ? { ...providers[provName] } : {}
      const existingOpts = isPlainObject(existingProv.options) ? { ...existingProv.options } : {}
      providers[provName] = {
        ...existingProv,
        options: {
          ...existingOpts,
          ...(data.baseURL !== undefined ? { baseURL: data.baseURL.trim() } : {}),
          ...(data.apiKey !== undefined ? { apiKey: data.apiKey.trim() } : {})
        }
      }
      cur.provider = providers
    }
    if (data.autoApprove !== undefined) {
      const prevPerm = isPlainObject(cur.permission) ? { ...cur.permission } : {}
      cur.permission = data.autoApprove
        ? { ...prevPerm, '*': 'allow', bash: 'allow' }
        : { ...prevPerm, '*': 'allow', bash: 'ask' }
    }
    this.writeRawConfigObject(cur)
    return this.readConfig()
  }

  listProviders(): OpenCodeProviderItem[] {
    const cfg = this.readConfig()
    const items: OpenCodeProviderItem[] = []
    const seen = new Set<string>()

    for (const builtin of BUILTIN_PROVIDERS) {
      seen.add(builtin.id)
      const saved = cfg.providers[builtin.id]
      const configured = Boolean(saved)
      const apiKey = saved?.apiKey ?? ''
      items.push({
        id: builtin.id,
        name: builtin.name,
        env: builtin.env,
        defaultBaseURL: builtin.defaultBaseURL,
        apiStyle: builtin.apiStyle,
        modelCount: builtin.modelCount,
        popularRank: builtin.popularRank,
        searchAliases: builtin.searchAliases,
        featuredModels: builtin.featuredModels,
        isCustom: false,
        configured,
        hasApiKey: apiKey.trim().length > 0,
        apiKey,
        baseURL: saved?.baseURL ?? '',
        customModels: saved?.models ?? [],
        npm: saved?.npm
      })
    }

    for (const [id, saved] of Object.entries(cfg.providers)) {
      if (seen.has(id)) continue
      const apiStyle: OpenCodeApiStyle = saved.npm?.includes('anthropic')
        ? 'anthropic'
        : saved.npm?.includes('google')
          ? 'google'
          : 'openai'
      items.push({
        id,
        name: saved.name || id,
        env: [],
        defaultBaseURL: saved.baseURL || '',
        apiStyle,
        modelCount: saved.models.length,
        popularRank: null,
        searchAliases: ['自定义', 'custom', '中转'],
        featuredModels: saved.models,
        isCustom: true,
        configured: true,
        hasApiKey: saved.apiKey.trim().length > 0,
        apiKey: saved.apiKey,
        baseURL: saved.baseURL,
        customModels: saved.models,
        npm: saved.npm
      })
    }

    return items.sort((a, b) => {
      if (a.configured !== b.configured) return a.configured ? -1 : 1
      if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1
      if (a.popularRank !== null && b.popularRank !== null) return a.popularRank - b.popularRank
      if (a.popularRank !== null) return -1
      if (b.popularRank !== null) return 1
      return a.name.localeCompare(b.name)
    })
  }

  saveProviderConfig(input: {
    id: string
    apiKey: string
    baseURL?: string
    name?: string
    apiStyle?: OpenCodeApiStyle
    isCustom?: boolean
    customModels?: string[]
  }): { config: OpenCodeConfigData; providers: OpenCodeProviderItem[] } {
    const rawId = input.id.trim()
    const normalizedId = rawId
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
    if (!normalizedId) {
      throw new Error(tMain('err.oc.providerIdRequired', undefined, this.language))
    }
    const builtin = BUILTIN_PROVIDER_MAP.get(rawId) ?? BUILTIN_PROVIDER_MAP.get(normalizedId)
    if (input.isCustom && builtin) {
      throw new Error(tMain('err.oc.providerIdReserved', { id: builtin.id }, this.language))
    }
    const id = builtin ? builtin.id : normalizedId

    const cur = this.readParsedConfig()
    const providers = isPlainObject(cur.provider) ? { ...cur.provider } : {}
    const existing = isPlainObject(providers[id]) ? { ...providers[id] } : {}
    const existingOpts = isPlainObject(existing.options) ? { ...existing.options } : {}

    const cleanKey = input.apiKey.trim()
    const cleanUrl = (input.baseURL ?? '').trim().replace(/\/+$/, '')

    if (cleanKey) {
      existingOpts.apiKey = cleanKey
    } else {
      delete existingOpts.apiKey
    }

    if (builtin) {
      if (cleanUrl && cleanUrl !== builtin.defaultBaseURL) {
        existingOpts.baseURL = cleanUrl
      } else {
        delete existingOpts.baseURL
      }
    } else {
      if (!cleanUrl) {
        throw new Error(tMain('err.oc.providerBaseUrlRequired', undefined, this.language))
      }
      existingOpts.baseURL = cleanUrl
      existing.name = input.name?.trim() || existing.name || id
      existing.npm =
        input.apiStyle === 'anthropic'
          ? '@ai-sdk/anthropic'
          : input.apiStyle === 'google'
            ? '@ai-sdk/google'
            : '@ai-sdk/openai-compatible'
    }

    if (Array.isArray(input.customModels)) {
      const modelsObj: Record<string, { name: string }> = {}
      const prevModels = isPlainObject(existing.models) ? existing.models : {}
      for (const m of input.customModels) {
        const cleanM = m.trim()
        if (!cleanM) continue
        const prevEntry = isPlainObject(prevModels[cleanM]) ? prevModels[cleanM] : undefined
        modelsObj[cleanM] = { name: typeof prevEntry?.name === 'string' && prevEntry.name ? prevEntry.name : cleanM }
      }
      if (Object.keys(modelsObj).length > 0) {
        existing.models = modelsObj
      } else {
        delete existing.models
      }
    }

    const hasModels = isPlainObject(existing.models) && Object.keys(existing.models).length > 0
    if (builtin && Object.keys(existingOpts).length === 0 && !hasModels) {
      delete providers[id]
    } else {
      existing.options = existingOpts
      providers[id] = existing
    }
    cur.provider = providers
    this.writeRawConfigObject(cur)
    return { config: this.readConfig(), providers: this.listProviders() }
  }

  removeProviderConfig(providerId: string): {
    config: OpenCodeConfigData
    providers: OpenCodeProviderItem[]
  } {
    const cur = this.readParsedConfig()
    const providers = {
      ...((cur.provider as Record<string, Record<string, unknown>> | undefined) ?? {})
    }
    delete providers[providerId]
    cur.provider = providers
    this.writeRawConfigObject(cur)
    return { config: this.readConfig(), providers: this.listProviders() }
  }

  setDefaultModel(input: {
    fullModelId: string
    registerCustom?: boolean
    modelName?: string
  }): OpenCodeConfigData {
    const full = input.fullModelId.trim()
    if (!full || !full.includes('/')) {
      throw new Error(tMain('err.oc.invalidDefaultModel', undefined, this.language))
    }
    const slashIdx = full.indexOf('/')
    const providerId = full.slice(0, slashIdx)
    const modelId = full.slice(slashIdx + 1)
    const cur = this.readParsedConfig()
    cur.model = full

    if (input.registerCustom) {
      const providers = {
        ...((cur.provider as Record<string, Record<string, unknown>> | undefined) ?? {})
      }
      const prov = { ...(providers[providerId] ?? {}) }
      const models = {
        ...((prov.models as Record<string, Record<string, unknown>> | undefined) ?? {})
      }
      if (!models[modelId]) {
        models[modelId] = { name: input.modelName?.trim() || modelId }
      }
      prov.models = models
      providers[providerId] = prov
      cur.provider = providers
    }

    this.writeRawConfigObject(cur)
    return this.readConfig()
  }

  async detectProviderModels(input: {
    providerId: string
    apiKey?: string
    baseURL?: string
    apiStyle?: OpenCodeApiStyle
    isCustom?: boolean
  }): Promise<OpenCodeModelDetectResult> {
    const started = Date.now()
    const providerId = input.providerId.trim()
    const builtin = BUILTIN_PROVIDER_MAP.get(providerId)
    const cfg = this.readConfig()
    const saved = cfg.providers[providerId]

    const apiKey = (input.apiKey ?? saved?.apiKey ?? '').trim()
    const baseURL = (input.baseURL ?? saved?.baseURL ?? builtin?.defaultBaseURL ?? '')
      .trim()
      .replace(/\/+$/, '')
    const apiStyle: OpenCodeApiStyle =
      input.apiStyle ??
      builtin?.apiStyle ??
      (saved?.npm?.includes('anthropic')
        ? 'anthropic'
        : saved?.npm?.includes('google')
          ? 'google'
          : 'openai')

    const isLocalHost =
      /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(baseURL)

    if (!apiKey && !isLocalHost && providerId !== 'opencode') {
      return {
        providerId,
        ok: false,
        probeStatus: 'auth_failed',
        message: translate(this.language, 'ocManager.detect.authFailed', { detail: 'API Key missing' }),
        latencyMs: Date.now() - started,
        models: [],
        remoteCount: 0,
        cliCount: 0
      }
    }

    let probeStatus: OpenCodeModelDetectResult['probeStatus'] = 'catalog_only'
    let probeMessage = ''
    const remoteModels = new Map<string, { id: string; name?: string }>()

    if (baseURL && /^https?:\/\//i.test(baseURL) && !baseURL.includes('${')) {
      const probe = await probeRemoteModels(baseURL, apiKey, apiStyle, this.language)
      probeStatus = probe.status
      probeMessage = probe.message
      for (const m of probe.models) {
        remoteModels.set(m.id, m)
      }
    } else if (baseURL.includes('${')) {
      probeStatus = 'catalog_only'
      probeMessage = translate(this.language, 'ocManager.detect.catalogOnly', {
        total: builtin?.featuredModels.length ?? 0
      })
    } else {
      probeStatus = 'catalog_only'
      probeMessage = translate(this.language, 'ocManager.detect.catalogOnly', {
        total: builtin?.featuredModels.length ?? 0
      })
    }

    const cliModels = new Set<string>()
    if (probeStatus !== 'auth_failed' && probeStatus !== 'network_error') {
      const detectedByCli = await this.queryModelsViaCli(
        providerId,
        apiKey,
        baseURL,
        input.isCustom ?? !builtin,
        apiStyle,
        Array.from(remoteModels.keys())
      )
      for (const id of detectedByCli) {
        cliModels.add(id)
      }
    }

    const merged = new Map<string, OpenCodeDetectedModel>()
    for (const [id, info] of remoteModels.entries()) {
      merged.set(id, {
        id,
        fullId: `${providerId}/${id}`,
        name: info.name,
        source: cliModels.has(id) ? 'both' : 'remote'
      })
    }
    for (const id of cliModels) {
      if (!merged.has(id)) {
        merged.set(id, {
          id,
          fullId: `${providerId}/${id}`,
          source: 'opencode'
        })
      }
    }

    if (merged.size === 0 && builtin && probeStatus !== 'auth_failed' && probeStatus !== 'network_error') {
      for (const id of builtin.featuredModels) {
        merged.set(id, {
          id,
          fullId: `${providerId}/${id}`,
          source: 'opencode'
        })
      }
    }

    const rank = { both: 0, remote: 1, opencode: 2 } as const
    const models = Array.from(merged.values()).sort((a, b) => {
      if (rank[a.source] !== rank[b.source]) return rank[a.source] - rank[b.source]
      return a.id.localeCompare(b.id)
    })

    const ok =
      probeStatus === 'verified' ||
      (probeStatus === 'catalog_only' && models.length > 0)

    const summary =
      probeStatus === 'verified'
        ? translate(this.language, 'ocManager.detect.verified', {
            remote: remoteModels.size,
            total: models.length
          })
        : probeStatus === 'auth_failed'
          ? translate(this.language, 'ocManager.detect.authFailed', { detail: probeMessage })
          : probeStatus === 'network_error'
            ? models.length > 0
              ? translate(this.language, 'ocManager.detect.networkFallback', {
                  detail: probeMessage,
                  total: models.length
                })
              : translate(this.language, 'ocManager.detect.emptyCustom', { detail: probeMessage })
            : probeMessage

    return {
      providerId,
      ok,
      probeStatus,
      message: summary,
      latencyMs: Date.now() - started,
      models,
      remoteCount: remoteModels.size,
      cliCount: cliModels.size
    }
  }

  private async queryModelsViaCli(
    providerId: string,
    apiKey: string,
    baseURL: string,
    isCustom: boolean,
    apiStyle: OpenCodeApiStyle,
    seedModels: string[]
  ): Promise<string[]> {
    const resolved = this.resolveBinary()
    if (!resolved.path) return []

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-models-'))
    const tmpCfgPath = path.join(tmpDir, 'opencode.json')
    try {
      const provEntry: Record<string, unknown> = {
        options: {
          ...(apiKey ? { apiKey } : {}),
          ...(baseURL ? { baseURL } : {})
        }
      }
      if (isCustom) {
        provEntry.name = providerId
        provEntry.npm =
          apiStyle === 'anthropic'
            ? '@ai-sdk/anthropic'
            : apiStyle === 'google'
              ? '@ai-sdk/google'
              : '@ai-sdk/openai-compatible'
        const modelsObj: Record<string, { name: string }> = {}
        for (const m of seedModels.slice(0, 200)) {
          modelsObj[m] = { name: m }
        }
        if (Object.keys(modelsObj).length > 0) {
          provEntry.models = modelsObj
        }
      }
      writeFileAtomic(
        tmpCfgPath,
        JSON.stringify({
          $schema: 'https://opencode.ai/config.json',
          provider: { [providerId]: provEntry }
        }),
        0o600
      )

      const { stdout } = await execFileAsync(resolved.path, ['models', '--standalone'], {
        env: buildAugmentedEnv({
          ...this.runtimeIsolatedEnv,
          OPENCODE_CONFIG: tmpCfgPath,
          OPENCODE_CONFIG_DIR: tmpDir
        }),
        timeout: 12_000,
        maxBuffer: 4 * 1024 * 1024
      })

      const prefix = `${providerId}/`
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith(prefix))
        .map((line) => line.slice(prefix.length))
        .filter(Boolean)
    } catch {
      return []
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  private readCustomTemplates(): OpenCodeTemplate[] {
    if (!fs.existsSync(this.templatesFile)) return []
    try {
      const list = JSON.parse(fs.readFileSync(this.templatesFile, 'utf-8')) as unknown[]
      if (!Array.isArray(list)) return []
      const seen = new Set<string>()
      const customs: OpenCodeTemplate[] = []
      for (const item of list) {
        if (
          !isPlainObject(item) ||
          typeof item.id !== 'string' ||
          typeof item.name !== 'string' ||
          typeof item.prompt !== 'string'
        ) {
          continue
        }
        const id = item.id.trim()
        const name = item.name.trim()
        const prompt = item.prompt.trim()
        if (!id || !name || !prompt) continue
        if (BUILTIN_TASK_IDS.has(id) || LEGACY_BUILTIN_TEMPLATE_IDS.has(id) || seen.has(id)) {
          continue
        }
        seen.add(id)
        customs.push({
          id,
          name,
          badge: typeof item.badge === 'string' && item.badge.trim() ? item.badge.trim() : '自定义',
          description: typeof item.description === 'string' ? item.description.trim() : '',
          prompt,
          builtin: false
        })
      }
      return customs
    } catch {
      return []
    }
  }

  private writeCustomTemplates(customs: OpenCodeTemplate[]): void {
    const cleaned = customs.map((t) => ({
      id: t.id,
      name: t.name,
      badge: t.badge || '自定义',
      description: t.description,
      prompt: t.prompt,
      builtin: false
    }))
    writeFileAtomic(this.templatesFile, JSON.stringify(cleaned, null, 2))
  }

  listTemplates(): OpenCodeTemplate[] {
    const builtins = BUILTIN_TEMPLATES.map((t) => ({ ...t, builtin: true }))
    return [...builtins, ...this.readCustomTemplates()]
  }

  saveCustomTask(input: SaveCustomOpenCodeTaskInput): OpenCodeTemplate[] {
    const name = String(input?.name ?? '').trim()
    const prompt = String(input?.prompt ?? '').trim()
    const description = String(input?.description ?? '').trim()
    const badge = String(input?.badge ?? '').trim() || '自定义'
    if (!name || !prompt) {
      throw new Error(tMain('err.oc.customTaskFieldsRequired', undefined, this.language))
    }

    const rawId = String(input?.id ?? '').trim()
    if (rawId && (BUILTIN_TASK_IDS.has(rawId) || LEGACY_BUILTIN_TEMPLATE_IDS.has(rawId))) {
      throw new Error(tMain('err.oc.builtinTaskEditDenied', undefined, this.language))
    }

    const customs = this.readCustomTemplates()
    if (rawId) {
      const idx = customs.findIndex((t) => t.id === rawId)
      const nextItem: OpenCodeTemplate = { id: rawId, name, badge, description, prompt, builtin: false }
      if (idx >= 0) {
        customs[idx] = nextItem
      } else {
        customs.push(nextItem)
      }
    } else {
      const id = `custom-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
      customs.push({ id, name, badge, description, prompt, builtin: false })
    }

    this.writeCustomTemplates(customs)
    return this.listTemplates()
  }

  deleteCustomTask(taskId: string): OpenCodeTemplate[] {
    const cleanId = String(taskId ?? '').trim()
    if (!cleanId) throw new Error(tMain('err.oc.taskIdRequired', undefined, this.language))
    if (BUILTIN_TASK_IDS.has(cleanId) || LEGACY_BUILTIN_TEMPLATE_IDS.has(cleanId)) {
      throw new Error(tMain('err.oc.builtinTaskDeleteDenied', undefined, this.language))
    }
    const customs = this.readCustomTemplates().filter((t) => t.id !== cleanId)
    this.writeCustomTemplates(customs)
    return this.listTemplates()
  }

  saveTemplates(templates: OpenCodeTemplate[]): OpenCodeTemplate[] {
    if (!Array.isArray(templates)) {
      throw new Error(tMain('err.oc.invalidTemplateList', undefined, this.language))
    }
    const customs: OpenCodeTemplate[] = []
    const seen = new Set<string>()
    for (let idx = 0; idx < templates.length; idx++) {
      const t = templates[idx]
      const id = String(t?.id ?? '').trim()
      const name = String(t?.name ?? '').trim()
      const prompt = String(t?.prompt ?? '').trim()
      if (!id || !name || !prompt) {
        throw new Error(tMain('err.oc.templateFieldsRequired', { number: idx + 1 }, this.language))
      }
      if (BUILTIN_TASK_IDS.has(id) || LEGACY_BUILTIN_TEMPLATE_IDS.has(id) || seen.has(id)) {
        continue
      }
      seen.add(id)
      customs.push({
        id,
        name,
        badge: String(t?.badge ?? '').trim() || '自定义',
        description: String(t?.description ?? '').trim(),
        prompt,
        builtin: false
      })
    }
    this.writeCustomTemplates(customs)
    return this.listTemplates()
  }

  resetTemplates(): OpenCodeTemplate[] {
    if (fs.existsSync(this.templatesFile)) {
      fs.rmSync(this.templatesFile, { force: true })
    }
    return this.listTemplates()
  }

  listRuns(): OpenCodeRun[] {
    return [...this.runs]
  }

  clearRuns(workspaceId?: string): OpenCodeRun[] {
    this.runs = this.runs.filter((r) => r.status === 'running' || this.activeProcs.has(r.id) ||
      (workspaceId !== undefined && r.workspaceId !== undefined && r.workspaceId !== workspaceId))
    this.saveRunHistory()
    return this.listRuns()
  }

  private loadRunHistory(): void {
    if (!fs.existsSync(this.runsFile)) return
    try {
      const list = JSON.parse(fs.readFileSync(this.runsFile, 'utf-8')) as OpenCodeRun[]
      this.runs = list.map((r) =>
        normalizeLegacyRun(
          r.status === 'running'
            ? { ...r, status: 'cancelled', endedAt: r.endedAt ?? r.startedAt, activeStepText: undefined }
            : r
        )
      )
    } catch {
      this.runs = []
    }
  }

  private saveRunHistory(): void {
    this.runs = this.runs.slice(0, 40)
    writeFileAtomic(this.runsFile, JSON.stringify(this.runs))
  }

  async runTask(
    vaultRoot: string,
    input: RunOpenCodeTaskInput,
    workspaceId?: string
  ): Promise<OpenCodeRun> {
    if (this.binaryOpRunning || (this.executeReserved && input.phase !== 'execute') || this.activeProcs.size > 0) {
      throw new Error(tMain('err.oc.taskAlreadyRunning', undefined, this.language))
    }
    this.ensureConfigExists()
    const resolved = this.resolveBinary()
    if (!resolved.path) {
      throw new Error(tMain('err.oc.executableMissing', undefined, this.language))
    }

    const phase = input.phase ?? 'report'
    const isExecute = phase === 'execute'
    const cfg = this.readConfig()
    const args = ['run', '--standalone', '--format', 'json']
    if (isExecute && cfg.autoApprove) args.push('--auto')
    if (cfg.model) args.push('--model', cfg.model)
    args.push('--', input.prompt)

    let beforeSnapshot: ReturnType<typeof captureVaultMetaSnapshot> | undefined
    let backupBaseline: ReturnType<typeof captureMaintenanceBackupBaseline> | undefined
    let beforeSnapshotError: unknown
    try {
      beforeSnapshot = captureVaultMetaSnapshot(vaultRoot)
      if (input.createBackupSnapshot && workspaceId) {
        backupBaseline = captureMaintenanceBackupBaseline(vaultRoot)
      }
    } catch (err) {
      beforeSnapshotError = err
    }

    const parser = new OpenCodeJsonStreamParser(vaultRoot, this.language)

    const run: OpenCodeRun = {
      id: `oc-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      workspaceId,
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: 'running',
      templateId: input.templateId,
      title: input.title,
      prompt: input.prompt,
      command: `${resolved.path} run --standalone --format json ${isExecute && cfg.autoApprove ? '--auto ' : ''}${cfg.model ? `--model ${cfg.model} ` : ''}-- "..."`,
      exitCode: null,
      output: '',
      model: cfg.model || undefined,
      reportMarkdown: '',
      summary: '',
      steps: [],
      activeStepText: translate(this.language, 'ocParser.active.starting'),
      fileChanges: [],
      phase,
      sourceRunId: input.sourceRunId
    }

    let snapshotFinalized = false
    const finalizeBackupSnapshotIfNeeded = () => {
      if (snapshotFinalized || !input.createBackupSnapshot || !workspaceId) return
      snapshotFinalized = true
      try {
        if (!beforeSnapshot || !backupBaseline) throw beforeSnapshotError ?? new Error('Missing backup baseline')
        const delta = collectMaintenanceSnapshotDelta(beforeSnapshot, vaultRoot, backupBaseline)
        if (delta.modifiedOrDeleted.length === 0 && delta.added.length === 0) return
        const snap = createSnapshotFromBuffers(
          this.stateDir,
          workspaceId,
          vaultRoot,
          delta.modifiedOrDeleted,
          delta.added,
          translate(this.language, 'ocManager.snapshotReason', { title: input.title })
        )
        run.snapshotId = snap.id
        run.snapshotRolledBack = false
      } catch (err) {
        console.error('[opencode] createSnapshotFromBuffers failed:', err)
        run.snapshotWarning = translate(this.language, 'ocManager.snapshotWarn', {
          error: err instanceof Error ? err.message : String(err)
        })
      }
    }

    const cloneRun = (): OpenCodeRun => ({
      ...run,
      steps: run.steps ? run.steps.map((s) => ({ ...s })) : [],
      fileChanges: run.fileChanges ? run.fileChanges.map((f) => ({ ...f })) : [],
      usage: run.usage ? { ...run.usage } : undefined
    })

    const applySnapshot = (isFailed = false) => {
      const snap = parser.getSnapshot(isFailed)
      run.reportMarkdown = snap.reportMarkdown
      run.summary = snap.summary
      run.steps = snap.steps
      run.activeStepText = this.cancellingRuns.has(run.id)
        ? translate(this.language, 'ocManager.stopping')
        : snap.activeStepText
      run.usage = snap.usage
      if (snap.errorMessage) {
        run.errorMessage = snap.errorMessage
      }
    }

    let child: ChildProcess
    try {
      let spawnConfigPath = this.configPath
      let spawnConfigDir = this.configDir
      if (!isExecute) {
        const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-ro-'))
        this.activeTempConfigDirs.set(run.id, tmpConfigDir)
        const tmpConfigPath = path.join(tmpConfigDir, 'opencode.json')
        const roCfg: Record<string, unknown> = {
          ...this.readParsedConfig(),
          permission: { '*': 'allow', edit: 'deny', bash: 'deny' }
        }
        writeFileAtomic(tmpConfigPath, JSON.stringify(roCfg, null, 2), 0o600)
        spawnConfigPath = tmpConfigPath
        spawnConfigDir = tmpConfigDir
      } else {
        const notify = !this.hasActiveExecuteRun()
        this.activeExecuteRunIds.add(run.id)
        if (notify) this.onExecuteStateChange?.(true)
      }

      this.runs.unshift(run)
      this.saveRunHistory()
      this.onStream({ runId: run.id, type: 'status', run: cloneRun() })

      const env = buildAugmentedEnv({
        ...this.runtimeIsolatedEnv,
        OPENCODE_CONFIG: spawnConfigPath,
        OPENCODE_CONFIG_DIR: spawnConfigDir
      })
      if (!isExecute) {
        delete env.OPENCODE_CONFIG_CONTENT
        delete env.OPENCODE_PERMISSION
      }
      child = spawn(resolved.path, args, {
        cwd: vaultRoot,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env
      })
    } catch (err) {
      run.status = 'error'
      run.endedAt = new Date().toISOString()
      run.errorMessage = formatFriendlyError(err instanceof Error ? err.message : String(err), this.language)
      run.activeStepText = undefined
      this.cleanupTempConfigDir(run.id)
      this.markExecuteEnded(run.id)
      if (!this.runs.includes(run)) this.runs.unshift(run)
      this.persistCompletedRun(run.id, cloneRun())
      throw err
    }
    this.activeProcs.set(run.id, child)

    let finished = false
    let emitTimer: ReturnType<typeof setTimeout> | null = null
    const flushEmit = () => {
      if (emitTimer) {
        clearTimeout(emitTimer)
        emitTimer = null
      }
      if (!finished) {
        this.onStream({ runId: run.id, type: 'update', run: cloneRun() })
      }
    }
    const scheduleEmit = () => {
      if (emitTimer || finished) return
      emitTimer = setTimeout(() => {
        emitTimer = null
        if (!finished) {
          this.onStream({ runId: run.id, type: 'update', run: cloneRun() })
        }
      }, 80)
    }

    const stdoutDecoder = new StringDecoder('utf-8')
    const stderrDecoder = new StringDecoder('utf-8')
    child.stdout?.on('data', (buf: Buffer) => {
      if (parser.feedStdout(stdoutDecoder.write(buf))) {
        applySnapshot(false)
        scheduleEmit()
      }
    })
    child.stderr?.on('data', (buf: Buffer) => {
      if (parser.feedStderr(stderrDecoder.write(buf))) {
        applySnapshot(false)
        scheduleEmit()
      }
    })

    let processError: Error | undefined
    child.on('error', (err) => { processError = err })
    const completion = new Promise<void>((resolve) => {
      child.once('close', (code) => {
        void (async () => {
          finished = true
          if (emitTimer) clearTimeout(emitTimer)
          const termination = this.cancellingRuns.get(run.id)
          if (termination) {
            try {
              await termination
            } catch (termErr) {
              console.warn('[opencode] Process termination reported an error during cancel:', termErr)
            }
          }
          try {
            parser.feedStdout(stdoutDecoder.end())
            parser.feedStderr(stderrDecoder.end())
            parser.flush()
            run.status = termination ? 'cancelled' : code === 0 && !processError ? 'success' : 'error'
            const failed = run.status === 'error'
            applySnapshot(failed)
            if (processError) run.errorMessage = formatFriendlyError(processError.message, this.language)
            if (failed && !run.errorMessage) run.errorMessage = translate(this.language, 'ocManager.runFailed')
          } catch (err) {
            run.status = 'error'
            run.errorMessage = formatFriendlyError(String(err), this.language)
          } finally {
            finalizeBackupSnapshotIfNeeded()
            try {
              run.fileChanges = beforeSnapshot ? diffVaultSnapshots(beforeSnapshot, vaultRoot) : []
            } catch {
              run.fileChanges = []
            }
            run.activeStepText = undefined
            run.exitCode = code
            run.endedAt = new Date().toISOString()
            this.activeProcs.delete(run.id)
            this.cancellingRuns.delete(run.id)
            this.activeRunCompletions.delete(run.id)
            this.cleanupTempConfigDir(run.id)
            this.markExecuteEnded(run.id)
            this.persistCompletedRun(run.id, cloneRun())
            resolve()
          }
        })()
      })
    })
    this.activeRunCompletions.set(run.id, completion)

    void flushEmit
    return cloneRun()
  }

  private persistCompletedRun(runId: string, run: OpenCodeRun): void {
    try {
      this.saveRunHistory()
    } catch (err) {
      console.error('[opencode] Could not save completed task:', err)
    }
    this.onStream({ runId, type: 'done', run })
  }

  private async terminateProcessTree(proc: ChildProcess, timeoutMs: number): Promise<void> {
    if (!proc.pid) return
    if (process.platform === 'win32') {
      try {
        await execFileAsync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { timeout: timeoutMs })
      } catch (err) {
        const execErr = err as NodeJS.ErrnoException & { code?: number | string; stderr?: string; stdout?: string }
        const msg = `${execErr.message ?? ''} ${execErr.stderr ?? ''} ${execErr.stdout ?? ''}`.toLowerCase()
        const alreadyExited = String(execErr.code) === '128' || msg.includes('not found') || msg.includes('没有找到')
        if (!alreadyExited && proc.exitCode === null && proc.signalCode === null && !proc.kill('SIGKILL')) throw err
      }
      return
    }
    const signalGroup = (signal: NodeJS.Signals | 0) => {
      try {
        process.kill(-proc.pid!, signal)
        return true
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false
        throw err
      }
    }
    if (!signalGroup('SIGTERM')) return
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && signalGroup(0)) await delay(50)
    if (signalGroup('SIGKILL')) await delay(50)
  }

  cancelRun(runId: string, timeoutMs = 2500): boolean {
    const proc = this.activeProcs.get(runId)
    if (!proc) return false
    if (this.cancellingRuns.has(runId)) return true
    const termination = this.terminateProcessTree(proc, timeoutMs)
    this.cancellingRuns.set(runId, termination)
    void termination.catch((err) => console.error('[opencode] Could not stop process tree:', err))
    const run = this.runs.find((entry) => entry.id === runId)
    if (run) {
      run.activeStepText = translate(this.language, 'ocManager.stopping')
      this.onStream({ runId, type: 'update', run: { ...run } })
    }
    return true
  }

  async cancelAllRunsAndWait(timeoutMs = 3000): Promise<void> {
    const completing = [...this.activeRunCompletions.values()]
    for (const runId of this.activeProcs.keys()) this.cancelRun(runId, timeoutMs)
    await Promise.all(completing)
  }

  markSnapshotRolledBack(snapshotId: string): boolean {
    const cleanId = snapshotId.trim()
    if (!cleanId) return false
    const updatedRuns: OpenCodeRun[] = []
    for (const r of this.runs) {
      if (r.snapshotId === cleanId && !r.snapshotRolledBack) {
        r.snapshotRolledBack = true
        updatedRuns.push({
          ...r,
          steps: r.steps ? r.steps.map((s) => ({ ...s })) : [],
          fileChanges: r.fileChanges ? r.fileChanges.map((f) => ({ ...f })) : [],
          usage: r.usage ? { ...r.usage } : undefined
        })
      }
    }
    if (updatedRuns.length === 0) return false
    this.saveRunHistory()
    for (const r of updatedRuns) {
      this.onStream({ runId: r.id, type: 'update', run: r })
    }
    return true
  }

  async rebuildFromSource(sourcePath: string, scriptPath: string): Promise<OpenCodeStatus> {
    if (process.platform === 'win32') {
      throw new Error(tMain('err.oc.windowsRebuildUnsupported', undefined, this.language))
    }
    if (this.binaryOpRunning || this.activeProcs.size > 0 || this.hasActiveExecuteRun()) {
      throw new Error(translate(this.language, 'ocManager.binaryBusy'))
    }
    if (!fs.existsSync(sourcePath)) {
      throw new Error(tMain('err.oc.sourceDirectoryMissing', { path: sourcePath }, this.language))
    }
    if (!fs.existsSync(scriptPath)) {
      throw new Error(tMain('err.oc.buildScriptMissing', { path: scriptPath }, this.language))
    }
    this.binaryOpRunning = true
    const hadPrev = fs.existsSync(this.userBinPath)
    const prevBak = `${this.userBinPath}.prev`
    const stageBin = `${this.userBinPath}.staging.${process.pid}`
    fs.mkdirSync(path.dirname(this.userBinPath), { recursive: true })
    if (hadPrev) {
      fs.copyFileSync(this.userBinPath, prevBak)
    }
    try {
      await execFileAsync('bash', [scriptPath, sourcePath, stageBin], {
        env: buildAugmentedEnv(),
        timeout: 300_000
      })
      if (!fs.existsSync(stageBin)) {
        throw new Error(tMain('err.oc.buildOutputMissing', undefined, this.language))
      }
      fs.chmodSync(stageBin, 0o755)
      const { stdout } = await execFileAsync(stageBin, ['--version'], {
        env: buildAugmentedEnv(this.runtimeIsolatedEnv),
        timeout: 8000
      })
      if (!stdout.trim()) {
        throw new Error(tMain('err.oc.buildVerificationFailed', undefined, this.language))
      }
      fs.renameSync(stageBin, this.userBinPath)
      if (fs.existsSync(prevBak)) fs.rmSync(prevBak, { force: true })
      return await this.getStatus()
    } catch (err) {
      if (fs.existsSync(stageBin)) fs.rmSync(stageBin, { force: true })
      if (hadPrev && fs.existsSync(prevBak)) {
        fs.copyFileSync(prevBak, this.userBinPath)
        fs.rmSync(prevBak, { force: true })
      } else if (!hadPrev && fs.existsSync(this.userBinPath)) {
        fs.rmSync(this.userBinPath, { force: true })
      }
      throw err
    } finally {
      this.binaryOpRunning = false
    }
  }

  async checkLatestRelease(): Promise<{
    currentVersion: string | null
    latestVersion: string | null
    assetUrl: string | null
    hasUpdate: boolean
  }> {
    const status = await this.getStatus()
    const release = await fetchJson<{
      tag_name?: string
      assets?: { name: string; browser_download_url: string }[]
    }>('https://api.github.com/repos/anomalyco/opencode/releases/latest', this.language)

    const latestVersion = release.tag_name ?? null
    const asset = matchOpenCodeReleaseAsset(release.assets ?? [])
    const assetUrl = asset?.browser_download_url ?? null
    return {
      currentVersion: status.version,
      latestVersion,
      assetUrl,
      hasUpdate: Boolean(
        latestVersion &&
          assetUrl &&
          isAllowedEntryAssetUrl(assetUrl) &&
          isVersionNewer(latestVersion, status.version)
      )
    }
  }

  async installReleaseUpdate(assetUrl: string): Promise<OpenCodeStatus> {
    if (this.binaryOpRunning || this.activeProcs.size > 0 || this.hasActiveExecuteRun()) {
      throw new Error(translate(this.language, 'ocManager.binaryBusy'))
    }
    if (!isAllowedEntryAssetUrl(assetUrl)) {
      throw new Error(tMain('err.oc.releaseUrlDenied', undefined, this.language))
    }
    this.binaryOpRunning = true
    let tmpDir: string | undefined
    const stageBin = `${this.userBinPath}.staging.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-upd-'))
      const isZip = new URL(assetUrl).pathname.toLowerCase().endsWith('.zip')
      const archivePath = path.join(tmpDir, isZip ? 'pkg.zip' : 'pkg.tar.gz')
      await downloadFile(assetUrl, archivePath, this.language)
      const executable = path.join(tmpDir, OPENCODE_BIN_NAME)
      await extractReleaseExecutableToFile(archivePath, isZip, executable)
      if (process.platform !== 'win32') {
        fs.chmodSync(executable, 0o755)
      }
      const { stdout } = await execFileAsync(executable, ['--version'], {
        env: buildAugmentedEnv(this.runtimeIsolatedEnv),
        timeout: 8000
      })
      if (!stdout.trim()) throw new Error(tMain('err.oc.updateVersionCheckFailed', undefined, this.language))
      fs.mkdirSync(path.dirname(this.userBinPath), { recursive: true })
      fs.copyFileSync(executable, stageBin)
      if (process.platform !== 'win32') {
        fs.chmodSync(stageBin, 0o755)
      }
      renameReplacingFile(stageBin, this.userBinPath)
      return await this.getStatus()
    } finally {
      this.binaryOpRunning = false
      if (fs.existsSync(stageBin)) fs.rmSync(stageBin, { force: true })
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

const MAX_RELEASE_BYTES = 256 * 1024 * 1024
const MAX_RELEASE_EXEC_BYTES = 512 * 1024 * 1024

function findSingleReleaseExecutableEntry(entries: string[]): string {
  const executablePaths: string[] = []
  for (const entry of entries) {
    const clean = entry.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
    if (!clean && (entry === './' || entry === '.')) continue
    if (!/^[a-z0-9_.@+ /-]+$/i.test(clean) ||
      clean.split('/').some((segment) => !segment || segment === '..' || segment === '.')) {
      throw new Error('Invalid path in OpenCode release archive')
    }
    if (!entry.endsWith('/') && !entry.endsWith('\\') && path.posix.basename(clean).toLowerCase() === OPENCODE_BIN_NAME) {
      executablePaths.push(entry)
    }
  }
  if (executablePaths.length !== 1) throw new Error(`Expected a single ${OPENCODE_BIN_NAME} in the release archive`)
  return executablePaths[0]
}

async function streamCommandStdoutToFile(
  tool: string,
  args: string[],
  destPath: string,
  maxBytes: number,
  timeoutMs = 60_000
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(tool, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let settled = false
    let stderrText = ''
    let writtenBytes = 0
    const outStream = fs.createWriteStream(destPath)
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new Error(`Release archive extraction timed out (${tool})`))
    }, timeoutMs)

    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) {
        outStream.destroy()
        try {
          if (fs.existsSync(destPath)) fs.rmSync(destPath, { force: true })
        } catch {
          // ignore cleanup errors
        }
        reject(err)
      } else {
        resolve()
      }
    }

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrText.length < 4096) stderrText += chunk.toString('utf8')
    })

    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        writtenBytes += chunk.length
        if (writtenBytes > maxBytes) {
          child.kill('SIGKILL')
          next(new Error(`OpenCode release executable exceeds ${Math.round(maxBytes / (1024 * 1024))} MB`))
          return
        }
        next(null, chunk)
      }
    })

    const pipePromise = child.stdout
      ? pipeline(child.stdout, limiter, outStream)
      : Promise.reject(new Error(`No stdout from ${tool}`))

    child.once('error', (err) => finish(err))
    child.once('close', (code) => {
      void pipePromise.then(() => {
        if (code !== 0) {
          finish(new Error(`Failed to extract release archive (${tool} exited with ${code}): ${stderrText.trim()}`))
        } else if (writtenBytes === 0) {
          finish(new Error('OpenCode release executable is empty'))
        } else {
          finish()
        }
      }, (pipeErr) => finish(pipeErr instanceof Error ? pipeErr : new Error(String(pipeErr))))
    })
  })
}

async function extractWindowsZipWithPowerShell(archivePath: string, destPath: string): Promise<void> {
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:OPENCODE_ARCHIVE_PATH)',
    'try {',
    '  $names = @($zip.Entries | ForEach-Object { $_.FullName })',
    '  foreach ($n in $names) {',
    '    $clean = ($n -replace "\\\\", "/").TrimStart("./").TrimEnd("/")',
    '    if (-not $clean) { continue }',
    '    if ($clean -notmatch "^[A-Za-z0-9_.@+ /-]+$" -or ($clean.Split("/") | Where-Object { $_ -eq "" -or $_ -eq "." -or $_ -eq ".." }).Count -gt 0) {',
    '      throw "Invalid path in OpenCode release archive"',
    '    }',
    '  }',
    '  $matches = @($zip.Entries | Where-Object { -not $_.FullName.EndsWith("/") -and -not $_.FullName.EndsWith("\\") -and ([System.IO.Path]::GetFileName(($_.FullName -replace "\\\\", "/")).ToLowerInvariant() -eq $env:OPENCODE_BIN_NAME.ToLowerInvariant()) })',
    '  if ($matches.Count -ne 1) { throw "Expected a single executable in the release archive" }',
    '  $entry = $matches[0]',
    '  $maxBytes = [int64]$env:OPENCODE_MAX_EXEC_BYTES',
    '  if ($entry.Length -le 0) { throw "OpenCode release executable is empty" }',
    '  if ($entry.Length -gt $maxBytes) { throw "OpenCode release executable exceeds size limit" }',
    '  $inStream = $entry.Open()',
    '  $outStream = [System.IO.File]::Create($env:OPENCODE_DEST_PATH)',
    '  try {',
    '    $buf = New-Object byte[] 1048576',
    '    [int64]$total = 0',
    '    while (($read = $inStream.Read($buf, 0, $buf.Length)) -gt 0) {',
    '      $total += $read',
    '      if ($total -gt $maxBytes) { throw "OpenCode release executable exceeds size limit" }',
    '      $outStream.Write($buf, 0, $read)',
    '    }',
    '    if ($total -le 0) { throw "OpenCode release executable is empty" }',
    '  } finally {',
    '    $outStream.Dispose()',
    '    $inStream.Dispose()',
    '  }',
    '} finally {',
    '  $zip.Dispose()',
    '}'
  ].join('\n')

  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    env: {
      ...process.env,
      OPENCODE_ARCHIVE_PATH: archivePath,
      OPENCODE_DEST_PATH: destPath,
      OPENCODE_BIN_NAME: OPENCODE_BIN_NAME,
      OPENCODE_MAX_EXEC_BYTES: String(MAX_RELEASE_EXEC_BYTES)
    },
    timeout: 60_000
  })
}

async function extractReleaseExecutableToFile(archivePath: string, isZip: boolean, destPath: string): Promise<void> {
  const unzip = isZip && process.platform !== 'win32'
  const systemWinTar = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : null
  const tool = unzip ? 'unzip' : (systemWinTar && fs.existsSync(systemWinTar) ? systemWinTar : 'tar')
  const listArgs = unzip ? ['-Z1', archivePath] : [isZip ? '-tf' : '-tzf', archivePath]

  try {
    const { stdout } = await execFileAsync(tool, listArgs, { timeout: 30_000 })
    const paths = stdout.split(/\r?\n/).filter(Boolean)
    const member = findSingleReleaseExecutableEntry(paths)
    const extractArgs = unzip ? ['-p', archivePath, member] : [isZip ? '-xOf' : '-xOzf', archivePath, '--', member]
    await streamCommandStdoutToFile(tool, extractArgs, destPath, MAX_RELEASE_EXEC_BYTES, 60_000)
  } catch (err) {
    if (isZip && process.platform === 'win32') {
      await extractWindowsZipWithPowerShell(archivePath, destPath)
      return
    }
    throw err
  }
}

async function probeRemoteModels(
  baseURL: string,
  apiKey: string,
  apiStyle: OpenCodeApiStyle,
  language: AppLanguage
): Promise<{
  status: OpenCodeModelDetectResult['probeStatus']
  message: string
  models: { id: string; name?: string }[]
}> {
  const cleanBase = baseURL.replace(/\/+$/, '')
  const useGoogleNative = apiStyle === 'google' && !cleanBase.includes('/openai')
  const useAnthropic = apiStyle === 'anthropic' && !cleanBase.includes('/openai')

  const buildRequest = (base: string): { url: string; headers: Record<string, string> } => {
    if (useGoogleNative) {
      return {
        url: `${base}/models`,
        headers: {
          Accept: 'application/json',
          ...(apiKey ? { 'x-goog-api-key': apiKey } : {})
        }
      }
    }
    if (useAnthropic) {
      return {
        url: `${base}/models`,
        headers: {
          Accept: 'application/json',
          'anthropic-version': '2023-06-01',
          ...(apiKey ? { 'x-api-key': apiKey } : {})
        }
      }
    }
    return {
      url: `${base}/models`,
      headers: {
        Accept: 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      }
    }
  }

  try {
    let reqInfo = buildRequest(cleanBase)
    let res = await requestJsonWithStatus(reqInfo.url, reqInfo.headers, language, 10_000)

    // Fallback to /v1/models when user enters a bare host for OpenAI/Anthropic-compatible relays
    if (res.statusCode === 404 && !useGoogleNative && !/\/v\d+(\/|$)/i.test(cleanBase)) {
      reqInfo = buildRequest(`${cleanBase}/v1`)
      res = await requestJsonWithStatus(reqInfo.url, reqInfo.headers, language, 10_000)
    }

    // Fallback to ?key= query param for Google-compatible servers/proxies that do not read x-goog-api-key
    if (useGoogleNative && apiKey && (res.statusCode === 401 || res.statusCode === 403)) {
      res = await requestJsonWithStatus(
        `${cleanBase}/models?key=${encodeURIComponent(apiKey)}`,
        { Accept: 'application/json' },
        language,
        10_000
      )
    }

    if (res.statusCode === 401 || res.statusCode === 403) {
      const errMsg = extractRemoteErrorMessage(res.json, res.rawText)
      return {
        status: 'auth_failed',
        message: `鉴权失败 (HTTP ${res.statusCode})${errMsg ? `：${errMsg}` : '，请检查 API Key 是否有效'}`,
        models: []
      }
    }

    if (res.statusCode === 404 || res.statusCode === 405 || res.statusCode === 501) {
      return {
        status: 'catalog_only',
        message: `该服务端未提供标准 /models 接口 (HTTP ${res.statusCode})，已回退至内置模型列表`,
        models: []
      }
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      const errMsg = extractRemoteErrorMessage(res.json, res.rawText)
      return {
        status: 'network_error',
        message: `服务端返回异常 (HTTP ${res.statusCode})${errMsg ? `：${errMsg}` : ''}`,
        models: []
      }
    }

    if (res.json === null) {
      return { status: 'network_error', message: 'The models endpoint did not return JSON.', models: [] }
    }
    const parsedModels = parseRemoteModelsPayload(res.json, useGoogleNative)
    return {
      status: 'verified',
      message: `在线校验通过 (${parsedModels.length} 个模型)`,
      models: parsedModels
    }
  } catch (err) {
    return {
      status: 'network_error',
      message: `连接失败：${err instanceof Error ? err.message : String(err)}`,
      models: []
    }
  }
}

function extractRemoteErrorMessage(json: unknown, rawText: string): string {
  if (json && typeof json === 'object') {
    const obj = json as Record<string, unknown>
    if (typeof obj.message === 'string') return obj.message.slice(0, 140)
    if (obj.error && typeof obj.error === 'object') {
      const errObj = obj.error as Record<string, unknown>
      if (typeof errObj.message === 'string') return errObj.message.slice(0, 140)
    }
    if (typeof obj.error === 'string') return obj.error.slice(0, 140)
  }
  return rawText.trim().slice(0, 100)
}

function parseRemoteModelsPayload(
  payload: unknown,
  isGoogleNative: boolean
): { id: string; name?: string }[] {
  const out: { id: string; name?: string }[] = []
  const seen = new Set<string>()
  const add = (id: string, name?: string) => {
    const clean = id.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    out.push({ id: clean, name: name && name !== clean ? name : undefined })
  }

  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (typeof item === 'string') add(item)
      else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        if (typeof rec.id === 'string') add(rec.id, typeof rec.display_name === 'string' ? rec.display_name : undefined)
      }
    }
    return out
  }

  if (!payload || typeof payload !== 'object') return out
  const obj = payload as Record<string, unknown>

  if (isGoogleNative && Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const methods = Array.isArray(rec.supportedGenerationMethods)
        ? (rec.supportedGenerationMethods as string[])
        : null
      if (methods && methods.length > 0 && !methods.includes('generateContent')) {
        continue
      }
      const rawName = typeof rec.name === 'string' ? rec.name : ''
      const cleanId = rawName.replace(/^models\//, '')
      const displayName = typeof rec.displayName === 'string' ? rec.displayName : undefined
      if (cleanId) add(cleanId, displayName)
    }
    return out
  }

  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : []

  for (const item of list) {
    if (typeof item === 'string') {
      add(item)
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      const id =
        typeof rec.id === 'string'
          ? rec.id
          : typeof rec.name === 'string'
            ? rec.name.replace(/^models\//, '')
            : ''
      const name =
        typeof rec.display_name === 'string'
          ? rec.display_name
          : typeof rec.name === 'string' && rec.name !== id
            ? rec.name
            : undefined
      if (id) add(id, name)
    }
  }
  return out
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function sanitizeUrlForError(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    u.search = ''
    return u.toString()
  } catch {
    return rawUrl.split('?')[0]
  }
}

function isAllowedEntryAssetUrl(assetUrl: string): boolean {
  try {
    const url = new URL(assetUrl)
    return url.origin === 'https://github.com' && !url.username && !url.password &&
      /^\/anomalyco\/opencode\/releases\/download\/[^/]+\/[^/]+\.(?:zip|tar\.gz)$/i.test(url.pathname)
  } catch {
    return false
  }
}

function isAllowedRedirectAssetUrl(url: URL): boolean {
  return isAllowedEntryAssetUrl(url.href) || (!url.username && !url.password &&
    (url.origin === 'https://objects.githubusercontent.com' ||
      url.origin === 'https://release-assets.githubusercontent.com'))
}

function parseSemverTuple(raw: string | null): [number, number, number] | null {
  if (!raw) return null
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(raw)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function isVersionNewer(latest: string, current: string | null): boolean {
  const a = parseSemverTuple(latest)
  const b = parseSemverTuple(current)
  if (!a) return false
  if (!b) return true
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return false
}

function stripAuthHeadersForCrossOrigin(
  headers: Record<string, string>,
  fromOrigin: string,
  toOrigin: string
): Record<string, string> {
  if (fromOrigin === toOrigin) return headers
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    const kl = k.toLowerCase()
    if (kl === 'authorization' || kl === 'x-api-key' || kl === 'x-goog-api-key') continue
    next[k] = v
  }
  return next
}

const MAX_JSON_RESPONSE_BYTES = 10 * 1024 * 1024

function requestJsonWithStatus(
  urlStr: string,
  headers: Record<string, string>,
  language: AppLanguage,
  timeoutMs = 10_000,
  redirectsLeft = 5
): Promise<{ statusCode: number; json: unknown; rawText: string }> {
  return new Promise((resolve, reject) => {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(urlStr)
    } catch {
      reject(new Error(tMain('err.oc.invalidUrl', { url: sanitizeUrlForError(urlStr) }, language)))
      return
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      reject(new Error(tMain('err.oc.unsupportedProtocol', { protocol: parsedUrl.protocol }, language)))
      return
    }
    const client = parsedUrl.protocol === 'http:' ? http : https
    const req = client.get(
      parsedUrl,
      {
        headers: {
          'User-Agent': 'LLM-Wiki-Platform/1.0',
          ...headers
        }
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
          res.resume()
          if (redirectsLeft <= 0) {
            reject(new Error(tMain('err.oc.tooManyRedirects', undefined, language)))
            return
          }
          let nextParsed: URL
          try {
            nextParsed = new URL(res.headers.location, parsedUrl)
          } catch {
            reject(new Error(tMain('err.oc.invalidRedirect', undefined, language)))
            return
          }
          const nextHeaders = stripAuthHeadersForCrossOrigin(headers, parsedUrl.origin, nextParsed.origin)
          if (parsedUrl.origin !== nextParsed.origin && nextParsed.searchParams.has('key')) {
            nextParsed.searchParams.delete('key')
          }
          requestJsonWithStatus(nextParsed.toString(), nextHeaders, language, timeoutMs, redirectsLeft - 1).then(
            resolve,
            reject
          )
          return
        }
        const chunks: Buffer[] = []
        let totalBytes = 0
        res.on('error', reject)
        res.on('data', (c: Buffer) => {
          totalBytes += c.length
          if (totalBytes > MAX_JSON_RESPONSE_BYTES) {
            res.destroy(new Error(tMain('err.oc.responseTooLarge', undefined, language)))
            return
          }
          chunks.push(c)
        })
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf-8')
          let json: unknown = null
          try {
            json = rawText ? JSON.parse(rawText) : null
          } catch {
            json = null
          }
          resolve({ statusCode, json, rawText })
        })
      }
    )
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(tMain('err.oc.requestTimeout', { seconds: Math.round(timeoutMs / 1000) }, language)))
    })
    req.on('error', reject)
  })
}

async function fetchJson<T>(url: string, language: AppLanguage): Promise<T> {
  const res = await requestJsonWithStatus(
    url,
    { Accept: 'application/vnd.github+json' },
    language,
    15_000,
    5
  )
  if (res.statusCode !== 200) {
    throw new Error(tMain('err.oc.requestFailed', { status: res.statusCode }, language))
  }
  if (res.json === null) {
    throw new Error(tMain('err.oc.responseJsonInvalid', undefined, language))
  }
  return res.json as T
}

function downloadFile(
  urlStr: string,
  dest: string,
  language: AppLanguage,
  timeoutMs = 60_000,
  redirectsLeft = 5
): Promise<void> {
  return new Promise((resolve, reject) => {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(urlStr)
    } catch {
      reject(new Error(tMain('err.oc.invalidDownloadUrl', { url: sanitizeUrlForError(urlStr) }, language)))
      return
    }
    if (parsedUrl.protocol !== 'https:') {
      reject(new Error(tMain('err.oc.downloadRequiresHttps', { protocol: parsedUrl.protocol }, language)))
      return
    }
    if (!isAllowedRedirectAssetUrl(parsedUrl)) {
      reject(new Error(tMain('err.oc.downloadUrlDenied', { url: sanitizeUrlForError(urlStr) }, language)))
      return
    }
    const req = https.get(parsedUrl, { headers: { 'User-Agent': 'LLM-Wiki-Platform/1.0' } }, (res) => {
      const code = res.statusCode ?? 0
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume()
        if (redirectsLeft <= 0) {
          reject(new Error(tMain('err.oc.tooManyDownloadRedirects', undefined, language)))
          return
        }
        let nextUrl: string
        try {
          nextUrl = new URL(res.headers.location, parsedUrl).toString()
        } catch {
          reject(new Error(tMain('err.oc.invalidDownloadRedirect', undefined, language)))
          return
        }
        downloadFile(nextUrl, dest, language, timeoutMs, redirectsLeft - 1).then(resolve, reject)
        return
      }
      if (code !== 200) {
        res.resume()
        reject(new Error(tMain('err.oc.downloadFailed', { status: code }, language)))
        return
      }
      if (Number(res.headers['content-length']) > MAX_RELEASE_BYTES) {
        res.destroy()
        reject(new Error('OpenCode release download exceeds 256 MB'))
        return
      }
      let received = 0
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, next) {
          received += chunk.length
          if (received > MAX_RELEASE_BYTES) next(new Error('OpenCode release download exceeds 256 MB'))
          else next(null, chunk)
        }
      })
      void pipeline(res, limit, fs.createWriteStream(dest)).then(resolve, reject)

    })
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(tMain('err.oc.downloadTimeout', { seconds: Math.round(timeoutMs / 1000) }, language)))
    })
    req.on('error', reject)
  })
}
