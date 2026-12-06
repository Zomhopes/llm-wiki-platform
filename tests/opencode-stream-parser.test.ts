import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  OpenCodeJsonStreamParser,
  captureVaultTextSnapshot,
  captureMaintenanceBackupBaseline,
  collectMaintenanceSnapshotDelta,
  countDiffChanges,
  diffVaultSnapshots,
  extractReportSummary,
  normalizeLegacyRun
} from '../src/main/services/opencode-stream-parser'
import { buildExecutePrompt, parseProposalReport, wrapReportPrompt } from '../src/shared/opencode-proposal'
import type { OpenCodeRun } from '../src/shared/types'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-oc-parser-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('OpenCodeJsonStreamParser & Vault Snapshot Diff', () => {
  it('parses chunked NDJSON events into Chinese steps, Markdown report, usage and friendly errors', () => {
    const vaultRoot = makeTempDir()
    const parser = new OpenCodeJsonStreamParser(vaultRoot)

    const line1 = JSON.stringify({ type: 'step_start', timestamp: 1000, sessionID: 'ses_1' })
    const line2 = JSON.stringify({
      type: 'tool_use',
      timestamp: 1100,
      part: {
        id: 't1',
        tool: 'read',
        state: {
          status: 'completed',
          input: { filePath: path.join(vaultRoot, 'wiki/concepts/RAG.md') },
          time: { start: 1000, end: 1250 }
        }
      }
    })
    const line3 = JSON.stringify({
      type: 'tool_use',
      timestamp: 1200,
      part: {
        id: 't2',
        tool: 'shell',
        state: {
          status: 'completed',
          input: { command: 'ls -la', description: '统计目录文件' },
          time: { start: 1200, end: 1300 }
        }
      }
    })
    const line4 = JSON.stringify({
      type: 'text',
      timestamp: 1400,
      part: {
        id: 'txt1',
        type: 'text',
        text: '# 语义体检报告\n\n已检查 [[RAG]] 页面，发现 1 处可补充引用。'
      }
    })
    const line5 = JSON.stringify({
      type: 'step_finish',
      timestamp: 1500,
      part: {
        tokens: { input: 1200, output: 350, cache: { read: 400 } },
        cost: 0.012
      }
    })

    // 模拟跨 chunk 半行切分
    const full = `${line1}\n${line2}\n${line3}\n${line4}\n${line5}\n`
    const mid = Math.floor(full.length / 2)
    expect(parser.feedStdout(full.slice(0, mid))).toBe(true)
    expect(parser.feedStdout(full.slice(mid))).toBe(true)
    parser.flush()

    const snap = parser.getSnapshot(false)
    expect(snap.steps).toHaveLength(2)
    expect(snap.steps[0]).toMatchObject({
      kind: 'read',
      label: '查阅文件',
      target: 'wiki/concepts/RAG.md',
      status: 'completed',
      durationMs: 250
    })
    expect(snap.steps[1]).toMatchObject({
      kind: 'command',
      label: '执行辅助检查',
      target: '统计目录文件'
    })
    expect(snap.reportMarkdown).toContain('# 语义体检报告')
    expect(snap.summary).toContain('语义体检报告')
    expect(snap.usage).toEqual({
      inputTokens: 1200,
      outputTokens: 350,
      cacheReadTokens: 400,
      cost: 0.012
    })
    expect(snap.errorMessage).toBeUndefined()
  })

  it('handles retry, error events and non-JSON stderr fallback cleanly', () => {
    const vaultRoot = makeTempDir()
    const parser = new OpenCodeJsonStreamParser(vaultRoot)

    parser.feedStdout(JSON.stringify({ type: 'retry', attempt: 2 }) + '\n')
    expect(parser.getSnapshot(false).activeStepText).toContain('第 2 次')

    parser.feedStdout(
      JSON.stringify({ type: 'error', error: { message: '401 Unauthorized: invalid api key' } }) + '\n'
    )
    const errSnap = parser.getSnapshot(true)
    expect(errSnap.errorMessage).toContain('服务商鉴权失败')

    const parser2 = new OpenCodeJsonStreamParser(vaultRoot)
    parser2.feedStderr('\u001b[31mNetwork timeout occurred\u001b[0m\n')
    expect(parser2.getSnapshot(true).errorMessage).toContain('网络连接超时')
  })

  it('captures before/after vault snapshots and skips raw/ and .git/', () => {
    const vault = makeTempDir()
    fs.mkdirSync(path.join(vault, 'wiki/concepts'), { recursive: true })
    fs.mkdirSync(path.join(vault, 'raw'), { recursive: true })
    fs.mkdirSync(path.join(vault, '.git'), { recursive: true })

    fs.writeFileSync(path.join(vault, 'wiki/concepts/A.md'), '# A\n第一行\n', 'utf-8')
    fs.writeFileSync(path.join(vault, 'wiki/concepts/B.md'), '# B\n待删除\n', 'utf-8')
    fs.writeFileSync(path.join(vault, 'raw/source.md'), '# Raw\n原始资料\n', 'utf-8')
    fs.writeFileSync(path.join(vault, '.git/HEAD'), 'ref: refs/heads/main\n', 'utf-8')

    const before = captureVaultTextSnapshot(vault)
    expect(before.has('wiki/concepts/A.md')).toBe(true)
    expect(before.has('raw/source.md')).toBe(false)
    expect(before.has('.git/HEAD')).toBe(false)

    // 模拟任务改动
    fs.writeFileSync(path.join(vault, 'wiki/concepts/A.md'), '# A\n第一行已更新\n新增第二行\n', 'utf-8')
    fs.rmSync(path.join(vault, 'wiki/concepts/B.md'))
    fs.writeFileSync(path.join(vault, 'wiki/concepts/C.md'), '# C\n全新页面\n', 'utf-8')
    fs.writeFileSync(path.join(vault, 'raw/source.md'), '# Raw\n被修改\n', 'utf-8')

    const changes = diffVaultSnapshots(before, vault)
    expect(changes.map((c) => `${c.kind}:${c.relPath}`)).toEqual([
      'modified:wiki/concepts/A.md',
      'deleted:wiki/concepts/B.md',
      'added:wiki/concepts/C.md'
    ])
    const modA = changes[0]
    expect(modA.additions).toBeGreaterThan(0)
    expect(modA.deletions).toBeGreaterThan(0)
    expect(modA.unifiedDiff).toContain('+第一行已更新')
  })

  it('normalizes legacy plain-text runs by stripping terminal header/footer noise', () => {
    const legacy: OpenCodeRun = {
      id: 'oc-legacy-1',
      startedAt: '2026-12-01T10:00:00.000Z',
      endedAt: '2026-12-01T10:00:05.000Z',
      status: 'success',
      templateId: 'semantic-lint',
      title: '旧版体检记录',
      prompt: 'test',
      command: 'opencode run --standalone',
      exitCode: 0,
      output:
        '$ /app/bin/opencode run --standalone\n[cwd] /Users/demo/vault\n[config] /Users/demo/opencode.json\n\n## 体检结论\n\n一切正常。\n\n[done] exit code 0\n'
    }

    const normalized = normalizeLegacyRun(legacy)
    expect(normalized.reportMarkdown).toBe('## 体检结论\n\n一切正常。')
    expect(normalized.summary).toBe('体检结论')
    expect(normalized.reportMarkdown).not.toContain('[cwd]')
    expect(normalized.reportMarkdown).not.toContain('exit code')
  })

  it('counts deleted markdown --- lines accurately and buffers chunked stderr / string error events', () => {
    const sampleDiff = [
      '--- wiki/concepts/A.md\t修改前',
      '+++ wiki/concepts/A.md\t修改后',
      '@@ -1,4 +1,2 @@',
      '----',
      '-title: A',
      '----',
      ' # A',
      '++++'
    ].join('\n')
    const counts = countDiffChanges(sampleDiff)
    expect(counts.deletions).toBe(3)
    expect(counts.additions).toBe(1)

    const vault = makeTempDir()
    const parser = new OpenCodeJsonStreamParser(vault)
    // Split stderr error keyword across two chunks
    parser.feedStderr('401 Unauth')
    parser.feedStderr('orized: bad key\n')
    parser.flush()
    expect(parser.getSnapshot(true).errorMessage).toContain('服务商鉴权失败')

    // String error event + incremental same-partId text merging
    const parser2 = new OpenCodeJsonStreamParser(vault)
    parser2.feedStdout(JSON.stringify({ type: 'text', part: { id: 'p1', text: '第一半' } }) + '\n')
    parser2.feedStdout(JSON.stringify({ type: 'text', part: { id: 'p1', text: '第二半' } }) + '\n')
    parser2.feedStdout(JSON.stringify({ type: 'error', error: 'rate limit exceeded' }) + '\n')
    const snap2 = parser2.getSnapshot(true)
    expect(snap2.reportMarkdown).toBe('第一半第二半')
    expect(snap2.errorMessage).toContain('频率或额度限制')
  })

  it('parses structured proposal markers, strips comments cleanly, falls back gracefully, and builds guarded execute prompts', () => {
    const raw = [
      '简短说明文本。',
      '',
      '```html',
      '<!-- opencode-proposal: {"summary":"共发现 2 处冲突，涉及 3 个页面","items":[{"id":"1","title":"修正 RAG 日期","pages":["wiki/concepts/RAG.md"],"reason":"与新论文矛盾","action":"更新为 2025 年口径"},{"id":"2","title":"合并同义页","pages":["wiki/entities/LLM.md","wiki/entities/大语言模型.md"],"reason":"内容高度重合","action":"合并至 LLM.md 并归档旧页"}],"advisories":[{"title":"缺少评测基准资料","detail":"建议在 raw/ 补充 MTEB 评测文档"}]} -->',
      '```'
    ].join('\n')

    const parsed = parseProposalReport(raw)
    expect(parsed.source).toBe('structured')
    expect(parsed.summary).toBe('共发现 2 处冲突，涉及 3 个页面')
    expect(parsed.items).toHaveLength(2)
    expect(parsed.advisories).toHaveLength(1)
    expect(parsed.cleanMarkdown).toBe('简短说明文本。')
    expect(parsed.cleanMarkdown).not.toContain('opencode-proposal')
    expect(extractReportSummary(raw)).toBe('共发现 2 处冲突，涉及 3 个页面')

    const execPrompt = buildExecutePrompt(
      { title: '语义纠错与矛盾排查', reportMarkdown: raw, output: '' },
      parsed,
      { selectedItemIds: ['1'], extraNotes: '保留历史版本号' }
    )
    expect(execPrompt).toContain('严禁修改、移动或删除 raw/')
    expect(execPrompt).toContain('[1] 修正 RAG 日期')
    expect(execPrompt).toContain('已被用户取消，本次严禁改动')
    expect(execPrompt).toContain('[2] 合并同义页')
    expect(execPrompt).toContain('严禁自行编造写入')
    expect(execPrompt).toContain('保留历史版本号')

    // Fallback mode when no marker exists + truncation guard
    const longFallback = 'A'.repeat(30_000)
    const fb = parseProposalReport(longFallback)
    expect(fb.source).toBe('fallback')
    expect(fb.items).toEqual([])
    const fbPrompt = buildExecutePrompt(
      { title: '自定义检查', reportMarkdown: longFallback, output: '' },
      fb,
      {}
    )
    expect(fbPrompt).toContain('报告过长，已截断尾部')

    const wrapped = wrapReportPrompt('检查所有实体页', { allowCreatePages: true, hasAdvisories: true })
    expect(wrapped).toContain('本阶段严格只读')
    expect(wrapped).toContain('opencode-proposal')
  })

  it('reports an expanded page as modified after it exceeds the display limit', () => {
    const vault = makeTempDir()
    fs.mkdirSync(path.join(vault, 'wiki'))
    const page = path.join(vault, 'wiki/page.md')
    fs.writeFileSync(page, 'original')
    const before = captureVaultTextSnapshot(vault)
    fs.writeFileSync(page, 'x'.repeat(513 * 1024))

    expect(diffVaultSnapshots(before, vault)).toMatchObject([
      { relPath: 'wiki/page.md', kind: 'modified' }
    ])
  })

  it('collects full maintenance snapshot delta without UI file cap', () => {
    const vaultRoot = makeTempDir()
    fs.mkdirSync(path.join(vaultRoot, 'wiki/concepts'), { recursive: true })
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Keep.md'), '# Keep', 'utf-8')
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Edit.md'), '# Old', 'utf-8')
    const before = captureVaultTextSnapshot(vaultRoot)

    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Edit.md'), '# New', 'utf-8')
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Added.md'), '# Added', 'utf-8')

    const delta = collectMaintenanceSnapshotDelta(before, vaultRoot)
    expect(delta.modifiedOrDeleted).toEqual([{ relPath: 'wiki/concepts/Edit.md', content: '# Old' }])
    expect(delta.added).toEqual(['wiki/concepts/Added.md'])
  })

  it('parses and strips structured proposal JSON containing "-->" and nested braces without truncation', () => {
    const raw = [
      '检查完毕。',
      '',
      '```html',
      '<!-- opencode-proposal: {"summary":"发现 1 处锚点问题","items":[{"id":"1","title":"清理旧锚点","pages":["wiki/concepts/RAG.md"],"reason":"检测到残留 <!-- src:raw/old.md --> 注释与 A --> B 箭头","action":"移除 <!-- src:raw/old.md --> 区块并保留 {核心结论}"}],"advisories":[]} -->',
      '```'
    ].join('\n')

    const parsed = parseProposalReport(raw)
    expect(parsed.source).toBe('structured')
    expect(parsed.summary).toBe('发现 1 处锚点问题')
    expect(parsed.items).toHaveLength(1)
    expect(parsed.items[0].reason).toContain('A --> B')
    expect(parsed.items[0].action).toContain('{核心结论}')
    expect(parsed.cleanMarkdown).toBe('检查完毕。')
  })
})

