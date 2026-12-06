import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const winDir = path.join(repoRoot, 'resources', 'bin', 'win32-x64')
const rgDest = path.join(winDir, 'rg.exe')
const gitDestDir = path.join(winDir, 'git')
const force = process.argv.includes('--force')

const ALLOWED_REPOS = [
  '/BurntSushi/ripgrep/releases/download/',
  '/git-for-windows/git/releases/download/'
]

function isAllowedUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    if (host === 'api.github.com') return true
    if (host === 'github.com') {
      return ALLOWED_REPOS.some((prefix) => u.pathname.startsWith(prefix))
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
          'User-Agent': 'llm-wiki-platform-fetch-win-runtime',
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
          if (!isAllowedUrl(nextUrl)) {
            reject(new Error(`Redirected to untrusted URL: ${nextUrl}`))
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
    req.setTimeout(120_000, () => {
      req.destroy(new Error('Request timed out'))
    })
    req.on('error', reject)
  })
}

async function fetchJson(apiUrl) {
  const headers = { Accept: 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const res = await httpsGet(apiUrl, headers)
  const chunks = []
  for await (const chunk of res) chunks.push(chunk)
  const body = Buffer.concat(chunks).toString('utf-8')
  if (res.statusCode !== 200) {
    throw new Error(`GitHub API HTTP ${res.statusCode}: ${body.slice(0, 200)}`)
  }
  return JSON.parse(body)
}

async function downloadToFile(urlStr, dest) {
  if (!isAllowedUrl(urlStr)) {
    throw new Error(`Untrusted asset URL: ${urlStr}`)
  }
  const res = await httpsGet(urlStr)
  if (res.statusCode !== 200) {
    res.resume()
    throw new Error(`Download failed: HTTP ${res.statusCode}`)
  }
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest)
    res.on('error', reject)
    out.on('error', reject)
    out.on('finish', () => out.close(resolve))
    res.pipe(out)
  })
}

function extractZip(zipPath, destDir) {
  if (process.platform === 'win32') {
    execFileSync('tar', ['-xf', zipPath, '-C', destDir])
  } else {
    execFileSync('unzip', ['-q', zipPath, '-d', destDir])
  }
}

function assertPeHeader(filePath) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(2)
    fs.readSync(fd, header, 0, 2, 0)
    if (header[0] !== 0x4d || header[1] !== 0x5a) {
      throw new Error(`Not a valid Windows PE binary: ${filePath}`)
    }
  } finally {
    fs.closeSync(fd)
  }
}

function findFileNamed(dir, filename) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const hit = findFileNamed(full, filename)
      if (hit) return hit
    } else if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) {
      return full
    }
  }
  return null
}

