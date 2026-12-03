import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const targetBin = path.join(repoRoot, 'resources', 'bin', 'opencode')
const force = process.argv.includes('--force')

const RELEASE_API_URL = 'https://api.github.com/repos/anomalyco/opencode/releases/latest'

function isAllowedAssetUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    if (host === 'github.com') {
      return u.pathname.startsWith('/anomalyco/opencode/releases/download/')
    }
    return (
      host === 'objects.githubusercontent.com' ||
      host === 'release-assets.githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    )
  } catch {
    return false
  }
}

function httpsGet(urlStr, headers = {}, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr)
    if (u.protocol !== 'https:') {
      reject(new Error(`Refusing non-HTTPS URL: ${u.protocol}`))
      return
    }
    const req = https.get(
      u,
      {
        headers: {
          'User-Agent': 'llm-wiki-platform-fetch-opencode',
          ...headers
        }
      },
      (res) => {
        const code = res.statusCode ?? 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume()
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects'))
            return
          }
          const nextUrl = new URL(res.headers.location, u).toString()
          if (!isAllowedAssetUrl(nextUrl) && nextUrl !== RELEASE_API_URL) {
            reject(new Error(`Redirected to untrusted host: ${new URL(nextUrl).hostname}`))
            return
          }
          httpsGet(nextUrl, headers, redirectsLeft - 1).then(resolve, reject)
          return
        }
        resolve(res)
      }
    )
    req.setTimeout(60_000, () => {
      req.destroy(new Error('Request timed out'))
    })
    req.on('error', reject)
  })
}

async function fetchReleaseJson() {
  const headers = { Accept: 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const res = await httpsGet(RELEASE_API_URL, headers)
  const chunks = []
  for await (const chunk of res) chunks.push(chunk)
  const body = Buffer.concat(chunks).toString('utf-8')
  if (res.statusCode !== 200) {
    throw new Error(`GitHub API HTTP ${res.statusCode}: ${body.slice(0, 200)}`)
  }
  return JSON.parse(body)
}

async function downloadToFile(urlStr, dest) {
  if (!isAllowedAssetUrl(urlStr)) {
    throw new Error(`Untrusted asset URL: ${urlStr}`)
  }
  const res = await httpsGet(urlStr)
  if (res.statusCode !== 200) {
    res.resume()
    throw new Error(`Asset download failed: HTTP ${res.statusCode}`)
  }
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest)
    res.on('error', reject)
    out.on('error', reject)
    out.on('finish', () => out.close(resolve))
    res.pipe(out)
  })
}

function findExecutableNamed(dir, filename) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const hit = findExecutableNamed(full, filename)
      if (hit) return hit
    } else if (entry.isFile() && entry.name === filename) {
      return full
    }
  }
  return null
}

function checkVersionIsolated(binPath) {
  const probeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-ver-'))
  try {
    return execFileSync(binPath, ['--version'], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        HOME: probeHome,
        XDG_DATA_HOME: path.join(probeHome, '.local', 'share'),
        XDG_CONFIG_HOME: path.join(probeHome, '.config')
      }
    }).trim()
  } finally {
    fs.rmSync(probeHome, { recursive: true, force: true })
  }
}

async function main() {
  if (fs.existsSync(targetBin) && !force) {
    console.log(`[fetch-opencode] Already exists at ${targetBin} (pass --force to overwrite)`)
    try {
      const ver = checkVersionIsolated(targetBin)
      console.log(`[fetch-opencode] Existing version: ${ver}`)
    } catch {
      console.log('[fetch-opencode] Existing binary version check failed; pass --force to replace.')
    }
    return
  }

  console.log('[fetch-opencode] Querying latest anomalyco/opencode release...')
  const release = await fetchReleaseJson()
  const assets = Array.isArray(release.assets) ? release.assets : []
  const asset = assets.find((a) => {
    const n = String(a?.name ?? '').toLowerCase()
    return n.includes('darwin') && n.includes('arm64') && (n.endsWith('.tar.gz') || n.endsWith('.zip'))
  })
  if (!asset?.browser_download_url) {
    throw new Error('Could not find a darwin-arm64 release asset in anomalyco/opencode')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-opencode-'))
  try {
    const urlPath = new URL(asset.browser_download_url).pathname.toLowerCase()
    const archivePath = path.join(tmpDir, urlPath.endsWith('.zip') ? 'opencode.zip' : 'opencode.tar.gz')
    console.log(`[fetch-opencode] Downloading ${release.tag_name ?? 'latest'} (${asset.name})...`)
    await downloadToFile(asset.browser_download_url, archivePath)

    if (archivePath.endsWith('.zip')) {
      execFileSync('unzip', ['-q', archivePath, '-d', tmpDir])
    } else {
      execFileSync('tar', ['-xzf', archivePath, '-C', tmpDir])
    }

    const found = findExecutableNamed(tmpDir, 'opencode')
    if (!found) {
      throw new Error('Extracted archive did not contain an opencode binary')
    }

    fs.mkdirSync(path.dirname(targetBin), { recursive: true })
    const stage = `${targetBin}.staging.${process.pid}`
    fs.copyFileSync(found, stage)
    fs.chmodSync(stage, 0o755)
    const ver = checkVersionIsolated(stage)
    fs.renameSync(stage, targetBin)
    console.log(`[fetch-opencode] Installed opencode (${ver}) -> ${path.relative(repoRoot, targetBin)}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('[fetch-opencode] Failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
