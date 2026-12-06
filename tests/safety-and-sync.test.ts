import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertMaintenanceWritable,
  assertRawMarkdownPath,
  commitSnapshot,
  createSnapshot,
  listSnapshots,
  prependLogEntry,
  softDeleteRawFile,
  restoreTrashItem,
  restoreSnapshot
} from '../src/main/services/safety'
import {
  deleteRawFileToTrash,
  listTrash,
  previewRawDeleteImpact,
  restoreDeletedRawFile,
  writeRawMarkdownFile
} from '../src/main/services/raw-manager'
import type { SyncQueueItem } from '../src/shared/types'
import { executeL1SyncBatch, RawWatcherManager } from '../src/main/services/raw-sync'
import { getOverviewStats, listWikiPages, runBrokenLinkDetector, runWikiHealthCheck } from '../src/main/services/wiki-engine'
import { createWorkspaceScaffold, loadSettings } from '../src/main/services/workspace'

const tempDirs: string[] = []
const activeWatchers: RawWatcherManager[] = []

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-sync-'))
  tempDirs.push(dir)
  return dir
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

afterEach(async () => {
  while (activeWatchers.length > 0) {
    await activeWatchers.pop()!.stop()
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('safety & L1 raw sync', () => {
  it('blocks maintenance writes to raw/ and non-md uploads to raw/', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'SafeWiki',
      initGit: false
    })

    expect(() => assertMaintenanceWritable(workspace.path, 'raw/note.md')).toThrow(/raw\//)
    expect(() => assertMaintenanceWritable(workspace.path, '../outside.md')).toThrow(/越出/)
    expect(() => assertRawMarkdownPath(workspace.path, 'raw/screenshot.png')).toThrow(/\.md/)
  })

  it('keeps both trash payloads when the attachment restore destination is occupied', () => {
    const root = makeTempDir()
    const state = path.join(root, 'state')
    const vault = path.join(root, 'vault')
    const raw = 'raw/example.md'
    const attachment = 'raw/_attachments/example.txt'
    fs.mkdirSync(path.join(vault, 'raw/_attachments'), { recursive: true })
    fs.writeFileSync(path.join(vault, raw), 'article')
    fs.writeFileSync(path.join(vault, attachment), 'original attachment')
    const item = softDeleteRawFile(state, 'vault', vault, raw, undefined, { attachmentRelPath: attachment })
    fs.writeFileSync(path.join(vault, attachment), 'replacement attachment')

    expect(() => restoreTrashItem(state, 'vault', vault, item.id)).toThrow(/同名/)
    expect(fs.existsSync(path.join(vault, raw))).toBe(false)
    expect(fs.readFileSync(path.join(vault, attachment), 'utf8')).toBe('replacement attachment')
    fs.unlinkSync(path.join(vault, attachment))
    restoreTrashItem(state, 'vault', vault, item.id)
    expect(fs.readFileSync(path.join(vault, attachment), 'utf8')).toBe('original attachment')
  })

  it('inserts log.md entries in strict reverse-chronological order after header divider', () => {
    const root = makeTempDir()
    fs.mkdirSync(path.join(root, 'wiki'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'log.md'),
      '---\ntitle: Log\n---\n\n## [2026-11-01] init | 初始化\n\n- init\n',
      'utf-8'
    )
    prependLogEntry(root, 'ingest', '新文章', ['第一条'], 2, '2026-12-01')
    const logText = fs.readFileSync(path.join(root, 'log.md'), 'utf-8')
    const idxNew = logText.indexOf('## [2026-12-01] ingest')
    const idxOld = logText.indexOf('## [2026-11-01] init')
    expect(idxNew).toBeGreaterThan(0)
    expect(idxNew).toBeLessThan(idxOld)
  })

  it('runs L1 ingest on added .md and Option A cascade delete + snapshot/trash restore', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'FlowWiki',
      initGit: false
    })

    // Seed an existing entity page
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/entities/STM32.md'),
      '---\ntitle: STM32\ntype: entity\ntags: [wiki/entity]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# STM32\n\n意法半导体微控制器。\n',
      'utf-8'
    )

    // User drops a new .md into raw/
    const rawRel = writeRawMarkdownFile(
      workspace.path,
      'raw/嵌入式/STM32串口笔记.md',
      '---\ntitle: STM32串口笔记\n---\n# 串口调试\n\n使用 STM32 的 USART1 进行串口 DMA 收发实验。\n'
    )

    const addRes = await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: rawRel, kind: 'added', detectedAt: new Date().toISOString() }
    ])
    expect(addRes.createdSources).toEqual(['wiki/sources/STM32串口笔记.md'])
    expect(addRes.updatedPages).toContain('wiki/entities/STM32.md')
    expect(addRes.healthSummary.broken).toBe(0)

    const stm32Text = fs.readFileSync(path.join(workspace.path, 'wiki/entities/STM32.md'), 'utf-8')
    expect(stm32Text).toContain(`<!-- src:${rawRel} -->`)

    // Preview delete impact & soft-delete to trash + Option A cascade
    const impact = previewRawDeleteImpact(workspace.path, rawRel)
    expect(impact.sourcePagesToDelete.map((x) => x.relPath)).toEqual(['wiki/sources/STM32串口笔记.md'])
    expect(impact.downstreamAnchorPages.map((x) => x.relPath)).toEqual(['wiki/entities/STM32.md'])

    const trashItem = deleteRawFileToTrash(stateDir, workspace.id, workspace.path, rawRel)
    expect(listTrash(stateDir, workspace.id)).toHaveLength(1)
    expect(fs.existsSync(path.join(workspace.path, rawRel))).toBe(false)

    const delRes = await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: rawRel, kind: 'deleted', detectedAt: new Date().toISOString() }
    ])
    expect(delRes.deletedSources).toEqual(['wiki/sources/STM32串口笔记.md'])
    expect(listWikiPages(workspace.path).some((p) => p.relPath === 'wiki/sources/STM32串口笔记.md')).toBe(false)

    const stm32AfterDel = fs.readFileSync(path.join(workspace.path, 'wiki/entities/STM32.md'), 'utf-8')
    expect(stm32AfterDel).not.toContain(`<!-- src:${rawRel} -->`)
    expect(runBrokenLinkDetector(workspace.path).maintainedBroken).toEqual([])

    // Verify rollback of trash + snapshot works cleanly
    restoreDeletedRawFile(stateDir, workspace.id, workspace.path, trashItem.id)
    expect(fs.existsSync(path.join(workspace.path, rawRel))).toBe(true)
    if (addRes.snapshotId) {
      restoreSnapshot(stateDir, workspace.id, workspace.path, addRes.snapshotId)
    }
  })

  it('watches nested raw/ and wiki/ changes with native recursive fs.watch and stops fast', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'WatchWiki',
      initGit: false
    })

    // Seed 60 nested subdirectories including an ignored linux dir
    for (let i = 0; i < 40; i++) {
      fs.mkdirSync(path.join(workspace.path, 'raw', 'nested', `dir-${i}`), { recursive: true })
    }
    for (let i = 0; i < 20; i++) {
      fs.mkdirSync(path.join(workspace.path, 'raw', 'c', 'linux', `sub-${i}`), { recursive: true })
    }
    fs.mkdirSync(path.join(workspace.path, 'raw', 'sub'), { recursive: true })
    fs.writeFileSync(path.join(workspace.path, 'wiki', 'concepts', 'note.md'), '# Note\n\ninitial\n', 'utf-8')

    const queueEvents: SyncQueueItem[] = []
    const externalWikiChanges: string[] = []

    const watcher = new RawWatcherManager(
      stateDir,
      () => 5000,
      () => 'queue',
      (queue) => {
        for (const item of queue) {
          queueEvents.push(item)
        }
      },
      () => {},
      () => {},
      (relPath) => {
        externalWikiChanges.push(relPath)
      },
      80
    )
    activeWatchers.push(watcher)

    const tStart = performance.now()
    await watcher.start(workspace.id, workspace.path, ['c/linux', 'c/xv6-riscv', '.git', 'node_modules'])
    expect(performance.now() - tStart).toBeLessThan(500)

    // Give macOS FSEvents stream a brief moment to register
    await new Promise((r) => setTimeout(r, 100))

    const liveAbs = path.join(workspace.path, 'raw', 'sub', 'live.md')
    fs.writeFileSync(liveAbs, '# Live\n\nfirst\n', 'utf-8')
    await waitForCondition(() => queueEvents.some((e) => e.rawRelPath === 'raw/sub/live.md' && e.kind === 'added'))

    fs.writeFileSync(liveAbs, '# Live\n\nsecond\n', 'utf-8')
    await waitForCondition(() =>
      queueEvents.some((e) => e.rawRelPath === 'raw/sub/live.md' && e.kind === 'modified')
    )

    fs.unlinkSync(liveAbs)
    await waitForCondition(() =>
      queueEvents.some((e) => e.rawRelPath === 'raw/sub/live.md' && e.kind === 'deleted')
    )

    // Ignored dir and non-md files should never enter queue
    fs.writeFileSync(path.join(workspace.path, 'raw', 'c', 'linux', 'ignored.md'), '# Ignored\n', 'utf-8')
    fs.writeFileSync(path.join(workspace.path, 'raw', 'pic.png'), 'binary', 'utf-8')

    // Wiki external change should trigger callback
    fs.writeFileSync(path.join(workspace.path, 'wiki', 'concepts', 'note.md'), '# Note\n\nupdated\n', 'utf-8')
    await waitForCondition(() => externalWikiChanges.includes('wiki/concepts/note.md'))

    expect(queueEvents.some((e) => e.rawRelPath.includes('ignored.md') || e.rawRelPath.includes('pic.png'))).toBe(
      false
    )

    const tStop = performance.now()
    await watcher.stop()
    expect(performance.now() - tStop).toBeLessThan(200)
  })

  it('prevents case-bypass, timestamp collisions, $-injection, space-named anchors, and blind legacy line deletion', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'EdgeSyncWiki',
      initGit: false
    })

    // Case-insensitive ignoredRawDirs protection
    expect(() => assertRawMarkdownPath(workspace.path, 'raw/C/Linux/evil.md')).toThrow(/忽略目录/)

    // Seed entity + unanchored legacy page
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/entities/Alpha.md'),
      '---\ntitle: Alpha\ntype: entity\ntags: [wiki/entity]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# Alpha\n\nAlpha 框架说明。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/LegacyNote.md'),
      '---\ntitle: LegacyNote\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# LegacyNote\n\n- 重要历史结论参考 [[测试会话 #2]]，请勿盲删。\n',
      'utf-8'
    )

    // Raw file with spaces + #2 + $100 / $& in body
    const rawRel = writeRawMarkdownFile(
      workspace.path,
      'raw/notes/测试会话 #2.md',
      '---\ntitle: 测试会话 #2\n---\n# 价格对比\n\nAlpha 方案仅售 $100，附带 $& 优惠与测试说明。\n'
    )
    await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: rawRel, kind: 'added', detectedAt: new Date().toISOString() }
    ])
    // Second update must not corrupt $100 / $&
    await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: rawRel, kind: 'modified', detectedAt: new Date().toISOString() }
    ])

    const alphaText = fs.readFileSync(path.join(workspace.path, 'wiki/entities/Alpha.md'), 'utf-8')
    expect(alphaText).toContain('$100')
    expect(alphaText).toContain('$&')

    const impact = previewRawDeleteImpact(workspace.path, rawRel)
    expect(impact.downstreamAnchorPages.map((x) => x.relPath)).toContain('wiki/entities/Alpha.md')

    // Rapid consecutive deletes must never collide in trash IDs
    const extra1 = writeRawMarkdownFile(workspace.path, 'raw/notes/dup1.md', '# D1\n')
    const extra2 = writeRawMarkdownFile(workspace.path, 'raw/notes/dup2.md', '# D2\n')
    const t1 = deleteRawFileToTrash(stateDir, workspace.id, workspace.path, extra1)
    const t2 = deleteRawFileToTrash(stateDir, workspace.id, workspace.path, extra2)
    expect(t1.id).not.toBe(t2.id)
    expect(listTrash(stateDir, workspace.id)).toHaveLength(2)

    // Delete spaced raw file and confirm legacy page line is preserved & flagged
    deleteRawFileToTrash(stateDir, workspace.id, workspace.path, rawRel)
    const delRes = await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: rawRel, kind: 'deleted', detectedAt: new Date().toISOString() }
    ])
    expect(delRes.legacyFlaggedPages).toContain('wiki/concepts/LegacyNote.md')
    const legacyAfter = fs.readFileSync(path.join(workspace.path, 'wiki/concepts/LegacyNote.md'), 'utf-8')
    expect(legacyAfter).toContain('重要历史结论参考 [[测试会话 #2]]，请勿盲删。')
  })

  it('enforces word-boundary raw matching, atomic rollback of created files, and header-safe prependLogEntry', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'WordBoundaryWiki',
      initGit: false
    })

    // Seed short ASCII concept pages that must NOT be falsely matched inside English words
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/AI.md'),
      '---\ntitle: AI\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# AI\n\nArtificial Intelligence.\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/Go.md'),
      '---\ntitle: Go\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# Go\n\nGo language.\n',
      'utf-8'
    )

    // Raw text contains "main", "email", "good" (substrings "ai"/"go"), NOT standalone AI/Go
    const rawRel = writeRawMarkdownFile(
      workspace.path,
      'raw/notes/english.md',
      '---\ntitle: English Note\n---\n# Main Email\n\nThis is a good detail about mail delivery.\n'
    )
    const syncRes = await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: rawRel, kind: 'added', detectedAt: new Date().toISOString() }
    ])
    expect(syncRes.createdSources).toEqual(['wiki/sources/english.md'])
    expect(syncRes.updatedPages).not.toContain('wiki/concepts/AI.md')
    expect(syncRes.updatedPages).not.toContain('wiki/concepts/Go.md')

    // Restoring snapshot must also remove newly created source page
    expect(fs.existsSync(path.join(workspace.path, 'wiki/sources/english.md'))).toBe(true)
    const rolled = restoreSnapshot(stateDir, workspace.id, workspace.path, syncRes.snapshotId!)
    expect(rolled.removed).toContain('wiki/sources/english.md')
    expect(fs.existsSync(path.join(workspace.path, 'wiki/sources/english.md'))).toBe(false)

    // prependLogEntry on a header-only log.md (no date entries yet) inserts AFTER title & divider
    const logPath = path.join(workspace.path, 'log.md')
    fs.writeFileSync(logPath, '# LLM Wiki Log\n\n---\n', 'utf-8')
    prependLogEntry(workspace.path, 'update', '首条日志', ['初始化记录'], 1, '2026-12-02')
    const logContent = fs.readFileSync(logPath, 'utf-8')
    expect(logContent.indexOf('# LLM Wiki Log')).toBeLessThan(logContent.indexOf('## [2026-12-02]'))
  })

  it('handles macOS case-insensitive maintenance whitelist, custom ignored dirs in delete preview, and other category stats', async () => {
    const root = makeTempDir()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'CaseAndOtherWiki',
      initGit: false
    })

    if (process.platform === 'darwin' || process.platform === 'win32') {
      fs.writeFileSync(path.join(workspace.path, 'CLAUDE.md'), '# CLAUDE', 'utf-8')
      expect(() => assertMaintenanceWritable(workspace.path, 'CLAUDE.md')).not.toThrow()
      expect(() => assertMaintenanceWritable(workspace.path, 'schema.md')).not.toThrow()
    }
    expect(() => assertMaintenanceWritable(workspace.path, 'RAW/a.md')).toThrow(/raw\//)

    // Custom ignored dir should be excluded from same-name detection in previewRawDeleteImpact
    fs.mkdirSync(path.join(workspace.path, 'raw/custom-ignore'), { recursive: true })
    fs.mkdirSync(path.join(workspace.path, 'raw/notes'), { recursive: true })
    fs.writeFileSync(path.join(workspace.path, 'raw/custom-ignore/dup.md'), '# Ignored', 'utf-8')
    fs.writeFileSync(path.join(workspace.path, 'raw/notes/dup.md'), '# Real', 'utf-8')
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/sources/dup.md'),
      '---\ntitle: dup\ntype: source\nsources: [dup]\n---\n# dup\n',
      'utf-8'
    )
    const impact = previewRawDeleteImpact(workspace.path, 'raw/notes/dup.md', ['custom-ignore'])
    expect(impact.sourcePagesToDelete.map((x) => x.relPath)).toEqual(['wiki/sources/dup.md'])

    // Custom wiki subdirectory should be included in getOverviewStats categories
    fs.mkdirSync(path.join(workspace.path, 'wiki/custom'), { recursive: true })
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/custom/Extra.md'),
      '---\ntitle: Extra\ntype: concept\ntags: [test]\ncreated: 2026-12-03\nupdated: 2026-12-03\n---\n# Extra\n',
      'utf-8'
    )
    const overview = await getOverviewStats(stateDir, workspace, {
      totalMarkdown: 1,
      ingested: 0,
      uningested: 1,
      modified: 0
    })
    const catSum = overview.categories.reduce((acc, c) => acc + c.count, 0)
    expect(catSum).toBe(overview.totalPages)
    expect(overview.categories.some((c) => c.key === 'other' && c.count === 1)).toBe(true)

    // Newly synced raw note on an unseen topic should not be reported as an orphan page
    const brandNewRaw = writeRawMarkdownFile(
      workspace.path,
      'raw/全新主题笔记.md',
      '---\ntitle: 全新主题笔记\n---\n# 全新主题\n\n这段内容不命中任何已有概念或实体页面。\n'
    )
    const brandNewRes = await executeL1SyncBatch(stateDir, workspace.id, workspace.path, [
      { rawRelPath: brandNewRaw, kind: 'added', detectedAt: new Date().toISOString() }
    ])
    expect(brandNewRes.createdSources).toEqual(['wiki/sources/全新主题笔记.md'])
    const healthAfterBrandNew = runWikiHealthCheck(workspace.path)
    expect(healthAfterBrandNew.orphans.some((o) => o.relPath === 'wiki/sources/全新主题笔记.md')).toBe(false)
  })
})

