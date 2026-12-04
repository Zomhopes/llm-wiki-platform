import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const srcPng = path.join(repoRoot, 'build', 'icon.png')
const outIco = path.join(repoRoot, 'build', 'icon.ico')
const SIZES = [16, 32, 48, 64, 128, 256]

function buildIcoBuffer(pngFrames) {
  const count = pngFrames.length
  const headerSize = 6 + count * 16
  let offset = headerSize

  const header = Buffer.alloc(headerSize)
  // ICONDIR: reserved(2)=0, type(2)=1 (ICO), count(2)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  pngFrames.forEach(({ size, data }, idx) => {
    const entryOffset = 6 + idx * 16
    const dim = size >= 256 ? 0 : size
    header.writeUInt8(dim, entryOffset) // width
    header.writeUInt8(dim, entryOffset + 1) // height
    header.writeUInt8(0, entryOffset + 2) // color palette
    header.writeUInt8(0, entryOffset + 3) // reserved
    header.writeUInt16LE(1, entryOffset + 4) // color planes
    header.writeUInt16LE(32, entryOffset + 6) // bits per pixel
    header.writeUInt32LE(data.length, entryOffset + 8) // image size
    header.writeUInt32LE(offset, entryOffset + 12) // image offset
    offset += data.length
  })

  return Buffer.concat([header, ...pngFrames.map((f) => f.data)])
}

function main() {
  if (!fs.existsSync(srcPng)) {
    throw new Error(`Source icon not found: ${srcPng}`)
  }
  if (process.platform !== 'darwin') {
    if (fs.existsSync(outIco)) {
      console.log(`[generate-win-icon] Non-macOS host; keeping existing ${path.relative(repoRoot, outIco)}`)
      return
    }
    throw new Error('sips is only available on macOS; please commit build/icon.ico or generate on macOS.')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-ico-'))
  try {
    const frames = SIZES.map((size) => {
      const resized = path.join(tmpDir, `icon-${size}.png`)
      execFileSync('sips', ['-z', String(size), String(size), srcPng, '--out', resized], {
        stdio: 'ignore'
      })
      return { size, data: fs.readFileSync(resized) }
    })
    const icoBuf = buildIcoBuffer(frames)
    fs.writeFileSync(outIco, icoBuf)
    console.log(
      `[generate-win-icon] Generated ${path.relative(repoRoot, outIco)} (${SIZES.join('/')}px, ${(icoBuf.length / 1024).toFixed(1)} KB)`
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main()
