function isEscapedAt(text: string, idx: number): boolean {
  let backslashes = 0
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function splitInlineCodeSegments(text: string): { text: string; isCode: boolean }[] {
  const segments: { text: string; isCode: boolean }[] = []
  const runs = [...text.matchAll(/`+/g)]
  const nextForLength = new Map<number, number>()
  const closingRuns = new Map<number, number>()
  const escapes = new Set<number>()

  // A closing delimiter must have the exact length of the opening delimiter.
  // Scanning backwards finds each candidate once, including unmatched runs.
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]
    const escaped = isEscapedAt(text, run.index)
    if (escaped) escapes.add(i)
    const close = nextForLength.get(run[0].length - Number(escaped))
    if (close !== undefined) closingRuns.set(i, close)
    nextForLength.set(run[0].length, i)
  }

  let plainStart = 0
  for (let i = 0; i < runs.length; i++) {
    const close = closingRuns.get(i)
    if (close === undefined) continue
    const start = runs[i].index + Number(escapes.has(i))
    if (start > plainStart) segments.push({ text: text.slice(plainStart, start), isCode: false })
    const end = runs[close].index + runs[close][0].length
    segments.push({ text: text.slice(start, end), isCode: true })
    plainStart = end
    i = close
  }
  if (plainStart < text.length) segments.push({ text: text.slice(plainStart), isCode: false })
  return segments
}

function countLeadingColumns(line: string): number {
  let cols = 0
  for (const ch of line) {
    if (ch === ' ') cols += 1
    else if (ch === '\t') cols += 4 - (cols % 4)
    else break
  }
  return cols
}

function transformCodeBlocks(
  input: string,
  transformText: (text: string) => string,
  transformBlock: (text: string) => string,
  includeIndented = true
): string {
  const lines = input.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const output: string[] = []
  let plain: string[] = []
  let fence: string | undefined
  let indented = false
  let previousBlank = true
  let listContentIndent: number | null = null
  const flushPlain = () => {
    if (plain.length > 0) output.push(transformText(plain.join('')))
    plain = []
  }

  for (const line of lines) {
    const match = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(line)
    const marker = match?.[1]
    const rest = match?.[2] ?? ''
    const blank = !line.trim()
    const cols = countLeadingColumns(line)
    const listMatch = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+/.exec(line)

    if (fence) {
      output.push(transformBlock(line))
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) {
        fence = undefined
        previousBlank = true
      }
    } else if (marker && (marker[0] !== '`' || !rest.includes('`'))) {
      flushPlain()
      fence = marker
      indented = false
      listContentIndent = null
      output.push(transformBlock(line))
    } else if (
      includeIndented &&
      (previousBlank || indented) &&
      !listMatch &&
      cols >= (listContentIndent !== null ? listContentIndent + 4 : 4)
    ) {
      flushPlain()
      indented = true
      output.push(transformBlock(line))
    } else if (blank) {
      flushPlain()
      output.push(line)
    } else {
      indented = false
      if (listMatch) {
        listContentIndent = countLeadingColumns(listMatch[0])
      } else if (listContentIndent !== null && cols < listContentIndent) {
        listContentIndent = null
      }
      plain.push(line)
    }
    if (!fence && !(marker && !rest.trim())) previousBlank = blank
  }
  flushPlain()
  return output.join('')
}

const identity = (text: string) => text
const mask = (text: string) => text.replace(/[^\n]/g, ' ')

function maskCodeBlocks(input: string): string {
  return transformCodeBlocks(input, identity, mask, true)
}

function stripFencedAndInlineCode(input: string): string {
  return transformCodeBlocks(input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'),
    (text) => splitInlineCodeSegments(text).map((segment) => segment.isCode ? mask(segment.text) : segment.text).join(''),
    mask,
    true
  )
}

function transformOutsideCode(
  input: string,
  transform: (segment: string) => string,
  options?: { includeIndented?: boolean }
): string {
  return transformCodeBlocks(input.replace(/\r\n/g, '\n'),
    (text) => splitInlineCodeSegments(text).map((segment) => segment.isCode ? segment.text : transform(segment.text)).join(''),
    identity,
    options?.includeIndented ?? false
  )
}

/**
 * 保护 Obsidian 双链、嵌入图片以及隐形来源锚点不被 WYSIWYG 编辑器（Milkdown/ProseMirror）破坏：
 * 1. 仅在非代码块/行内代码区恢复被 ProseMirror 转义的 `\[\[...\]\]`、`!\[\[...\]\]` 和 `\<!-- ... --\>`
 * 2. 仅还原双链、图片嵌入和注释锚点内部的 `\_`，不误伤正文合法下划线转义
 */
function restoreSyntaxFromCrepe(markdownFromEditor: string): string {
  return transformOutsideCode(markdownFromEditor, (seg) => {
    const unescaped = seg
      .replace(/\\!\\\[\\\[/g, '![[')
      .replace(/!\\\[\\\[/g, '![[')
      .replace(/\\\[\\\[/g, '[[')
      .replace(/\\\]\\\]/g, ']]')
      .replace(/^( {0,3}(?:>[ \t]*)+)\\(?=\[![\w-]+\])/gm, '$1')
      .replace(/\\<!--/g, '<!--')
      .replace(/--\\>/g, '-->')
    return unescaped
      .replace(/(!?\[\[[^\]\r\n]+\]\])/g, (m) => m.replace(/\\_/g, '_'))
      .replace(/(<!--[\s\S]*?-->)/g, (m) => m.replace(/\\_/g, '_'))
  })
}

export {
  isEscapedAt,
  maskCodeBlocks,
  restoreSyntaxFromCrepe,
  splitInlineCodeSegments,
  stripFencedAndInlineCode,
  transformOutsideCode
}