it('aborts and removes a snapshot when the original file cannot be copied', () => {
  const root = makeTempDir()
  const state = path.join(root, 'state')
  const page = path.join(root, 'index.md')
  fs.writeFileSync(page, 'original')
  const copy = vi.spyOn(fs, 'copyFileSync').mockImplementationOnce(() => { throw new Error('copy failed') })
  try {
    expect(() => createSnapshot(state, 'vault', root, ['index.md'], 'test')).toThrow('copy failed')
    expect(fs.readdirSync(path.join(state, 'backups/vault'))).toEqual([])
  } finally {
    copy.mockRestore()
  }
})

it('does not mark a snapshot rolled back when its backup file is missing', () => {
  const root = makeTempDir()
  const state = path.join(root, 'state')
  const page = path.join(root, 'index.md')
  fs.writeFileSync(page, 'original')
  const snapshot = createSnapshot(state, 'vault', root, ['index.md'], 'test')
  fs.unlinkSync(path.join(state, 'backups/vault', snapshot.id, 'files/index.md'))
  fs.writeFileSync(page, 'current')
  expect(() => restoreSnapshot(state, 'vault', root, snapshot.id)).toThrow()
  expect(listSnapshots(state, 'vault')[0].status).toBe('pending')
  expect(fs.readFileSync(page, 'utf8')).toBe('current')
})

