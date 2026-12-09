import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const projectRoot = path.resolve(__dirname, '..')

describe('Electron main & preload CJS bundle smoke check', () => {
  it('loads all external CommonJS require() dependencies without ERR_PACKAGE_PATH_NOT_EXPORTED or ERR_REQUIRE_ESM', () => {
    const bundlePaths = [
      path.join(projectRoot, 'out', 'main', 'index.js'),
      path.join(projectRoot, 'out', 'main', 'wiki-worker.js'),
      path.join(projectRoot, 'out', 'preload', 'index.js')
    ]

    for (const bundlePath of bundlePaths) {
      if (!fs.existsSync(bundlePath)) continue
      const code = fs.readFileSync(bundlePath, 'utf-8')
      const reqs = Array.from(
        new Set(Array.from(code.matchAll(/require\(["']([^"']+)["']\)/g)).map((m) => m[1]))
      ).filter((spec) => spec !== 'electron' && !spec.startsWith('node:') && !spec.startsWith('.'))

      const req = createRequire(bundlePath)
      for (const spec of reqs) {
        expect(() => req(spec), `CJS require("${spec}") failed from ${path.basename(bundlePath)}`).not.toThrow()
      }
    }
  })
})
