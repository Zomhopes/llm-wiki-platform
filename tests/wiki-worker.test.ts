import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invalidateVaultBm25Cache, searchVaultBM25 } from '../src/main/services/wiki-engine'
import { WikiWorkerClient } from '../src/main/services/wiki-worker-client'

const workerPath = path.resolve(__dirname, '../out/main/wiki-worker.js')
const quasarPage = 'wiki/concepts/Quasar.md'

describe('WikiWorkerClient', () => {
  let vaultRoot: string
  let client: WikiWorkerClient

  beforeEach(() => {
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-worker-'))
    fs.mkdirSync(path.join(vaultRoot, 'wiki/concepts'), { recursive: true })
    fs.writeFileSync(path.join(vaultRoot, quasarPage), 'Quasar quasar quasar emits radio signals.')
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Field notes.md'), 'Observed a quasar.')
    fs.writeFileSync(path.join(vaultRoot, 'wiki/concepts/Nebula.md'), 'A cloud of dust and gas.')
    client = new WikiWorkerClient({ workerPath })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await client.dispose()
    fs.rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('ranks matching pages and honors the hit limit', async () => {
    const hits = await client.searchBM25(vaultRoot, 'quasar')
    expect(hits.map((hit) => hit.relPath)).toEqual([quasarPage, 'wiki/concepts/Field notes.md'])
    expect(hits[0].score).toBeGreaterThan(hits[1].score)
    await expect(client.searchBM25(vaultRoot, 'quasar', 1)).resolves.toEqual(hits.slice(0, 1))
  })

  it('refreshes an edited page after vault invalidation', async () => {
    await expect(client.searchBM25(vaultRoot, 'pulsar')).resolves.toEqual([])
    fs.writeFileSync(path.join(vaultRoot, quasarPage), 'A pulsar emits periodic radio signals.')
    await expect(client.searchBM25(vaultRoot, 'pulsar')).resolves.toEqual([])
    client.invalidateCache(vaultRoot)
    const hits = await client.searchBM25(vaultRoot, 'pulsar')
    expect(hits.map((hit) => hit.relPath)).toEqual([quasarPage])
  })

  it('returns a health report in the requested language', async () => {
    const report = await client.runHealthCheck(vaultRoot, [], 'en')
    expect(report.wikiTotal).toBe(3)
    expect(report.activeCount).toBe(3)
    expect(report.issues).toContainEqual({
      kind: 'fm_missing',
      relPath: quasarPage,
      message: 'Missing YAML frontmatter'
    })
    const chinese = await client.runHealthCheck(vaultRoot, [], 'zh-CN')
    expect(chinese.issues).toContainEqual({
      kind: 'fm_missing',
      relPath: quasarPage,
      message: '缺少 YAML frontmatter'
    })
  })

  it('correlates concurrent search and health responses', async () => {
    const [quasars, report, nebulae] = await Promise.all([
      client.searchBM25(vaultRoot, 'quasar', 1),
      client.runHealthCheck(vaultRoot),
      client.searchBM25(vaultRoot, 'nebula', 1)
    ])
    expect(quasars[0].relPath).toBe(quasarPage)
    expect(report.wikiTotal).toBe(3)
    expect(nebulae[0].relPath).toBe('wiki/concepts/Nebula.md')
  })

  it('propagates a bad-input error and continues serving requests', async () => {
    await expect(client.searchBM25(vaultRoot, null as unknown as string)).rejects.toThrow(/normalize/)
    await expect(client.searchBM25(path.join(vaultRoot, 'missing'), 'quasar')).resolves.toEqual([])
    const hits = await client.searchBM25(vaultRoot, 'quasar', 1)
    expect(hits[0].relPath).toBe(quasarPage)
  })

  it('rejects pending work on dispose and respawns on the next request', async () => {
    const pending = expect(client.searchBM25(vaultRoot, 'quasar')).rejects.toThrow('Wiki worker disposed')
    await client.dispose()
    await pending
    await client.dispose()
    const hits = await client.searchBM25(vaultRoot, 'quasar', 1)
    expect(hits[0].relPath).toBe(quasarPage)
  })

  it('skips directory walks and file stats until the cache expires or is invalidated', () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const initial = searchVaultBM25(vaultRoot, 'quasar')
    const readdir = vi.spyOn(fs, 'readdirSync')
    const stat = vi.spyOn(fs, 'statSync')

    clock.mockReturnValue(now + 29_999)
    expect(searchVaultBM25(vaultRoot, 'quasar')).toEqual(initial)
    expect(readdir).not.toHaveBeenCalled()
    expect(stat).not.toHaveBeenCalled()

    clock.mockReturnValue(now + 30_000)
    expect(searchVaultBM25(vaultRoot, 'quasar')).toEqual(initial)
    expect(readdir).toHaveBeenCalled()
    expect(stat).toHaveBeenCalledTimes(3)

    readdir.mockClear()
    stat.mockClear()
    invalidateVaultBm25Cache()
    expect(searchVaultBM25(vaultRoot, 'quasar')).toEqual(initial)
    expect(readdir).toHaveBeenCalled()
    expect(stat).toHaveBeenCalledTimes(3)
  })
})
