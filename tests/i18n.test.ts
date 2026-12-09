import { wrapReportPrompt } from '../src/shared/opencode-proposal'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_LANGUAGE,
  enMessages,
  getBuiltinTaskMeta,
  getCategoryLabel,
  getIntlLocale,
  normalizeLanguage,
  translate,
  zhCNMessages,
  type TranslationKey
} from '../src/shared/i18n'
import { getMainLanguage, setMainLanguage } from '../src/main/services/main-i18n'
import { OpenCodeManager } from '../src/main/services/opencode-manager'
import { assertMaintenanceWritable, restoreSnapshot } from '../src/main/services/safety'
import { loadSettings, renameWorkspace, resetAppPreferences, saveSettings } from '../src/main/services/workspace'
import { getOverviewStats, readWikiPage, runWikiHealthCheck } from '../src/main/services/wiki-engine'
import { OpenCodeJsonStreamParser, formatFriendlyError } from '../src/main/services/opencode-stream-parser'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-i18n-'))
  tempDirs.push(dir)
  return dir
}

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{(\w+)\}/g) ?? []
  return Array.from(new Set(matches)).sort()
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('i18n dictionaries & helpers', () => {
  it('keeps zh-CN and en dictionaries 100% aligned in keys, non-empty values, and placeholders', () => {
    const zhKeys = Object.keys(zhCNMessages).sort()
    const enKeys = Object.keys(enMessages).sort()
    expect(enKeys).toEqual(zhKeys)

    for (const key of zhKeys as TranslationKey[]) {
      const zhVal = zhCNMessages[key]
      const enVal = enMessages[key]
      expect(zhVal.trim().length, `empty zh-CN value for ${key}`).toBeGreaterThan(0)
      expect(enVal.trim().length, `empty en value for ${key}`).toBeGreaterThan(0)
      expect(
        extractPlaceholders(enVal),
        `placeholder mismatch for ${key}`
      ).toEqual(extractPlaceholders(zhVal))
    }
  })

  it('interpolates parameters, normalizes languages, and resolves metadata', () => {
    expect(DEFAULT_LANGUAGE).toBe('zh-CN')
    expect(normalizeLanguage('en')).toBe('en')
    expect(normalizeLanguage('zh-CN')).toBe('zh-CN')
    expect(normalizeLanguage('fr')).toBe('zh-CN')
    expect(normalizeLanguage(undefined)).toBe('zh-CN')

    expect(getIntlLocale('zh-CN')).toBe('zh-CN')
    expect(getIntlLocale('en')).toBe('en-US')

    expect(translate('en', 'app.toast.wsCreated', { name: 'MyWiki' })).toBe(
      'Created new workspace scaffold: MyWiki'
    )
    expect(getCategoryLabel('en', 'concepts')).toBe('Concepts (concepts/)')
    expect(getBuiltinTaskMeta('en', 'semantic-audit')?.name).toBe('Semantic Audit & Contradictions')
  })
})

