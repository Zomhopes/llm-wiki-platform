import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const force = process.argv.includes('--force')

function parseTargetArg() {
  const idx = process.argv.indexOf('--target')
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim().toLowerCase()
  }
  const inline = process.argv.find((a) => a.startsWith('--target='))
  if (inline) {
    return inline.slice('--target='.length).trim().toLowerCase()
  }
  return `${process.platform}-${process.arch}`
}

const TARGET_SPECS = {
  'darwin-arm64': {
    platform: 'darwin',
    arch: 'arm64',
    binName: 'opencode',
    outPath: path.join(repoRoot, 'resources', 'bin', 'darwin-arm64', 'opencode'),
    matchAsset: (assets) =>
      assets.find((a) => {
        const n = String(a?.name ?? '').toLowerCase()
        return n.includes('darwin') && n.includes('arm64') && (n.endsWith('.tar.gz') || n.endsWith('.zip'))
      })
  },
  'win32-x64': {
    platform: 'win32',
    arch: 'x64',
    binName: 'opencode.exe',
    outPath: path.join(repoRoot, 'resources', 'bin', 'win32-x64', 'opencode.exe'),
    matchAsset: (assets) => {
      const candidates = assets.filter((a) => {
        const n = String(a?.name ?? '').toLowerCase()
        return (n.includes('windows') || n.includes('win32')) && n.includes('x64') && (n.endsWith('.zip') || n.endsWith('.tar.gz'))
      })
      return (
        candidates.find((a) => !String(a?.name ?? '').toLowerCase().includes('baseline')) ??
        candidates[0]
      )
    }
  }
}

const targetKey = parseTargetArg()
const spec = TARGET_SPECS[targetKey]
if (!spec) {
  console.error(`[fetch-opencode] Unsupported target "${targetKey}". Supported: ${Object.keys(TARGET_SPECS).join(', ')}`)
  process.exit(1)
}

const targetBin = spec.outPath
const isNativeTarget = spec.platform === process.platform && spec.arch === process.arch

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
          const nextHeaders = new URL(nextUrl).origin === u.origin
            ? headers
            : Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== 'authorization'))
          httpsGet(nextUrl, nextHeaders, redirectsLeft - 1).then(resolve, reject)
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
    } else if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) {
      return full
    }
  }
  return null
}

function extractArchive(archivePath, destDir) {
  if (archivePath.endsWith('.zip')) {
    if (process.platform === 'win32') {
      execFileSync('tar', ['-xf', archivePath, '-C', destDir])
    } else {
      execFileSync('unzip', ['-q', archivePath, '-d', destDir])
    }
  } else {
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir])
  }
}

function verifyBinary(binPath) {
  const stat = fs.statSync(binPath)
  if (stat.size < 1024 * 1024) {
    throw new Error(`Downloaded binary looks too small (${stat.size} bytes)`)
  }
  if (spec.platform === 'win32') {
    const fd = fs.openSync(binPath, 'r')
    try {
      const header = Buffer.alloc(2)
      fs.readSync(fd, header, 0, 2, 0)
      if (header[0] !== 0x4d || header[1] !== 0x5a) {
        throw new Error('Windows binary missing PE MZ header')
      }
    } finally {
      fs.closeSync(fd)
    }
  }
  if (!isNativeTarget) {
    return `${targetKey} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`
  }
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
    console.log(`[fetch-opencode] Already exists at ${path.relative(repoRoot, targetBin)} (pass --force to overwrite)`)
    try {
      const info = verifyBinary(targetBin)
      console.log(`[fetch-opencode] Verified: ${info}`)
    } catch {
      console.log('[fetch-opencode] Existing binary check failed; pass --force to replace.')
    }
    return
  }

  console.log(`[fetch-opencode] Querying latest anomalyco/opencode release for ${targetKey}...`)
  const release = await fetchReleaseJson()
  const assets = Array.isArray(release.assets) ? release.assets : []
  const asset = spec.matchAsset(assets)
  if (!asset?.browser_download_url) {
    throw new Error(`Could not find a ${targetKey} release asset in anomalyco/opencode`)
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-opencode-'))
  const stage = `${targetBin}.staging.${process.pid}`
  try {
    const urlPath = new URL(asset.browser_download_url).pathname.toLowerCase()
    const archivePath = path.join(tmpDir, urlPath.endsWith('.zip') ? 'opencode.zip' : 'opencode.tar.gz')
    console.log(`[fetch-opencode] Downloading ${release.tag_name ?? 'latest'} (${asset.name})...`)
    await downloadToFile(asset.browser_download_url, archivePath)
    extractArchive(archivePath, tmpDir)

    const found = findExecutableNamed(tmpDir, spec.binName)
    if (!found) {
      throw new Error(`Extracted archive did not contain ${spec.binName}`)
    }

    fs.mkdirSync(path.dirname(targetBin), { recursive: true })
    fs.copyFileSync(found, stage)
    if (process.platform !== 'win32') {
      fs.chmodSync(stage, 0o755)
    }
    const info = verifyBinary(stage)
    fs.renameSync(stage, targetBin)
    console.log(`[fetch-opencode] Installed ${spec.binName} (${info}) -> ${path.relative(repoRoot, targetBin)}`)
  } finally {
    fs.rmSync(stage, { force: true })
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('[fetch-opencode] Failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