it('does not treat existing large files or files beyond the display cap as rollback deletions', () => {
  const vault = makeTempDir()
  fs.mkdirSync(path.join(vault, 'wiki'))
  fs.mkdirSync(path.join(vault, 'scripts'))
  const large = 'wiki/a-large.md'
  const script = 'scripts/tool.py'
  const late = 'wiki/z-last.md'
  const oldText = 'a'.repeat(513 * 1024)
  for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(vault, 'wiki', 'mid-' + i + '.md'), '')
  fs.writeFileSync(path.join(vault, large), oldText)
  fs.writeFileSync(path.join(vault, late), 'late')
  fs.writeFileSync(path.join(vault, script), 'script')
  const before = captureVaultTextSnapshot(vault)
  const baseline = captureMaintenanceBackupBaseline(vault)
  fs.writeFileSync(path.join(vault, large), 'short')
  fs.writeFileSync(path.join(vault, late), 'changed')
  fs.unlinkSync(path.join(vault, script))
  fs.writeFileSync(path.join(vault, 'wiki/new.md'), 'new')
  const delta = collectMaintenanceSnapshotDelta(before, vault, baseline)
  expect(delta.added).toEqual(['wiki/new.md'])
  expect(Object.fromEntries(delta.modifiedOrDeleted.map((file) => [file.relPath, file.content.toString()])))
    .toEqual({ [large]: oldText, [late]: 'late', [script]: 'script' })
})

