import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OpenCodeManager } from '../src/main/services/opencode-manager'
import { buildAugmentedEnv, matchOpenCodeReleaseAsset } from '../src/main/services/runtime-env'
import { RawWatcherManager } from '../src/main/services/raw-sync'
import {
  commitSnapshot,
  createSnapshot,
  createSnapshotFromBuffers,
  emptyTrash,
  listSnapshots,
  listTrash,
  pruneSnapshots,
  restoreSnapshot,
  softDeleteRawFile
} from '../src/main/services/safety'
import {
  createWorkspaceScaffold,
  loadSettings,
  removeWorkspace,
  renameWorkspace,
  resetAppPreferences
} from '../src/main/services/workspace'

const tempDirs: string[] = []
const servers: http.Server[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-oc-set-'))
  tempDirs.push(dir)
  return dir
}

async function startMockServer(
  handler: http.RequestListener
): Promise<{ baseURL: string; server: http.Server }> {
  const server = http.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock HTTP server')
  }
  return { baseURL: `http://127.0.0.1:${addr.port}`, server }
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('OpenCode multi-provider manager & model detection', () => {
  it('exposes 300+ built-in OpenCode providers with accurate endpoints and popular ranking', () => {
    const stateDir = makeTempDir()
    const mgr = new OpenCodeManager(stateDir, '', () => {})
    const providers = mgr.listProviders()

    expect(providers.length).toBeGreaterThanOrEqual(300)
    for (const id of [
      'opencode',
      'openai',
      'anthropic',
      'google',
      'deepseek',
      'openrouter',
      'alibaba-cn',
      'volcengine',
      'moonshotai-cn',
      'zhipuai',
      'siliconflow'
    ]) {
      const hit = providers.find((p) => p.id === id)
      expect(hit, `missing built-in provider ${id}`).toBeDefined()
      expect(hit!.defaultBaseURL).toMatch(/^https?:\/\//)
    }

    expect(providers.find((p) => p.id === 'alibaba-cn')?.defaultBaseURL).toBe(
      'https://dashscope.aliyuncs.com/compatible-mode/v1'
    )
    expect(providers.find((p) => p.id === 'anthropic')?.apiStyle).toBe('anthropic')
    expect(providers.find((p) => p.id === 'google')?.apiStyle).toBe('google')
  })

  it('saves, isolates, removes multiple providers and registers custom default models', () => {
    const stateDir = makeTempDir()
    const mgr = new OpenCodeManager(stateDir, '', () => {})

    mgr.saveProviderConfig({ id: 'openai', apiKey: 'sk-openai-1', baseURL: '' })
    mgr.saveProviderConfig({
      id: 'deepseek',
      apiKey: 'sk-ds-2',
      baseURL: 'https://api.deepseek.com'
    })
    mgr.saveProviderConfig({
      id: 'my-relay',
      name: '我的中转站',
      apiStyle: 'openai',
      baseURL: 'https://relay.example.com/v1',
      apiKey: 'sk-relay-3',
      isCustom: true
    })

    const cfg = mgr.readConfig()
    expect(Object.keys(cfg.providers)).toEqual(['openai', 'deepseek', 'my-relay'])
    expect(cfg.providers.openai.apiKey).toBe('sk-openai-1')
    expect(cfg.providers.openai.baseURL).toBe('')
    expect(cfg.providers.deepseek.baseURL).toBe('')
    expect(cfg.providers['my-relay'].npm).toBe('@ai-sdk/openai-compatible')

    const updated = mgr.setDefaultModel({
      fullModelId: 'my-relay/claude-sonnet-4-5',
      registerCustom: true,
      modelName: 'Claude Sonnet 4.5'
    })
    expect(updated.model).toBe('my-relay/claude-sonnet-4-5')
    expect(updated.providers['my-relay'].models).toContain('claude-sonnet-4-5')

    const afterRemove = mgr.removeProviderConfig('openai')
    expect(afterRemove.config.providers.openai).toBeUndefined()
    expect(afterRemove.config.providers.deepseek.apiKey).toBe('sk-ds-2')
  })

  it('probes OpenAI, Anthropic, Google /models endpoints and handles 401/404 gracefully', async () => {
    const stateDir = makeTempDir()
    const mgr = new OpenCodeManager(stateDir, '', () => {})

    const mock = await startMockServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/openai/v1/models') {
        if (req.headers.authorization !== 'Bearer valid-oa') {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Invalid API key' } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'gpt-4.1' }, { id: 'o4-mini' }] }))
        return
      }
      if (url.pathname === '/anthropic/v1/models') {
        if (req.headers['x-api-key'] !== 'valid-ant' || !req.headers['anthropic-version']) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Forbidden' } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'claude-3-7-sonnet', display_name: 'Claude 3.7 Sonnet' }] }))
        return
      }
      if (url.pathname === '/google/v1beta/models') {
        if (url.searchParams.get('key') !== 'valid-gem') {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Bad Gemini key' } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/text-embedding-004',
                supportedGenerationMethods: ['embedContent']
              }
            ]
          })
        )
        return
      }
      res.writeHead(404)
      res.end('Not Found')
    })

    const oaOk = await mgr.detectProviderModels({
      providerId: 'openai',
      apiKey: 'valid-oa',
      baseURL: `${mock.baseURL}/openai/v1`,
      apiStyle: 'openai'
    })
    expect(oaOk.ok).toBe(true)
    expect(oaOk.probeStatus).toBe('verified')
    expect(oaOk.models.map((m) => m.id)).toContain('gpt-4.1')

    const oaBad = await mgr.detectProviderModels({
      providerId: 'openai',
      apiKey: 'wrong-key',
      baseURL: `${mock.baseURL}/openai/v1`,
      apiStyle: 'openai'
    })
    expect(oaBad.ok).toBe(false)
    expect(oaBad.probeStatus).toBe('auth_failed')

    const antOk = await mgr.detectProviderModels({
      providerId: 'anthropic',
      apiKey: 'valid-ant',
      baseURL: `${mock.baseURL}/anthropic/v1`,
      apiStyle: 'anthropic'
    })
    expect(antOk.ok).toBe(true)
    expect(antOk.probeStatus).toBe('verified')
    expect(antOk.models.some((m) => m.id === 'claude-3-7-sonnet')).toBe(true)

    const gemOk = await mgr.detectProviderModels({
      providerId: 'google',
      apiKey: 'valid-gem',
      baseURL: `${mock.baseURL}/google/v1beta`,
      apiStyle: 'google'
    })
    expect(gemOk.ok).toBe(true)
    expect(gemOk.models.some((m) => m.id === 'gemini-2.5-pro')).toBe(true)
    expect(gemOk.models.some((m) => m.id === 'text-embedding-004')).toBe(false)

    const notSupported = await mgr.detectProviderModels({
      providerId: 'deepseek',
      apiKey: 'any',
      baseURL: `${mock.baseURL}/no-models-endpoint`,
      apiStyle: 'openai'
    })
    expect(notSupported.probeStatus).toBe('catalog_only')
    expect(notSupported.models.length).toBeGreaterThan(0)
  })

  it('locks 4 built-in tasks, migrates legacy templates without losing custom tasks, and blocks built-in edits', () => {
    const stateDir = makeTempDir()
    const legacyFile = path.join(stateDir, 'opencode', 'templates.json')
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true })
    fs.writeFileSync(
      legacyFile,
      JSON.stringify([
        { id: 'semantic-lint', name: '旧模板', badge: '旧', description: 'd', prompt: 'p', builtin: true },
        { id: 'fix-health', name: '旧修复', badge: '旧', description: 'd', prompt: 'p', builtin: true },
        { id: 'my-existing', name: '我的旧自定义', badge: '自定义', description: '保留我', prompt: '检查格式' }
      ]),
      'utf-8'
    )

    const mgr = new OpenCodeManager(stateDir, '', () => {})
    const listed = mgr.listTemplates()
    expect(listed.filter((t) => t.builtin)).toHaveLength(4)
    expect(listed.map((t) => t.id)).toEqual([
      'semantic-audit',
      'structure-cleanup',
      'source-fusion',
      'gap-synthesis',
      'my-existing'
    ])
    expect(listed.some((t) => t.id === 'semantic-lint')).toBe(false)

    // Built-in tasks cannot be modified or deleted
    expect(() =>
      mgr.saveCustomTask({ id: 'semantic-audit', name: '篡改', description: '', prompt: 'hack' })
    ).toThrow(/不可修改/)
    expect(() => mgr.deleteCustomTask('structure-cleanup')).toThrow(/不可删除/)

    // Add, edit, and delete custom task
    const afterAdd = mgr.saveCustomTask({ name: '术语统一', description: '统一缩写', prompt: '检查缩写' })
    const added = afterAdd.find((t) => t.name === '术语统一')
    expect(added).toBeDefined()
    expect(added!.builtin).toBe(false)

    const afterEdit = mgr.saveCustomTask({
      id: added!.id,
      name: '术语统一 v2',
      description: '更新说明',
      prompt: '检查中英文缩写'
    })
    expect(afterEdit.find((t) => t.id === added!.id)?.name).toBe('术语统一 v2')

    const afterDelete = mgr.deleteCustomTask(added!.id)
    expect(afterDelete.some((t) => t.id === added!.id)).toBe(false)
    expect(mgr.clearRuns()).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'creates targeted maintenance snapshot on execute phase, rolls back without touching unrelated files, and skips empty snapshot',
    async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const vaultRoot = path.join(root, 'vault')
    const binPath = path.join(root, 'mock-opencode.sh')
    fs.mkdirSync(path.join(vaultRoot, 'wiki/concepts'), { recursive: true })
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Target.md'), '# Original Target', 'utf-8')
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Untouched.md'), '# Original Untouched', 'utf-8')

    // Mock opencode CLI: modifies Target.md and creates NewPage.md when arg contains "do-change"
    fs.writeFileSync(
      binPath,
      [
        '#!/usr/bin/env bash',
        'if [[ "$*" == *"do-change"* ]]; then',
        '  echo "# Updated Target" > wiki/concepts/Target.md',
        '  echo "# Created Page" > wiki/concepts/NewPage.md',
        'fi',
        'echo \'{"type":"text","part":{"id":"t1","text":"执行完成"}}\'',
        'exit 0'
      ].join('\n'),
      { mode: 0o755 }
    )

    const streamUpdates: string[] = []
    const mgr = new OpenCodeManager(stateDir, binPath, (ev) => {
      if (ev.type === 'update' && ev.run?.snapshotRolledBack) {
        streamUpdates.push(ev.runId)
      }
    })

    const waitDone = (runId: string) =>
      new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const hit = mgr.listRuns().find((r) => r.id === runId)
          if (hit && hit.status !== 'running') {
            clearInterval(timer)
            resolve()
          }
        }, 30)
      })

    // 1. Execute with changes -> snapshot created
    const run1 = await mgr.runTask(
      vaultRoot,
      {
        templateId: 'semantic-audit:execute',
        title: '执行方案',
        prompt: 'do-change',
        phase: 'execute',
        sourceRunId: 'report-1',
        createBackupSnapshot: true
      },
      'ws-1'
    )
    await waitDone(run1.id)

    const done1 = mgr.listRuns().find((r) => r.id === run1.id)!
    expect(done1.status).toBe('success')
    expect(done1.phase).toBe('execute')
    expect(done1.sourceRunId).toBe('report-1')
    expect(done1.snapshotId).toBeTruthy()
    expect(done1.snapshotRolledBack).toBe(false)

    // User edits unrelated file AFTER AI execution
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Untouched.md'), '# User Manual Edit', 'utf-8')

    // Rollback snapshot -> Target.md restored, NewPage.md removed, Untouched.md preserved
    const restored = restoreSnapshot(stateDir, 'ws-1', vaultRoot, done1.snapshotId!)
    expect(restored.restored).toEqual(['wiki/concepts/Target.md'])
    expect(restored.removed).toEqual(['wiki/concepts/NewPage.md'])
    expect(fs.readFileSync(path.join(vaultRoot, 'wiki/concepts/Target.md'), 'utf-8')).toBe('# Original Target')
    expect(fs.existsSync(path.join(vaultRoot, 'wiki/concepts/NewPage.md'))).toBe(false)
    expect(fs.readFileSync(path.join(vaultRoot, 'wiki/concepts/Untouched.md'), 'utf-8')).toBe('# User Manual Edit')

    expect(mgr.markSnapshotRolledBack(done1.snapshotId!)).toBe(true)
    expect(mgr.listRuns().find((r) => r.id === run1.id)?.snapshotRolledBack).toBe(true)
    expect(streamUpdates).toContain(run1.id)

    // 2. Execute with 0 file changes -> no empty snapshot
    const run2 = await mgr.runTask(
      vaultRoot,
      {
        templateId: 'semantic-audit:execute',
        title: '空改动执行',
        prompt: 'no-op',
        phase: 'execute',
        createBackupSnapshot: true
      },
      'ws-1'
    )
    await waitDone(run2.id)
    const done2 = mgr.listRuns().find((r) => r.id === run2.id)!
    expect(done2.snapshotId).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'enforces read-only isolated config in report phase, handles uppercase CLAUDE.md snapshot, and cleans failed snapshot dirs',
    async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const vaultRoot = path.join(root, 'vault')
    const binPath = path.join(root, 'mock-opencode.sh')
    const argsLog = path.join(root, 'args.txt')
    const cfgCopyLog = path.join(root, 'ro-cfg.json')
    const cfgDirLog = path.join(root, 'ro-dir.txt')

    fs.mkdirSync(path.join(vaultRoot, 'wiki/concepts'), { recursive: true })
    fs.writeFileSync(path.join(vaultRoot, 'CLAUDE.md'), '# Original Claude', 'utf-8')

    fs.writeFileSync(
      binPath,
      [
        '#!/usr/bin/env bash',
        `printf "%s\\n" "$*" > "${argsLog}"`,
        `cp "$OPENCODE_CONFIG" "${cfgCopyLog}"`,
        `printf "%s" "$OPENCODE_CONFIG_DIR" > "${cfgDirLog}"`,
        'if [[ "$*" == *"mutate-claude"* ]]; then',
        '  echo "# Updated Claude" > CLAUDE.md',
        'fi',
        'echo \'{"type":"text","part":{"id":"t1","text":"完成"}}\'',
        'exit 0'
      ].join('\n'),
      { mode: 0o755 }
    )

    const execStates: boolean[] = []
    const mgr = new OpenCodeManager(stateDir, binPath, () => {}, (running) => execStates.push(running))
    mgr.saveConfig({ autoApprove: true })

    const waitDone = (runId: string) =>
      new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const hit = mgr.listRuns().find((r) => r.id === runId)
          if (hit && hit.status !== 'running') {
            clearInterval(timer)
            resolve()
          }
        }, 30)
      })

    // Report phase: must NOT pass --auto, must use temp RO config with edit/bash denied, and clean up temp dir
    const reportRun = await mgr.runTask(
      vaultRoot,
      { templateId: 'semantic-audit', title: '只读排查', prompt: 'inspect', phase: 'report' },
      'ws-ro'
    )
    await waitDone(reportRun.id)
    expect(fs.readFileSync(argsLog, 'utf-8')).not.toContain('--auto')
    const roCfg = JSON.parse(fs.readFileSync(cfgCopyLog, 'utf-8')) as {
      permission: Record<string, string>
    }
    expect(roCfg.permission).toEqual({ '*': 'allow', edit: 'deny', bash: 'deny' })
    const usedTempDir = fs.readFileSync(cfgDirLog, 'utf-8').trim()
    expect(fs.existsSync(usedTempDir)).toBe(false)
    expect(execStates).toEqual([])

    // Execute phase: modifying CLAUDE.md creates valid snapshot and toggles execute state
    const execRun = await mgr.runTask(
      vaultRoot,
      {
        templateId: 'semantic-audit:execute',
        title: '修改规范',
        prompt: 'mutate-claude',
        phase: 'execute',
        createBackupSnapshot: true
      },
      'ws-ro'
    )
    await waitDone(execRun.id)
    expect(execStates).toEqual([true, false])
    expect(mgr.hasActiveExecuteRun()).toBe(false)
    const doneExec = mgr.listRuns().find((r) => r.id === execRun.id)!
    expect(doneExec.snapshotId).toBeTruthy()
    restoreSnapshot(stateDir, 'ws-ro', vaultRoot, doneExec.snapshotId!)
    expect(fs.readFileSync(path.join(vaultRoot, 'CLAUDE.md'), 'utf-8')).toBe('# Original Claude')

    // Failed createSnapshotFromBuffers must not leave empty snapshot directory
    const beforeCount = listSnapshots(stateDir, 'ws-ro').length
    expect(() =>
      createSnapshotFromBuffers(
        stateDir,
        'ws-ro',
        vaultRoot,
        [{ relPath: 'raw/forbidden.md', content: 'bad' }],
        [],
        'invalid'
      )
    ).toThrow(/raw\//)
    expect(listSnapshots(stateDir, 'ws-ro')).toHaveLength(beforeCount)
    const backupDirs = fs.readdirSync(path.join(stateDir, 'backups', 'ws-ro'))
    expect(backupDirs).toHaveLength(beforeCount)

    // RawWatcherManager pauseAutoFlush / resumeAutoFlush holds auto-flush until resumed
    let flushTriggerCount = 0
    const watcher = new RawWatcherManager(
      stateDir,
      () => 50,
      () => 'auto',
      () => {},
      () => {
        flushTriggerCount++
      },
      () => {},
      () => {}
    )
    fs.mkdirSync(path.join(vaultRoot, 'raw'), { recursive: true })
    fs.writeFileSync(path.join(vaultRoot, 'raw', 'a.md'), '# A\n', 'utf-8')
    await watcher.start('ws-ro', vaultRoot, [])
    watcher.pauseAutoFlush()
    watcher.enqueue('raw/a.md', 'added')
    await new Promise((r) => setTimeout(r, 120))
    expect(flushTriggerCount).toBe(0)
    expect(watcher.getQueue()).toHaveLength(1)
    watcher.resumeAutoFlush()
    await new Promise((r) => setTimeout(r, 150))
    expect(flushTriggerCount).toBe(1)
    await watcher.stop()
  })
})