async function ensureRipgrep() {
  if (fs.existsSync(rgDest) && !force) {
    assertPeHeader(rgDest)
    console.log(`[fetch-win-runtime] rg.exe already exists (${(fs.statSync(rgDest).size / (1024 * 1024)).toFixed(1)} MB)`)
    return
  }

  console.log('[fetch-win-runtime] Querying latest BurntSushi/ripgrep release...')
  const release = await fetchJson('https://api.github.com/repos/BurntSushi/ripgrep/releases/latest')
  const asset = (release.assets ?? []).find((a) => {
    const n = String(a?.name ?? '').toLowerCase()
    return n.includes('x86_64-pc-windows-msvc') && n.endsWith('.zip')
  })
  if (!asset?.browser_download_url) {
    throw new Error('Could not find x86_64-pc-windows-msvc.zip in BurntSushi/ripgrep release')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-rg-'))
  try {
    const zipPath = path.join(tmpDir, 'rg.zip')
    console.log(`[fetch-win-runtime] Downloading ${release.tag_name ?? 'latest'} (${asset.name})...`)
    await downloadToFile(asset.browser_download_url, zipPath)
    extractZip(zipPath, tmpDir)
    const found = findFileNamed(tmpDir, 'rg.exe')
    if (!found) throw new Error('Extracted ripgrep archive did not contain rg.exe')
    assertPeHeader(found)
    fs.mkdirSync(winDir, { recursive: true })
    fs.copyFileSync(found, rgDest)
    console.log(`[fetch-win-runtime] Installed rg.exe -> ${path.relative(repoRoot, rgDest)}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function ensureMinGit() {
  const gitExe = path.join(gitDestDir, 'cmd', 'git.exe')
  const bashExe = path.join(gitDestDir, 'mingw64', 'bin', 'bash.exe')
  if (fs.existsSync(gitExe) && fs.existsSync(bashExe) && !force) {
    assertPeHeader(gitExe)
    assertPeHeader(bashExe)
    console.log(`[fetch-win-runtime] MinGit already exists at ${path.relative(repoRoot, gitDestDir)}`)
    return
  }

  console.log('[fetch-win-runtime] Querying latest git-for-windows/git release (MinGit-busybox-64-bit)...')
  const release = await fetchJson('https://api.github.com/repos/git-for-windows/git/releases/latest')
  const asset = (release.assets ?? []).find((a) => {
    const n = String(a?.name ?? '').toLowerCase()
    return n.startsWith('mingit-') && n.includes('busybox') && n.includes('64-bit') && n.endsWith('.zip')
  })
  if (!asset?.browser_download_url) {
    throw new Error('Could not find MinGit-*-busybox-64-bit.zip in git-for-windows/git release')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-mingit-'))
  const stageDir = `${gitDestDir}.staging.${process.pid}`
  try {
    const zipPath = path.join(tmpDir, 'mingit.zip')
    console.log(`[fetch-win-runtime] Downloading ${release.tag_name ?? 'latest'} (${asset.name})...`)
    await downloadToFile(asset.browser_download_url, zipPath)
    fs.rmSync(stageDir, { recursive: true, force: true })
    fs.mkdirSync(stageDir, { recursive: true })
    extractZip(zipPath, stageDir)

    const stagedGitExe = path.join(stageDir, 'cmd', 'git.exe')
    if (!fs.existsSync(stagedGitExe)) {
      throw new Error('Extracted MinGit archive missing cmd/git.exe')
    }
    assertPeHeader(stagedGitExe)

    // Ensure bash.exe exists for OpenCode's OPENCODE_GIT_BASH_PATH (MinGit-busybox may place sh.exe/busybox.exe under usr/bin or mingw64/bin)
    const stagedBinDir = path.join(stageDir, 'mingw64', 'bin')
    fs.mkdirSync(stagedBinDir, { recursive: true })
    const stagedBashExe = path.join(stagedBinDir, 'bash.exe')
    if (!fs.existsSync(stagedBashExe)) {
      const shCandidate =
        findFileNamed(stageDir, 'bash.exe') ??
        findFileNamed(stageDir, 'sh.exe') ??
        findFileNamed(stageDir, 'busybox.exe')
      if (!shCandidate) {
        throw new Error('Extracted MinGit-busybox archive missing bash.exe, sh.exe, and busybox.exe')
      }
      fs.copyFileSync(shCandidate, stagedBashExe)
    }
    assertPeHeader(stagedBashExe)

    fs.rmSync(gitDestDir, { recursive: true, force: true })
    fs.renameSync(stageDir, gitDestDir)
    console.log(`[fetch-win-runtime] Installed MinGit (git.exe + bash.exe) -> ${path.relative(repoRoot, gitDestDir)}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(stageDir, { recursive: true, force: true })
  }
}

async function main() {
  fs.mkdirSync(winDir, { recursive: true })

  // 1. OpenCode Windows x64 binary
  const fetchArgs = [path.join(__dirname, 'fetch-opencode.mjs'), '--target', 'win32-x64']
  if (force) fetchArgs.push('--force')
  execFileSync(process.execPath, fetchArgs, { stdio: 'inherit' })

  // 2. Ripgrep Windows x64 binary
  await ensureRipgrep()

  // 3. MinGit-busybox 64-bit (isolated git.exe + bash.exe)
  await ensureMinGit()

  console.log('[fetch-win-runtime] Windows x64 self-contained runtime ready!')
}

main().catch((err) => {
  console.error('[fetch-win-runtime] Failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