it('retains proposal text with a trailing comma after a string and shows malformed blocks', () => {
  const valid = '<!-- opencode-proposal:\n{"summary": "Keep ,} inside the string", "items": [],}\n-->'
  expect(parseProposalReport(valid)).toMatchObject({ source: 'structured', summary: 'Keep ,} inside the string' })
  const malformed = '<!-- opencode-proposal:\n{"summary": invalid}\n-->'
  expect(parseProposalReport(malformed)).toMatchObject({ source: 'fallback' })
  expect(parseProposalReport(malformed).cleanMarkdown).toContain(malformed)
  expect(extractReportSummary(malformed)).toBe('')
})

it('uses localized JSON placeholders in wrapReportPrompt and ignores non-md/SKIP_DIRS symlinks in backup baseline', () => {
  const zhPrompt = wrapReportPrompt('检查冲突', { language: 'zh-CN' })
  expect(zhPrompt).toContain('一句话总览')
  const enPrompt = wrapReportPrompt('Check conflicts', { language: 'en' })
  expect(enPrompt).toContain('Brief overview')

  if (process.platform !== 'win32') {
    const vault = makeTempDir()
    const outside = makeTempDir()
    fs.mkdirSync(path.join(vault, 'wiki/assets'), { recursive: true })
    fs.mkdirSync(path.join(vault, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(vault, 'wiki/page.md'), '# Page')
    fs.writeFileSync(path.join(outside, 'diagram.png'), 'png')
    fs.symlinkSync(path.join(outside, 'diagram.png'), path.join(vault, 'wiki/assets/diagram.png'))
    fs.symlinkSync(outside, path.join(vault, 'scripts/node_modules'))
    const baseline = captureMaintenanceBackupBaseline(vault)
    expect(Array.from(baseline.keys())).toEqual(['wiki/page.md'])
  }
})
