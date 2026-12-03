function isEscapedAt(text: string, idx: number): boolean {
  let backslashes = 0
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

/**
 * O(N) CommonMark 等长反引号行内代码扫描器：
 * 跳过转义反引号，遇到长度 k 的反引号序列时严格寻找下一个精确长度 k 的反引号序列闭合。
 */
function splitInlineCodeSegments(line: string): { text: string; isCode: boolean }[] {
  const segments: { text: string; isCode: boolean }[] = []
  let plainStart = 0
  let i = 0
  const n = line.length

  while (i < n) {
    if (line[i] === '`' && !isEscapedAt(line, i)) {
      let tickEnd = i
      while (tickEnd < n && line[tickEnd] === '`') tickEnd++
      const tickLen = tickEnd - i

      // Find exact matching closing backtick run of length tickLen
      let search = tickEnd
      let closeStart = -1
      while (search < n) {
        if (line[search] === '`') {
          let runEnd = search
          while (runEnd < n && line[runEnd] === '`') runEnd++
          if (runEnd - search === tickLen) {
            closeStart = search
            break
          }
          search = runEnd
        } else {
          search++
        }
      }

      if (closeStart !== -1) {
        if (i > plainStart) {
          segments.push({ text: line.slice(plainStart, i), isCode: false })
        }
        const closeEnd = closeStart + tickLen
        segments.push({ text: line.slice(i, closeEnd), isCode: true })
        plainStart = closeEnd
        i = closeEnd
        continue
      }
      // Unclosed backtick run: treat as plain text and advance past run
      i = tickEnd
      continue
    }
    i++
  }

  if (plainStart < n) {
    segments.push({ text: line.slice(plainStart), isCode: false })
  }
  return segments
}

function stripFencedAndInlineCode(input: string): string {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let prevBlankOrStart = true

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (!fenceChar) {
      if (fenceMatch) {
        const marker = fenceMatch[1]
        const ch = marker[0] as '`' | '~'
        const rest = line.slice(fenceMatch[0].length)
        if (ch === '`' && rest.includes(marker)) {
          // Single-line inline code span starting with >=3 backticks: strip code spans, keep trailing text
          out.push(
            splitInlineCodeSegments(line)
              .filter((s) => !s.isCode)
              .map((s) => s.text)
              .join('')
          )
        } else {
          fenceChar = ch
          fenceLen = marker.length
        }
        prevBlankOrStart = false
        continue
      }
      // 4-space indented code block (only when preceded by blank line or start, and not a list item)
      if (prevBlankOrStart && /^(?: {4}|\t)/.test(line) && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
        out.push('')
        continue
      }
      out.push(
        splitInlineCodeSegments(line)
          .filter((s) => !s.isCode)
          .map((s) => s.text)
          .join('')
      )
      prevBlankOrStart = line.trim() === ''
    } else if (
      fenceMatch &&
      fenceMatch[1][0] === fenceChar &&
      fenceMatch[1].length >= fenceLen &&
      /^\s*$/.test(line.slice(fenceMatch[0].length))
    ) {
      fenceChar = null
      fenceLen = 0
      prevBlankOrStart = false
    }
  }
  return out.join('\n')
}

function transformOutsideCode(input: string, fn: (segment: string) => string): string {
  const normalized = input.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const out: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (!fenceChar) {
      if (fenceMatch) {
        const marker = fenceMatch[1]
        const ch = marker[0] as '`' | '~'
        const rest = line.slice(fenceMatch[0].length)
        if (ch === '`' && rest.includes(marker)) {
          out.push(
            splitInlineCodeSegments(line)
              .map((s) => (s.isCode ? s.text : fn(s.text)))
              .join('')
          )
        } else {
          fenceChar = ch
          fenceLen = marker.length
          out.push(line)
        }
        continue
      }
      out.push(
        splitInlineCodeSegments(line)
          .map((s) => (s.isCode ? s.text : fn(s.text)))
          .join('')
      )
    } else {
      out.push(line)
      if (
        fenceMatch &&
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        /^\s*$/.test(line.slice(fenceMatch[0].length))
      ) {
        fenceChar = null
        fenceLen = 0
      }
    }
  }
  return out.join('\n')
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
      .replace(/\\<!--/g, '<!--')
      .replace(/--\\>/g, '-->')
    return unescaped
      .replace(/(!?\[\[[^\]\r\n]+\]\])/g, (m) => m.replace(/\\_/g, '_'))
      .replace(/(<!--[\s\S]*?-->)/g, (m) => m.replace(/\\_/g, '_'))
  })
}

export {
  isEscapedAt,
  restoreSyntaxFromCrepe,
  splitInlineCodeSegments,
  stripFencedAndInlineCode,
  transformOutsideCode
}
