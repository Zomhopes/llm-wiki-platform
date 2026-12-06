import { wrapReportPrompt } from '../src/shared/opencode-proposal'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
import { loadSettings, resetAppPreferences, saveSettings } from '../src/main/services/workspace'
import { getOverviewStats, runWikiHealthCheck } from '../src/main/services/wiki-engine'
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
