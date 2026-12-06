import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  appendManualLogEntry,
  applyIndexSync,
  archiveWikiPage,
  findCoverageBlindSpots,
  getLogDocument,
  listWikiPages,
  previewIndexSync,
  readWikiPage,
  runBrokenLinkDetector,
  runWikiHealthCheck,
  saveWikiPage,
  searchVaultBM25
} from '../src/main/services/wiki-engine'
import { listSnapshots, prependLogEntry, restoreSnapshot } from '../src/main/services/safety'
import { loadSettings, createWorkspaceScaffold } from '../src/main/services/workspace'

const tempDirs: string[] = []

function makeTempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('wiki-engine', () => {
  it('detects broken links with v5 guards (#N suffix, NFC, log.md exemption, code blocks)', async () => {
    const root = makeTempVault()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'DemoWiki',
      initGit: false
    })

    // Page with " #2" suffix + dot in name + NFD vs NFC
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/entities/GLM5.3Flash.md'),
      '---\ntitle: GLM5.3Flash\ntype: entity\ntags: [wiki/entity]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# GLM5.3Flash\n\n[[测试会话 #2]]\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/sources/测试会话 #2.md'),
      '---\ntitle: 测试会话 #2\ntype: source\ntags: [wiki/source]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# 测试会话\n\n[[GLM5.3Flash]] 和 [[不存在的页面]]\n```md\n[[代码块内不计入]]\n```\n',
      'utf-8'
    )
    // Add a broken link inside log.md (should be exempt)
    fs.appendFileSync(workspace.path + '/log.md', '\n- 历史记录 [[老旧已删页面]]\n', 'utf-8')

    const report = runBrokenLinkDetector(workspace.path)
    expect(report.maintainedBroken).toEqual([
      { file: 'wiki/sources/测试会话 #2.md', target: '不存在的页面', exempt: false }
    ])
    expect(report.exemptBroken).toEqual([
      { file: 'log.md', target: '老旧已删页面', exempt: true }
    ])
  })

  it('syncs index.md, passes health check, and runs BM25 search & synonym detection', async () => {
    const root = makeTempVault()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'DemoWiki',
      initGit: false
    })

    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/操作系统.md'),
      '---\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# 操作系统\n\n管理计算机硬件与软件资源的系统内核与进程调度。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/操作系统原理.md'),
      '---\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# 操作系统原理\n\n进程调度、虚拟内存与文件系统原理。\n',
      'utf-8'
    )

    const preview = previewIndexSync(workspace.path)
    expect(preview.inSync).toBe(false)
    expect(preview.currentStats.total).toBe(2)

    const applied = applyIndexSync(stateDir, workspace.id, workspace.path)
    expect(applied.preview.inSync).toBe(true)
    expect(applied.health.issues).toEqual([])
    expect(applied.health.synonymCandidates.length).toBeGreaterThanOrEqual(1)

    const hits = searchVaultBM25(workspace.path, '进程调度')
    expect(hits.length).toBe(2)

    const healthAfter = runWikiHealthCheck(workspace.path)
    expect(healthAfter.issues).toEqual([])
  })

  it('guards readWikiPage traversal, resolves section/path links consistently, and detects archive & CRLF index sync', async () => {
    const root = makeTempVault()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'EdgeWiki',
      initGit: false
    })

    expect(() => readWikiPage(workspace.path, '../../etc/passwd')).toThrow(/越出/)
    const idxDetail = readWikiPage(workspace.path, 'index.md')
    expect(idxDetail.category).toBe('root')

    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/目标页.md'),
      '---\ntitle: 目标页\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# 目标页\n\n详细内容。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/entities/引用者.md'),
      '---\ntitle: 引用者\ntype: entity\ntags: [wiki/entity]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# 引用者\n\n引用 [[目标页#小节]]、[[wiki]] 和 [[目标页]]。Here is React.\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/引用者.md'),
      '---\ntitle: 引用者\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# 引用者\n\n同名不同目录页，包含单字锁。\n',
      'utf-8'
    )

    // [[wiki]] matches a directory, must be reported as broken link
    const broken = runBrokenLinkDetector(workspace.path)
    expect(broken.maintainedBroken.some((b) => b.target === 'wiki')).toBe(true)

    // Target page referenced via #小节 must have inboundLink and NOT be marked orphan
    const targetDetail = readWikiPage(workspace.path, 'wiki/concepts/目标页.md')
    expect(targetDetail.inboundLinks.some((l) => l.relPath === 'wiki/entities/引用者.md')).toBe(true)
    const hl = runWikiHealthCheck(workspace.path)
    expect(hl.orphans.some((o) => o.relPath === 'wiki/concepts/目标页.md')).toBe(false)

    // Sync index.md then archive a page -> must immediately detect out-of-sync
    applyIndexSync(stateDir, workspace.id, workspace.path)
    expect(previewIndexSync(workspace.path).inSync).toBe(true)
    archiveWikiPage(stateDir, workspace.id, workspace.path, 'wiki/concepts/目标页.md')
    expect(previewIndexSync(workspace.path).inSync).toBe(false)

    // CRLF index.md must preserve Quick Nav section
    const crlfIndex = fs.readFileSync(path.join(workspace.path, 'index.md'), 'utf-8')
    const injected = crlfIndex
      .replace('## 📊 知识库统计', '## 📍 快速导航\n\n- [[log]]\n\n---\n\n## 📊 知识库统计')
      .replace(/\n/g, '\r\n')
    fs.writeFileSync(path.join(workspace.path, 'index.md'), injected, 'utf-8')
    const synced = applyIndexSync(stateDir, workspace.id, workspace.path)
    expect(synced.preview.proposedContent).toContain('## 📍 快速导航')

    // BM25 should find punctuation-adjacent English words and single CJK characters
    expect(searchVaultBM25(workspace.path, 'React').length).toBeGreaterThanOrEqual(1)
    expect(searchVaultBM25(workspace.path, '锁').length).toBeGreaterThanOrEqual(1)

    // Blind spots should not short-circuit because of unrelated pages
    for (let i = 0; i < 5; i++) {
      fs.mkdirSync(path.join(workspace.path, 'raw/rust'), { recursive: true })
      fs.writeFileSync(path.join(workspace.path, `raw/rust/note-${i}.md`), '# rust\n', 'utf-8')
    }
    const spots = findCoverageBlindSpots(workspace.path, listWikiPages(workspace.path))
    expect(spots.some((s) => s.area === 'raw/rust/')).toBe(true)
  })

  it('parses full log.md document with stats and safely appends manual log entry in reverse chronological order', async () => {
    const root = makeTempVault()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'LogWiki',
      initGit: false
    })

    const sampleLog = [
      '---',
      'title: LLM Wiki Log',
      '---',
      '',
      '## [2026-11-28] lint | 全库体检',
      '',
      '- 检查 [[概念A]] 与 wiki/concepts/概念A.md',
      '- 影响页面数：12（含目录迁移）',
      '',
      '---',
      '',
      '## [2026-10-15] ingest | 导入旧资料',
      '',
      '- 新增来源页',
      '- 影响页面数：3',
      ''
    ].join('\n')
    fs.writeFileSync(path.join(workspace.path, 'log.md'), sampleLog, 'utf-8')

    const doc = getLogDocument(workspace.path)
    expect(doc.exists).toBe(true)
    expect(doc.totalCount).toBe(2)
    expect(doc.opCounts).toEqual({ lint: 1, ingest: 1 })
    expect(doc.months).toEqual(['2026-11', '2026-10'])
    expect(doc.entries[0].affectedCount).toBe(12)
    expect(doc.entries[0].rawBlock).not.toMatch(/---\s*$/)

    const updated = appendManualLogEntry(stateDir, workspace.id, workspace.path, {
      opType: 'update',
      title: '手动记录维护',
      bullets: ['整理 [[概念A]] 说明', '校对索引条目'],
      affectedCount: 2,
      date: '2026-12-01'
    })
    expect(updated.totalCount).toBe(3)
    expect(updated.entries[0].date).toBe('2026-12-01')
    expect(updated.entries[0].opType).toBe('update')
    expect(updated.entries[0].title).toBe('手动记录维护')
    expect(updated.entries[0].affectedCount).toBe(2)
    expect(updated.entries[1].date).toBe('2026-11-28')
    expect(updated.months).toEqual(['2026-12', '2026-11', '2026-10'])

    const snaps = listSnapshots(stateDir, workspace.id)
    expect(snaps.some((s) => s.reason.includes('手动记录日志') && s.status === 'committed')).toBe(true)

    // Invalid calendar date must be rejected; pipe & newline & injected heading in bullets must be sanitized
    expect(() =>
      appendManualLogEntry(stateDir, workspace.id, workspace.path, {
        opType: 'update',
        title: '非法日期测试',
        bullets: ['ok'],
        affectedCount: 1,
        date: '2026-02-31'
      })
    ).toThrow(/非法/)

    const sanitized = appendManualLogEntry(stateDir, workspace.id, workspace.path, {
      opType: 'ingest | custom\nline',
      title: '标题带\n换行',
      bullets: ['正常条目', '## [2020-01-01] fake | 注入标题'],
      affectedCount: 1,
      date: '2026-12-02'
    })
    expect(sanitized.totalCount).toBe(4)
    expect(sanitized.entries[0].opType).toBe('ingest / custom line')
    expect(sanitized.entries[0].title).toBe('标题带 换行')
  })

  it('handles v1.0.8 core algorithms: broken-link v5, BM25 CJK/symbols, synonyms, and duplicate-name index descriptions', async () => {
    const root = makeTempVault()
    const stateDir = path.join(root, '_state')
    const parentDir = path.join(root, 'vaults')
    fs.mkdirSync(parentDir, { recursive: true })
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'AlgoWiki',
      initGit: false
    })

    // Duplicate-name pages across concepts/ and sources/, plus SVG asset & relative path links
    fs.writeFileSync(path.join(workspace.path, 'wiki/concepts/arch.svg'), '<svg></svg>', 'utf-8')
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/Agent.md'),
      '---\ntitle: Agent\ntype: concept\ntags: [wiki/concept, C++]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# Agent\n\n使用 C++ 编写数据结构，引用 [[#核心结论]]、[[concepts/RAG]]、![[wiki/concepts/arch.svg]] 与真断链 [[wiki/entities/Agent]]。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/sources/Agent.md'),
      '---\ntitle: Agent\ntype: source\ntags: [wiki/source]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# Agent 源页\n\n参考 [[RAG]]。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/synthesis/Agent.md'),
      '---\ntitle: Agent\ntype: synthesis\ntags: [wiki/synthesis]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# Agent 综述\n\n参考 [[RAG]]。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/RAG.md'),
      '---\ntitle: RAG\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# RAG\n\n这里零散出现数和据以及结和构四个单字，但并不讲那个词组。引用 [[Agent]]。\n',
      'utf-8'
    )
    // Version variants should not trigger false synonym; cross-language strong link overlap should
    for (const n of ['HTTP', 'HTTP2', '大语言模型', 'LLM', 'Shared1', 'Shared2', 'Shared3']) {
      const links =
        n === '大语言模型' || n === 'LLM' ? '[[Shared1]] [[Shared2]] [[Shared3]]' : '[[RAG]]'
      fs.writeFileSync(
        path.join(workspace.path, `wiki/concepts/${n}.md`),
        `---\ntitle: ${n}\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-01\nupdated: 2026-12-01\n---\n# ${n}\n\n${links}\n`,
        'utf-8'
      )
    }

    const health = runWikiHealthCheck(workspace.path)
    // Same-page anchor, wiki-relative path, and .svg must NOT be broken; wrong dir path MUST be broken
    const brokenTargets = health.brokenLinks.maintainedBroken.map((b) => b.target)
    expect(brokenTargets).not.toContain('#核心结论')
    expect(brokenTargets).not.toContain('concepts/RAG')
    expect(brokenTargets).not.toContain('wiki/concepts/arch.svg')
    expect(brokenTargets).toContain('wiki/entities/Agent')

    // Duplicate-name synthesis/Agent.md should receive inbound link from [[Agent]] and not be falsely orphaned
    expect(health.orphans.some((o) => o.relPath === 'wiki/synthesis/Agent.md')).toBe(false)
    expect(health.orphans.some((o) => o.relPath === 'wiki/sources/Agent.md')).toBe(false)

    // Synonym check: HTTP vs HTTP2 filtered out, while 大语言模型 vs LLM recalled via link overlap
    expect(
      health.synonymCandidates.some(
        (c) =>
          (c.pageA.name === 'HTTP' && c.pageB.name === 'HTTP2') ||
          (c.pageA.name === 'HTTP2' && c.pageB.name === 'HTTP')
      )
    ).toBe(false)
    expect(
      health.synonymCandidates.some(
        (c) =>
          (c.pageA.name === '大语言模型' && c.pageB.name === 'LLM') ||
          (c.pageA.name === 'LLM' && c.pageB.name === '大语言模型')
      )
    ).toBe(true)

    // BM25: exact CJK phrase outranks scattered unigrams, and C++ matches Agent
    const cjkHits = searchVaultBM25(workspace.path, '数据结构')
    expect(cjkHits[0]?.relPath).toBe('wiki/concepts/Agent.md')
    const cppHits = searchVaultBM25(workspace.path, 'C++')
    expect(cppHits.some((h) => h.relPath === 'wiki/concepts/Agent.md')).toBe(true)

    // Index sync preserves custom descriptions for duplicate-name pages
    applyIndexSync(stateDir, workspace.id, workspace.path)
    const idxPath = path.join(workspace.path, 'index.md')
    const editedIdx = fs
      .readFileSync(idxPath, 'utf-8')
      .replace(
        /- \[\[wiki\/concepts\/Agent\|Agent\]\] — .+/,
        '- [[wiki/concepts/Agent|Agent]] — 自定义概念简介'
      )
      .replace(
        /- \[\[wiki\/sources\/Agent\|Agent\]\] — .+/,
        '- [[wiki/sources/Agent|Agent]] — 自定义来源简介'
      )
    fs.writeFileSync(idxPath, editedIdx, 'utf-8')
    const prev2 = previewIndexSync(workspace.path)
    expect(prev2.proposedContent).toContain('自定义概念简介')
    expect(prev2.proposedContent).toContain('自定义来源简介')
  })

  it('exempts wiki/sources/ and wiki/maps/ from orphan checks while still flagging isolated knowledge pages', async () => {
    const stateDir = makeTempVault()
    const parentDir = makeTempVault()
    const settings = loadSettings(stateDir, '')
    const { workspace } = await createWorkspaceScaffold(stateDir, settings, {
      parentDir,
      name: 'OrphanExemptionWiki',
      initGit: false
    })

    fs.writeFileSync(
      path.join(workspace.path, 'wiki/sources/新入库资料.md'),
      '---\ntitle: 新入库资料\ntype: source\ntags: [wiki/source]\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n# 新入库资料\n\n刚从 raw 同步生成的来源摘要，暂无其他页面引用。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/maps/总览图.md'),
      '---\ntitle: 总览图\ntype: map\ntags: [wiki/map]\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n# 总览图\n\n顶层导航入口。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/concepts/孤立概念.md'),
      '---\ntitle: 孤立概念\ntype: concept\ntags: [wiki/concept]\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n# 孤立概念\n\n没有任何页面引用。\n',
      'utf-8'
    )
    fs.writeFileSync(
      path.join(workspace.path, 'wiki/entities/孤立实体.md'),
      '---\ntitle: 孤立实体\ntype: entity\ntags: [wiki/entity]\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n# 孤立实体\n\n没有任何页面引用。\n',
      'utf-8'
    )

    const health = runWikiHealthCheck(workspace.path)
    const orphanPaths = health.orphans.map((o) => o.relPath)
    expect(orphanPaths).not.toContain('wiki/sources/新入库资料.md')
    expect(orphanPaths).not.toContain('wiki/maps/总览图.md')
    expect(orphanPaths).toContain('wiki/concepts/孤立概念.md')
    expect(orphanPaths).toContain('wiki/entities/孤立实体.md')
  })
})

