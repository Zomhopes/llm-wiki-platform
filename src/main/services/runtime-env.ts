import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const OPENCODE_BIN_NAME = process.platform === 'win32' ? 'opencode.exe' : 'opencode'

export interface BundledRuntimePaths {
  binDir?: string
  gitCmdDir?: string
  gitMingwBinDir?: string
  gitBashPath?: string
}

let registeredRuntimePaths: BundledRuntimePaths = {}

export function setBundledRuntimePaths(paths: BundledRuntimePaths): void {
  registeredRuntimePaths = { ...paths }
}

export function getBundledRuntimePaths(): BundledRuntimePaths {
  return registeredRuntimePaths
}

export function resolveBundledOpenCodeBin(
  isPackaged: boolean,
  projectRoot: string,
  resourcesPath: string = process.resourcesPath ?? '',
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const binName = platform === 'win32' ? 'opencode.exe' : 'opencode'
  if (isPackaged) {
    return path.join(resourcesPath, 'bin', binName)
  }
  const platformScoped = path.join(projectRoot, 'resources', 'bin', `${platform}-${arch}`, binName)
  if (fs.existsSync(platformScoped)) {
    return platformScoped
  }
  return path.join(projectRoot, 'resources', 'bin', binName)
}

export function detectBundledWinRuntime(
  isPackaged: boolean,
  projectRoot: string,
  resourcesPath: string = process.resourcesPath ?? ''
): BundledRuntimePaths {
  const binDir = isPackaged
    ? path.join(resourcesPath, 'bin')
    : path.join(projectRoot, 'resources', 'bin', 'win32-x64')
  const gitRoot = isPackaged
    ? path.join(resourcesPath, 'git')
    : path.join(projectRoot, 'resources', 'bin', 'win32-x64', 'git')
  const gitCmdDir = path.join(gitRoot, 'cmd')
  const gitMingwBinDir = path.join(gitRoot, 'mingw64', 'bin')
  const bashCandidates = [
    path.join(gitMingwBinDir, 'bash.exe'),
    path.join(gitRoot, 'usr', 'bin', 'bash.exe'),
    path.join(gitMingwBinDir, 'sh.exe')
  ]
  const gitBashPath = bashCandidates.find((p) => fs.existsSync(p))

  return {
    binDir: fs.existsSync(binDir) ? binDir : undefined,
    gitCmdDir: fs.existsSync(gitCmdDir) ? gitCmdDir : undefined,
    gitMingwBinDir: fs.existsSync(gitMingwBinDir) ? gitMingwBinDir : undefined,
    gitBashPath
  }
}

export interface BuildAugmentedEnvOptions {
  platform?: NodeJS.Platform
  baseEnv?: NodeJS.ProcessEnv
  homeDir?: string
  runtimePaths?: BundledRuntimePaths
}

/**
 * 构造仅作用于子进程内存的环境变量：
 * - Windows 下优先前置应用安装目录内的 bin（opencode.exe / rg.exe）与精简 MinGit（git.exe / bash.exe），
 *   绝不写入或污染宿主系统的全局环境变量。
 * - 自动按平台分隔符（Windows `;`，POSIX `:`）拼接 PATH，避免切碎 Windows 盘符路径。
 */
export function buildAugmentedEnv(
  extra: Record<string, string | undefined> = {},
  options: BuildAugmentedEnvOptions = {}
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform
  const baseEnv = options.baseEnv ?? process.env
  const home = options.homeDir ?? os.homedir()
  const runtime = options.runtimePaths ?? registeredRuntimePaths
  const isWin = platform === 'win32'
  const delimiter = isWin ? ';' : ':'

  const rawPath =
    (isWin ? baseEnv.PATH ?? baseEnv.Path : baseEnv.PATH) ??
    (isWin ? '' : '/usr/bin:/bin:/usr/sbin:/sbin')

  const bundledPaths = [runtime.binDir, runtime.gitCmdDir, runtime.gitMingwBinDir].filter(
    (p): p is string => Boolean(p)
  )

  const defaultExtraPaths = isWin
    ? [path.win32.join(home, '.bun', 'bin'), path.win32.join(home, '.opencode', 'bin')]
    : [
        path.posix.join(home, '.bun', 'bin'),
        path.posix.join(home, '.opencode', 'bin'),
        path.posix.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin'
      ]

  const existingSegments = rawPath.split(delimiter).filter(Boolean)
  const seen = new Set<string>()
  const mergedSegments: string[] = []
  for (const seg of [...bundledPaths, ...defaultExtraPaths, ...existingSegments]) {
    const key = isWin ? seg.toLowerCase() : seg
    if (!seen.has(key)) {
      seen.add(key)
      mergedSegments.push(seg)
    }
  }

  const out: NodeJS.ProcessEnv = { ...baseEnv }
  if (isWin && 'Path' in out && 'PATH' in out) {
    delete out.Path
  } else if (isWin && 'Path' in out) {
    delete out.Path
  }
  out.PATH = mergedSegments.join(delimiter)

  if (isWin && runtime.gitBashPath && !out.OPENCODE_GIT_BASH_PATH && !extra.OPENCODE_GIT_BASH_PATH) {
    out.OPENCODE_GIT_BASH_PATH = runtime.gitBashPath
  }

  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) {
      delete out[k]
    } else {
      out[k] = v
    }
  }

  return out
}

export function matchOpenCodeReleaseAsset<T extends { name: string; browser_download_url?: string }>(
  assets: T[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): T | undefined {
  if (platform === 'win32') {
    const archToken = arch === 'arm64' ? 'arm64' : 'x64'
    const candidates = assets.filter((a) => {
      const n = a.name.toLowerCase()
      return (
        (n.includes('windows') || n.includes('win32')) &&
        n.includes(archToken) &&
        (n.endsWith('.zip') || n.endsWith('.tar.gz'))
      )
    })
    return candidates.find((a) => !a.name.toLowerCase().includes('baseline')) ?? candidates[0]
  }

  if (platform === 'darwin') {
    const archToken = arch === 'x64' ? 'x64' : 'arm64'
    const candidates = assets.filter((a) => {
      const n = a.name.toLowerCase()
      return n.includes('darwin') && n.includes(archToken) && (n.endsWith('.tar.gz') || n.endsWith('.zip'))
    })
    return candidates.find((a) => !a.name.toLowerCase().includes('baseline')) ?? candidates[0]
  }

  const archToken = arch === 'arm64' ? 'arm64' : 'x64'
  return assets.find((a) => {
    const n = a.name.toLowerCase()
    return n.includes('linux') && n.includes(archToken) && (n.endsWith('.tar.gz') || n.endsWith('.zip'))
  })
}