describe('settings persistence & main services localization', () => {
  it('defaults legacy settings without language to zh-CN, persists en, and resets to zh-CN', () => {
    const stateDir = makeTempDir()
    fs.writeFileSync(
      path.join(stateDir, 'settings.json'),
      JSON.stringify({ theme: 'dark', workspaces: [] }),
      'utf-8'
    )

    const initial = loadSettings(stateDir, '/tmp/opencode-dev')
    expect(initial.language).toBe('zh-CN')

    saveSettings(stateDir, { ...initial, language: 'en' })
    const reloaded = loadSettings(stateDir, '/tmp/opencode-dev')
    expect(reloaded.language).toBe('en')

    const reset = resetAppPreferences(stateDir, reloaded, '/tmp/opencode-dev')
    expect(reset.language).toBe('zh-CN')
  })

  it('contains no hardcoded CJK text in main service Error arguments', () => {
    const directory = path.resolve(__dirname, '../src/main/services')
    const violations: string[] = []
    for (const name of fs.readdirSync(directory).filter((name) => name.endsWith('.ts'))) {
      const source = ts.createSourceFile(
        name, fs.readFileSync(path.join(directory, name), 'utf-8'), ts.ScriptTarget.Latest
      )
      function visit(node: ts.Node): void {
        if (
          ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Error' &&
          node.arguments?.some((arg) => /[\u4e00-\u9fff]/.test(arg.getText(source)))
        ) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
          violations.push(`${name}:${line + 1}`)
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    expect(violations).toEqual([])
  })

  it('localizes service errors in English and honors the OpenCode instance language', () => {
    const stateDir = makeTempDir()
    const vaultDir = makeTempDir()
    const settings = loadSettings(stateDir, '')
    const manager = new OpenCodeManager(stateDir, '', () => {})
    expect(getMainLanguage()).toBe('zh-CN')
    try {
      setMainLanguage('en')
      expect(getMainLanguage()).toBe('en')
      expect(() => manager.deleteCustomTask('semantic-audit')).toThrow(/不可删除/)
      manager.setLanguage('en')
      const cases = [
        [() => assertMaintenanceWritable(vaultDir, '../outside.md'), 'Permission denied. The path is outside the vault root (../outside.md).'],
        [() => restoreSnapshot(stateDir, 'vault', vaultDir, '..'), 'Invalid snapshot ID: ..'],
        [() => renameWorkspace(stateDir, settings, 'vault', ' '), 'Enter a workspace name.'],
        [() => readWikiPage(vaultDir, 'wiki/missing.md'), 'Wiki page not found: wiki/missing.md'],
        [() => manager.deleteCustomTask('semantic-audit'), 'Built-in tasks cannot be deleted.']
      ] as const
      for (const [operation, expected] of cases) {
        expect(operation).toThrow(expect.objectContaining({
          message: expect.stringMatching(/^(?!.*[\u4e00-\u9fff]).*[A-Za-z].*$/)
        }))
        expect(operation).toThrow(new Error(expected))
      }
    } finally {
      setMainLanguage('zh-CN')
    }
  })

  it('produces English diagnostics for health check, overview, and OpenCode stream parser', async () => {
    const stateDir = makeTempDir()
    const vaultDir = makeTempDir()
    fs.mkdirSync(path.join(vaultDir, 'wiki', 'concepts'), { recursive: true })
    fs.mkdirSync(path.join(vaultDir, 'raw'), { recursive: true })
    fs.writeFileSync(path.join(vaultDir, 'wiki', 'concepts', 'Alpha.md'), 'Short body without frontmatter', 'utf-8')

    const health = runWikiHealthCheck(vaultDir, [], 'en')
    expect(health.issues.some((i) => i.message === 'Missing YAML frontmatter')).toBe(true)
    expect(health.blindSpots.some((b) => b.detail.includes('has only'))).toBe(true)

    const overview = await getOverviewStats(
      stateDir,
      {
        id: 'ws-test',
        name: 'Test Vault',
        path: vaultDir,
        createdAt: new Date().toISOString(),
        lastOpenedAt: new Date().toISOString(),
        exists: true
      },
      { totalMarkdown: 0, ingested: 0, uningested: 0, modified: 0 },
      'en'
    )
    expect(overview.categories.find((c) => c.key === 'concepts')?.label).toBe('Concepts (concepts/)')
    expect(overview.categories.find((c) => c.key === 'sources')?.subLabel).toContain('Root 0')

    const parser = new OpenCodeJsonStreamParser(vaultDir, 'en')
    parser.feedStdout(
      JSON.stringify({
        type: 'tool_use',
        part: {
          id: 'p1',
          tool: 'read',
          state: { status: 'completed', input: { filePath: path.join(vaultDir, 'index.md') } }
        }
      }) + '\n'
    )
    const snap = parser.getSnapshot()
    expect(snap.steps[0]?.label).toBe('Read file')
    expect(formatFriendlyError('401 Unauthorized', 'en')).toContain('Provider authentication failed')
  })
})

it('builds English shortcut prompts and stderr fallback messages', () => {
  const prompt = wrapReportPrompt(translate('en', 'prompts.refinePage', { path: 'wiki/topic.md' }), { language: 'en' })
  expect(prompt).toContain('wiki/topic.md')
  expect(prompt).toContain('opencode-proposal:')
  expect(prompt).not.toMatch(/\p{Script=Han}/u)
  const parser = new OpenCodeJsonStreamParser(makeTempDir(), 'en')
  parser.feedStderr('network timeout\n')
  expect(parser.getSnapshot(true).errorMessage).toMatch(/Network timeout/i)
})
