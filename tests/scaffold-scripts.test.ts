import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { BROKEN_LINK_DETECTOR_PY } from '../src/main/templates/scaffold'

const python = process.platform === 'win32' ? 'python' : 'python3'

it.skipIf(spawnSync(python, ['--version']).status !== 0)('exempts historical log links and still reports broken page links', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-scaffold-'))
  try {
    fs.mkdirSync(path.join(root, 'scripts'))
    fs.mkdirSync(path.join(root, 'wiki'))
    const script = path.join(root, 'scripts/broken-link-detector.py')
    fs.writeFileSync(script, BROKEN_LINK_DETECTOR_PY)
    fs.writeFileSync(path.join(root, 'log.md'), 'Previously referenced [[Old article]]')
    expect(spawnSync(python, [script], { encoding: 'utf8' }).status).toBe(0)
    fs.writeFileSync(path.join(root, 'wiki/Current.md'), 'References [[Missing article]]')
    const run = spawnSync(python, [script], { encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('Missing article')
    expect(run.stdout).not.toContain('Old article')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