describe('App settings, workspace management, snapshot pruning & trash emptying', () => {
  it('manages workspace rename/remove, resets preferences safely, prunes snapshots & empties trash', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })

    let settings = loadSettings(stateDir, '/tmp/opencode-dev')
    const initialCount = settings.workspaces.length
    const ws1 = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'VaultOne',
      initGit: false
    })
    const ws2 = await createWorkspaceScaffold(stateDir, ws1.settings, {
      parentDir,
      name: 'VaultTwo',
      initGit: false
    })
    settings = ws2.settings

    settings = renameWorkspace(stateDir, settings, ws1.workspace.id, 'VaultOne-Renamed')
    expect(settings.workspaces.find((w) => w.id === ws1.workspace.id)?.name).toBe('VaultOne-Renamed')

    settings = removeWorkspace(stateDir, settings, ws2.workspace.id)
    expect(settings.workspaces).toHaveLength(initialCount + 1)
    expect(settings.workspaces.some((w) => w.id === ws2.workspace.id)).toBe(false)
    expect(settings.activeWorkspaceId).toBe(settings.workspaces[0].id)
    // Removing from list must NOT delete files on disk
    expect(fs.existsSync(ws2.workspace.path)).toBe(true)

    settings = resetAppPreferences(
      stateDir,
      {
        ...settings,
        theme: 'dark',
        enableNotifications: false,
        defaultEditorMode: 'source',
        maxSnapshots: 20
      },
      '/tmp/opencode-dev'
    )
    expect(settings.theme).toBe('system')
    expect(settings.enableNotifications).toBe(true)
    expect(settings.defaultEditorMode).toBe('crepe')
    expect(settings.maxSnapshots).toBe(50)
    expect(settings.workspaces).toHaveLength(initialCount + 1)

    // Snapshot pruning: keep pending + newest N committed
    const s1 = createSnapshot(stateDir, ws1.workspace.id, ws1.workspace.path, ['index.md'], 'snap-1')
    await new Promise((r) => setTimeout(r, 15))
    const s2 = createSnapshot(stateDir, ws1.workspace.id, ws1.workspace.path, ['index.md'], 'snap-2')
    await new Promise((r) => setTimeout(r, 15))
    const s3 = createSnapshot(stateDir, ws1.workspace.id, ws1.workspace.path, ['index.md'], 'snap-3')
    await new Promise((r) => setTimeout(r, 15))
    const pendingSnap = createSnapshot(
      stateDir,
      ws1.workspace.id,
      ws1.workspace.path,
      ['index.md'],
      'snap-pending'
    )

    commitSnapshot(stateDir, ws1.workspace.id, s1.id, 0)
    commitSnapshot(stateDir, ws1.workspace.id, s2.id, 0)
    commitSnapshot(stateDir, ws1.workspace.id, s3.id, 0)
    const pruned = pruneSnapshots(stateDir, ws1.workspace.id, 2)
    expect(pruned).toBe(1)

    const remainingIds = listSnapshots(stateDir, ws1.workspace.id).map((s) => s.id)
    expect(remainingIds).toContain(pendingSnap.id)
    expect(remainingIds).toContain(s3.id)
    expect(remainingIds).toContain(s2.id)
    expect(remainingIds).not.toContain(s1.id)

    // Empty trash
    const rawAbs = path.join(ws1.workspace.path, 'raw', 'temp.md')
    fs.writeFileSync(rawAbs, '# Temp\nhello world\n', 'utf-8')
    softDeleteRawFile(stateDir, ws1.workspace.id, ws1.workspace.path, 'raw/temp.md')
    expect(listTrash(stateDir, ws1.workspace.id)).toHaveLength(1)

    const emptied = emptyTrash(stateDir, ws1.workspace.id)
    expect(emptied.removedCount).toBe(1)
    expect(emptied.freedBytes).toBeGreaterThan(0)
    expect(listTrash(stateDir, ws1.workspace.id)).toHaveLength(0)

    // Guard against "." / ".." workspace names & backup corrupted settings
    await expect(
      createWorkspaceScaffold(stateDir, settings, { parentDir, name: '..', initGit: false })
    ).rejects.toThrow()
    fs.writeFileSync(path.join(stateDir, 'settings.json'), '{broken json', 'utf-8')
    loadSettings(stateDir, '/tmp/opencode-dev')
    const filesInState = fs.readdirSync(stateDir)
    expect(filesInState.some((f) => f.startsWith('settings.json.corrupted.'))).toBe(true)

    // OpenCode config guards: custom ID colliding with builtin, empty builtin cleanup, invalid rawJson & templates validation
    const mgr = new OpenCodeManager(stateDir, '', () => {})
    expect(() =>
      mgr.saveProviderConfig({
        id: 'OpenAI',
        apiKey: 'sk-test',
        baseURL: 'https://relay.example.com/v1',
        isCustom: true
      })
    ).toThrow(/重名/)

    mgr.saveProviderConfig({ id: 'openai', apiKey: 'sk-valid' })
    expect(mgr.listProviders().find((p) => p.id === 'openai')?.configured).toBe(true)
    mgr.saveProviderConfig({ id: 'openai', apiKey: '' })
    expect(mgr.listProviders().find((p) => p.id === 'openai')?.configured).toBe(false)

    expect(() => mgr.saveConfig({ rawJson: 'null' })).toThrow(/JSON 对象/)
    expect(() =>
      mgr.saveTemplates([{ id: 'bad', name: '  ', badge: '', description: '', prompt: '' }])
    ).toThrow(/不能为空/)

    // Custom Google provider preserves apiStyle === 'google' after reload
    mgr.saveProviderConfig({
      id: 'my-gemini-relay',
      name: 'Gemini Relay',
      apiKey: 'gm-key',
      baseURL: 'https://relay.example.com/v1beta',
      apiStyle: 'google',
      isCustom: true,
      customModels: ['gemini-2.5-pro']
    })
    const customGoogle = mgr.listProviders().find((p) => p.id === 'my-gemini-relay')
    expect(customGoogle?.apiStyle).toBe('google')

    // Non-official GitHub release URL must be rejected
    await expect(
      mgr.installReleaseUpdate('https://github.com/evil-org/fake-opencode/releases/download/v1.0.0/pkg.tar.gz')
    ).rejects.toThrow(/权限拒绝/)
  })
})