it('rolls back a first sync triggered by a modified Raw note and removes newly created root files', async () => {
  const root = makeTempDir()
  const state = path.join(root, 'state')
  fs.mkdirSync(path.join(root, 'raw'))
  fs.writeFileSync(path.join(root, 'raw/example.md'), '# Example\n\nA new note')
  const result = await executeL1SyncBatch(state, 'vault', root, [
    { rawRelPath: 'raw/example.md', kind: 'modified', detectedAt: new Date().toISOString() }
  ])
  expect(result.createdSources).toHaveLength(1)
  expect(result.snapshotId).toBeDefined()
  const rollback = restoreSnapshot(state, 'vault', root, result.snapshotId!)
  expect(rollback.removed).toEqual(expect.arrayContaining(['index.md', 'log.md', ...result.createdSources]))
  expect(fs.readFileSync(path.join(root, 'raw/example.md'), 'utf8')).toContain('A new note')
})

it('preserves active snapshot on commitSnapshot prune, blocks directory overwrite on restoreSnapshot, and avoids false attachment metadata on soft delete', () => {
  const root = makeTempDir()
  const state = path.join(root, 'state')
  fs.mkdirSync(path.join(root, 'wiki'), { recursive: true })
  const pageA = path.join(root, 'wiki/a.md')
  const pageB = path.join(root, 'wiki/b.md')
  fs.writeFileSync(pageA, '# A old')
  fs.writeFileSync(pageB, '# B old')

  const snap = createSnapshot(state, 'vault', root, ['wiki/a.md', 'wiki/b.md'], 'test')
  commitSnapshot(state, 'vault', snap.id, 1)
  expect(listSnapshots(state, 'vault').some((s) => s.id === snap.id)).toBe(true)

  // Replace wiki/b.md with a directory -> restoreSnapshot must fail preflight without touching wiki/a.md
  fs.writeFileSync(pageA, '# A modified')
  fs.unlinkSync(pageB)
  fs.mkdirSync(pageB)
  expect(() => restoreSnapshot(state, 'vault', root, snap.id)).toThrow()
  expect(fs.readFileSync(pageA, 'utf8')).toBe('# A modified')
  expect(listSnapshots(state, 'vault').find((s) => s.id === snap.id)?.status).toBe('committed')

  // Soft delete with attachment move failure must not record attachmentRelPath in meta.json
  fs.mkdirSync(path.join(root, 'raw/_attachments'), { recursive: true })
  fs.writeFileSync(path.join(root, 'raw/note.md'), '# Note')
  fs.writeFileSync(path.join(root, 'raw/_attachments/doc.pdf'), 'pdf')
  const origRename = fs.renameSync
  const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((src, dst) => {
    if (String(src).endsWith('doc.pdf')) {
      const err = new Error('busy') as NodeJS.ErrnoException
      err.code = 'EBUSY'
      throw err
    }
    return origRename(src, dst)
  })
  try {
    const trash = softDeleteRawFile(state, 'vault', root, 'raw/note.md', [], {
      attachmentRelPath: 'raw/_attachments/doc.pdf'
    })
    expect(trash.attachmentRelPath).toBeUndefined()
    expect(fs.existsSync(path.join(root, 'raw/_attachments/doc.pdf'))).toBe(true)
  } finally {
    renameSpy.mockRestore()
  }
})
