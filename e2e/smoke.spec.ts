import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { marked } from 'marked'
import type { AppSettings } from '../src/shared/types'

test('renders the dashboard and saves a wiki edit through the editor modes', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-wiki-e2e-'))
  const tempUserDataDir = path.join(tempRoot, 'user-data')
  const tempVaultDir = path.join(tempRoot, 'vault')
  const pageRelPath = 'wiki/concepts/smoke-test.md'
  const pagePath = path.join(tempVaultDir, pageRelPath)
  const marker = 'E2E_ROUNDTRIP_MARKER'
  const codeSample = '![[sample.png]]'
  let electronApp: ElectronApplication | undefined

  try {
    fs.mkdirSync(tempUserDataDir)
    fs.mkdirSync(path.join(tempVaultDir, 'raw'), { recursive: true })
    fs.mkdirSync(path.dirname(pagePath), { recursive: true })
    fs.writeFileSync(pagePath, [
      '---', 'title: Smoke Test', 'tags: [test]', '---', '',
      '# Smoke Test', '', 'Follow [[Target]] for details.', '',
      `    ${codeSample}`, ''
    ].join('\n'))
    fs.writeFileSync(path.join(tempVaultDir, 'index.md'), '# 知识库索引\n')
    fs.writeFileSync(path.join(tempVaultDir, 'log.md'), '# 变更日志\n\n---\n')
    fs.writeFileSync(path.join(tempVaultDir, 'schema.md'), '# Schema\n')

    const workspaceId = 'smoke-test'
    const timestamp = new Date().toISOString()
    const settings: AppSettings = {
      language: 'zh-CN',
      theme: 'light',
      syncMode: 'queue',
      closeToTray: false,
      launchAtLogin: false,
      rawDebounceMs: 5000,
      ignoredRawDirs: [],
      opencodeSourcePath: '',
      activeWorkspaceId: workspaceId,
      workspaces: [{
        id: workspaceId,
        name: 'Smoke Test Vault',
        path: tempVaultDir,
        createdAt: timestamp,
        lastOpenedAt: timestamp,
        exists: true
      }],
      enableNotifications: false,
      defaultStartupTab: 'dashboard',
      lastActiveTab: 'dashboard',
      syncOverflowThreshold: 20,
      externalEditor: 'obsidian',
      defaultEditorMode: 'crepe',
      maxSnapshots: 50
    }
    fs.writeFileSync(path.join(tempUserDataDir, 'settings.json'), JSON.stringify(settings))

    const env = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    delete env.LLMWIKI_DEFAULT_VAULT
    env.NODE_ENV = 'production'
    electronApp = await electron.launch({
      args: [path.resolve('out/main/index.js'), `--user-data-dir=${tempUserDataDir}`],
      env
    })
    const page = await electronApp.firstWindow()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })

    const actualUserData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    expect(fs.realpathSync(actualUserData)).toBe(fs.realpathSync(tempUserDataDir))
    const navigation = page.getByRole('navigation')
    await expect(navigation.getByRole('button', { name: '运维总览', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '知识库结构分布', exact: true })).toBeVisible()
    await expect(page.getByText('总计 1 页', { exact: true })).toBeVisible()

    await navigation.getByRole('button', { name: '知识编辑器', exact: true }).click()
    await page.getByRole('button', { name: 'smoke-test concepts', exact: true }).click()
    await expect(page.getByText(pageRelPath, { exact: true })).toBeVisible()
    const richEditor = page.locator('.ProseMirror')
    await expect(richEditor).toBeVisible()
    await expect(richEditor).toContainText('Follow [[Target]] for details.')

    await page.getByRole('button', { name: '源码模式', exact: true }).click()
    const sourceEditor = page.locator('.cm-content')
    await expect(sourceEditor).toBeVisible()
    await expect(sourceEditor).toContainText('title: Smoke Test')
    await sourceEditor.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
    await page.keyboard.insertText(`\n\n${marker}\n`)
    await expect(sourceEditor).toContainText(marker)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByText(`已保存 ${pageRelPath}`, { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Crepe 视图', exact: true }).click()
    await expect(richEditor).toBeVisible()
    await expect(richEditor).toContainText(marker)

    const saved = fs.readFileSync(pagePath, 'utf-8')
    expect(saved).toMatch(/^---\ntitle: Smoke Test\ntags: \[test\]\n---\n/)
    expect(saved).toContain('[[Target]]')
    expect(saved.trimEnd().endsWith(marker)).toBe(true)
    expect(marked.lexer(saved)).toContainEqual(expect.objectContaining({ type: 'code', text: codeSample }))
    expect(saved).not.toContain('wiki-asset://')
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    expect(await page.pageErrors()).toEqual([])
    expect((await page.consoleMessages()).filter((message) => message.type() === 'error').map((message) => message.text())).toEqual([])
  } finally {
    const killTimer = setTimeout(() => electronApp?.process().kill('SIGKILL'), 5000).unref()
    try {
      await electronApp?.close()
    } finally {
      clearTimeout(killTimer)
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }
})