describe('Cross-platform isolated runtime env & release asset matching', () => {
  it('preserves Windows drive letters, uses semicolon delimiter, and prepends app-local runtime without mutating baseEnv', () => {
    const baseEnv: NodeJS.ProcessEnv = {
      Path: 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd',
      USERPROFILE: 'C:\\Users\\tester'
    }
    const env = buildAugmentedEnv(
      { OPENCODE_CONFIG: 'C:\\Users\\tester\\AppData\\Roaming\\llm-wiki-platform\\opencode\\opencode.json' },
      {
        platform: 'win32',
        baseEnv,
        homeDir: 'C:\\Users\\tester',
        runtimePaths: {
          binDir: 'D:\\Apps\\LLM Wiki Platform\\resources\\bin',
          gitCmdDir: 'D:\\Apps\\LLM Wiki Platform\\resources\\git\\cmd',
          gitMingwBinDir: 'D:\\Apps\\LLM Wiki Platform\\resources\\git\\mingw64\\bin',
          gitBashPath: 'D:\\Apps\\LLM Wiki Platform\\resources\\git\\mingw64\\bin\\bash.exe'
        }
      }
    )

    expect(env.Path).toBeUndefined()
    const segments = (env.PATH ?? '').split(';')
    expect(segments[0]).toBe('D:\\Apps\\LLM Wiki Platform\\resources\\bin')
    expect(segments[1]).toBe('D:\\Apps\\LLM Wiki Platform\\resources\\git\\cmd')
    expect(segments[2]).toBe('D:\\Apps\\LLM Wiki Platform\\resources\\git\\mingw64\\bin')
    expect(segments).toContain('C:\\Windows\\System32')
    expect(segments).toContain('C:\\Program Files\\Git\\cmd')
    expect(segments).not.toContain('C')
    expect(env.OPENCODE_GIT_BASH_PATH).toBe('D:\\Apps\\LLM Wiki Platform\\resources\\git\\mingw64\\bin\\bash.exe')
    // Must not mutate original host env object
    expect(baseEnv.OPENCODE_GIT_BASH_PATH).toBeUndefined()
  })

  it('matches platform-specific OpenCode release assets accurately', () => {
    const assets = [
      { name: 'opencode-darwin-arm64.zip', browser_download_url: 'https://github.com/anomalyco/opencode/releases/download/v2.5.0/opencode-darwin-arm64.zip' },
      { name: 'opencode-windows-x64-baseline.zip', browser_download_url: 'https://github.com/anomalyco/opencode/releases/download/v2.5.0/opencode-windows-x64-baseline.zip' },
      { name: 'opencode-windows-x64.zip', browser_download_url: 'https://github.com/anomalyco/opencode/releases/download/v2.5.0/opencode-windows-x64.zip' }
    ]

    expect(matchOpenCodeReleaseAsset(assets, 'win32', 'x64')?.name).toBe('opencode-windows-x64.zip')
    expect(matchOpenCodeReleaseAsset(assets, 'darwin', 'arm64')?.name).toBe('opencode-darwin-arm64.zip')
  })
})

