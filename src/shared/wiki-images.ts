import { transformOutsideCode } from './markdown-syntax'

function encodeImagePathSegment(seg: string): string {
  return encodeURIComponent(seg).replace(/\(/g, '%28').replace(/\)/g, '%29')
}

export function preprocessWikilinkImages(md: string): string {
  // Rewrite Obsidian ![[path/to/img.png]] into wiki-asset://vault/... URLs for Crepe preview
  return transformOutsideCode(md, (text) => text.replace(/!\[\[([^\]\r\n]+\.(?:png|jpg|jpeg|webp|gif|svg|bmp|ico))\]\]/gi, (_m, p1) => {
    const clean = String(p1).trim().replace(/\\/g, '/').replace(/^\/+/, '')
    const encoded = clean.split('/').map((seg) => encodeImagePathSegment(seg)).join('/')
    return `![${clean}](wiki-asset://vault/${encoded})`
  }), { includeIndented: true })
}

export function postprocessWikilinkImages(md: string): string {
  return transformOutsideCode(md, (text) => text.replace(/!\[([^\]]*)\]\(wiki-asset:\/\/((?:[^()\s]|\([^()\s]*\))+)\)/gi, (_m, _alt, urlPath) => {
    const raw = String(urlPath)
    const stripped = raw.startsWith('vault/') ? raw.slice('vault/'.length) : raw
    const decoded = stripped
      .split('/')
      .map((seg) => {
        try {
          return decodeURIComponent(seg)
        } catch {
          return seg
        }
      })
      .join('/')
    return `![[${decoded}]]`
  }))
}