it('keeps hash-suffixed page descriptions and links at the start of the Markdown body', () => {
  const vault = makeTempVault()
  fs.mkdirSync(path.join(vault, 'wiki/concepts'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'wiki/concepts/Test #2.MD'), '# Test two\n\nCurrent body')
  fs.writeFileSync(path.join(vault, 'wiki/concepts/Link.md'), '---\ntitle: Link\n---\n---\n[[Test #2]]\n---\n')
  fs.writeFileSync(path.join(vault, 'index.md'), '## 🔬 Concepts\n\n- [[Test #2]] — Saved description')
  expect(previewIndexSync(vault).proposedContent).toContain('Saved description')
  expect(readWikiPage(vault, 'wiki/concepts/Link.md').outboundLinks).toContainEqual(expect.objectContaining({ name: 'Test #2' }))
  expect(searchVaultBM25(vault, 'current')[0].name).toBe('Test #2')
})

it('records new manually saved pages and inserts log entries outside fenced examples', () => {
  const vault = makeTempVault()
  const state = path.join(vault, 'state')
  saveWikiPage(state, 'vault', vault, 'wiki/First.md', { rawContent: '# First' })
  const snap = listSnapshots(state, 'vault')[0]
  expect(restoreSnapshot(state, 'vault', vault, snap.id).removed).toEqual(['wiki/First.md'])
  const log = path.join(vault, 'log.md')
  fs.writeFileSync(log, '# Log\n\n~~~md\n---\n## [2026-01-01] example\n~~~\n\n---\n\n## [2026-12-05] update | Previous\n')
  prependLogEntry(vault, 'update', 'New entry', [], 0, '2026-12-06')
  expect(fs.readFileSync(log, 'utf8')).toMatch(/example[\s\S]*?~~~[\s\S]*?New entry[\s\S]*?Previous/)
})