it.skipIf(process.platform === 'win32')('finalizes synchronous spawn errors and keeps running history until cancellation completes', async () => {
  const vault = makeTempDir()
  const state = makeTempDir()
  const bin = path.join(state, 'mock-opencode')
  fs.writeFileSync(bin, '#!/bin/sh\nsleep 15\n', { mode: 0o755 })
  const manager = new OpenCodeManager(state, bin, () => {})
  const input = { templateId: 'custom', title: 'Run', prompt: 'read', phase: 'execute' } as const
  await expect(manager.runTask(vault, { ...input, prompt: 'invalid\u0000prompt' }, 'first')).rejects.toThrow()
  expect(manager.listRuns()[0].status).toBe('error')
  expect(manager.hasActiveExecuteRun()).toBe(false)

  const release = manager.beginExecuteReservation()
  const active = await manager.runTask(vault, input, 'second')
  release()
  try {
    expect(manager.hasActiveExecuteRun()).toBe(true)
    await expect(manager.installReleaseUpdate('https://github.com/anomalyco/opencode/releases/download/v1/opencode.zip')).rejects.toThrow()
    expect(manager.cancelRun(active.id)).toBe(true)
    expect(manager.clearRuns('second').find((run) => run.id === active.id)?.status).toBe('running')
  } finally {
    await manager.cancelAllRunsAndWait()
  }
  expect(manager.listRuns().find((run) => run.id === active.id)?.status).toBe('cancelled')
  expect(manager.hasActiveExecuteRun()).toBe(false)
  expect(manager.clearRuns('second')).toMatchObject([{ workspaceId: 'first' }])
})

it('reports an HTML models response as an unsuccessful live probe', async () => {
  const state = makeTempDir()
  const manager = new OpenCodeManager(state, '', () => {})
  const mock = await startMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<html>Sign in</html>')
  })
  const result = await manager.detectProviderModels({
    providerId: 'openai', apiStyle: 'openai', apiKey: 'sample-key', baseURL: mock.baseURL
  })
  expect(result.probeStatus).toBe('network_error')
})

it('clears legacy runs without workspaceId when clearing active workspace history', () => {
  const state = makeTempDir()
  const runsDir = path.join(state, 'runs')
  fs.mkdirSync(runsDir, { recursive: true })
  fs.writeFileSync(
    path.join(runsDir, 'opencode-runs.json'),
    JSON.stringify([
      { id: 'legacy-1', templateId: 'custom', title: 'Legacy', prompt: 'p', status: 'success', startedAt: '2026-01-01T00:00:00Z', output: '' },
      { id: 'ws1-1', workspaceId: 'ws-1', templateId: 'custom', title: 'WS1', prompt: 'p', status: 'success', startedAt: '2026-01-02T00:00:00Z', output: '' },
      { id: 'ws2-1', workspaceId: 'ws-2', templateId: 'custom', title: 'WS2', prompt: 'p', status: 'success', startedAt: '2026-01-03T00:00:00Z', output: '' }
    ]),
    'utf-8'
  )
  const manager = new OpenCodeManager(state, '', () => {})
  const remaining = manager.clearRuns('ws-1')
  expect(remaining.map((r) => r.id)).toEqual(['ws2-1'])
})
