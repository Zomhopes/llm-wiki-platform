import { normalizeFrontmatter, splitMarkdownFrontmatter } from '../src/shared/markdown-frontmatter'
import { preprocessWikilinkImages, postprocessWikilinkImages } from '../src/shared/wiki-images'
import { describe, expect, it } from 'vitest'
import { restoreSyntaxFromCrepe as sharedRestoreSyntaxFromCrepe } from '../src/shared/markdown-syntax'
import {
  extractOutlineHeadings,
  extractWikiLinks,
  parseMarkdownDoc,
  restoreSyntaxFromCrepe,
  serializeMarkdownDoc
} from '../src/main/services/markdown-codec'

describe('markdown-codec', () => {
  it('parses and serializes YAML frontmatter without losing fields', () => {
    const raw = `---
title: 测试页
type: concept
tags: [wiki/concept, 测试]
sources:
  - "raw/notes/demo.md"
created: 2026-12-01
updated: 2026-12-01
confidence: high
---
# 测试页

正文内容与 [[Obsidian]] 双链。
`
    const parsed = parseMarkdownDoc(raw)
    expect(parsed.hasFrontmatter).toBe(true)
    expect(parsed.frontmatter.title).toBe('测试页')
    expect(parsed.frontmatter.tags).toEqual(['wiki/concept', '测试'])
    expect(parsed.frontmatter.sources).toEqual(['raw/notes/demo.md'])

    const out = serializeMarkdownDoc(parsed.frontmatter, parsed.body)
    const reparsed = parseMarkdownDoc(out)
    expect(reparsed.frontmatter.title).toBe('测试页')
    expect(reparsed.frontmatter.confidence).toBe('high')
    expect(reparsed.body).toContain('[[Obsidian]]')
  })

  it('restores escaped wikilinks, image embeds, and source anchors from Crepe', () => {
    const fromCrepe = String.raw`这里有 \[\[小米\]\] 和 !\[\[raw/pic/demo.png\]\]，以及 \<!-- src:raw/a.md --\>块内容\<!-- /src:raw/a.md --\>。`
    const restored = restoreSyntaxFromCrepe(fromCrepe)
    expect(restored).toContain('[[小米]]')
    expect(restored).toContain('![[raw/pic/demo.png]]')
    expect(restored).toContain('<!-- src:raw/a.md -->')
  })

  it('extracts outline headings and wikilinks while ignoring fenced code blocks', () => {
    const body = `# 一级标题
## 二级标题
\`\`\`md
# 代码块假标题
[[假链接]]
\`\`\`
真实引用 [[真链接#章节|别名]]。`
    expect(extractOutlineHeadings(body)).toEqual([
      { level: 1, text: '一级标题' },
      { level: 2, text: '二级标题' }
    ])
    expect(extractWikiLinks(body)).toEqual(['真链接#章节'])
  })

  it('handles BOM, empty/fallback frontmatter, undefined serialization, and code-safe Crepe restoration', () => {
    const withBom = '\uFEFF---\ntitle: A: B\narchived: true\nsources:\n  - "raw/a.md"\n---\n正文'
    const parsed = parseMarkdownDoc(withBom)
    expect(parsed.hasFrontmatter).toBe(true)
    expect(parsed.frontmatter.archived).toBe(true)
    expect(parsed.frontmatter.sources).toEqual(['raw/a.md'])

    const emptyFm = parseMarkdownDoc('---\n---\nhello')
    expect(emptyFm.hasFrontmatter).toBe(true)
    expect(emptyFm.body).toBe('hello')

    expect(serializeMarkdownDoc({ title: undefined }, 'pure body')).toBe('pure body\n')

    const fromCrepe = [
      '保留转义 a\\_b\\_c，但恢复 \\[\\[my\\_page\\]\\] 和 \\<!-- src:raw/a\\_1.md --\\>。',
      '```ts',
      'const s = "\\[\\[keep\\_raw\\]\\]"',
      '```'
    ].join('\n')
    const restored = restoreSyntaxFromCrepe(fromCrepe)
    expect(restored).toContain('a\\_b\\_c')
    expect(restored).toContain('[[my_page]]')
    expect(restored).toContain('<!-- src:raw/a_1.md -->')
    expect(restored).toContain('const s = "\\[\\[keep\\_raw\\]\\]"')

    const noisy = [
      '---',
      'title: [[FmFake]]',
      '---',
      '行内 `[[InlineFake]]` 与转义 \\[[EscapedFake]]，',
      '~~~md',
      '[[TildeFake]]',
      '~~~',
      '真实 [[RealTarget]] 和未闭合 [[broken',
      '下一行 ]]'
    ].join('\n')
    expect(extractWikiLinks(noisy)).toEqual(['RealTarget'])
  })

  it('extracts adjacent wikilinks, even-backslash links, and handles CommonMark equal-length backtick spans', () => {
    const adjacent = '相邻 [[TCP]][[UDP]] 以及图片 [[A]]![[img.png]] 与字面反斜杠 \\\\[[LiteralOk]]，排除 \\[[Escaped]]'
    expect(extractWikiLinks(adjacent)).toEqual(['TCP', 'UDP', 'A', 'img.png', 'LiteralOk'])

    // Equal-length backtick spans: ``foo `bar` baz`` must not treat `bar` as plain text
    const inlineTicks = '保留 ``foo `[[InCode]]` baz`` 以及 ```single``` 后面的 [[AfterFence]]'
    expect(extractWikiLinks(inlineTicks)).toEqual(['AfterFence'])

    const crepeTicks = '代码 ``a `\\[\\[keep\\]\\]` b`` 外面 \\[\\[restore\\]\\]'
    const restored = restoreSyntaxFromCrepe(crepeTicks)
    expect(restored).toContain('``a `\\[\\[keep\\]\\]` b``')
    expect(restored).toContain('[[restore]]')
    expect(sharedRestoreSyntaxFromCrepe(crepeTicks)).toBe(restored)
  })
})

it('keeps multiline code and fenced picture examples through the editor round trip', () => {
  const tick = String.fromCharCode(96)
  const fence = tick.repeat(3)
  const markdown = [
    'inline ' + tick + 'code',
    '![[inside.png]]' + tick,
    '',
    fence + 'md',
    '![[example.png]]',
    fence,
    '',
    '![[outside.png]]'
  ].join('\n')
  const preview = preprocessWikilinkImages(markdown)
  expect(preview).toContain('![[inside.png]]')
  expect(preview).toContain('![[example.png]]')
  expect(preview).toContain('wiki-asset://vault/outside.png')
  expect(postprocessWikilinkImages(preview)).toBe(markdown)
  expect(extractWikiLinks(markdown)).toEqual(['outside.png'])
  expect(extractWikiLinks(fence + 'lang' + tick + '\n[[Visible]]')).toEqual(['Visible'])
  expect(restoreSyntaxFromCrepe('> \\[!note]')).toBe('> [!note]')
})

it('shares frontmatter delimiters and normalization across editor modes', () => {
  expect(splitMarkdownFrontmatter('---\n---\n\nBody')).toEqual({ yamlBlock: '', body: 'Body' })
  expect(normalizeFrontmatter({ tags: '[ one, two ]', created: new Date('2026-12-06') }))
    .toEqual({ tags: ['one', 'two'], created: '2026-12-06' })
})

it('preserves parenthesized image filenames, Windows slashes, nested list continuations, and clean inline-code headings', () => {
  const withParens = '![[raw/assets/screenshot (1).png]]'
  const preview = preprocessWikilinkImages(withParens)
  expect(preview).toBe('![raw/assets/screenshot (1).png](wiki-asset://vault/raw/assets/screenshot%20%281%29.png)')
  expect(postprocessWikilinkImages(preview)).toBe(withParens)

  const winSlash = '![[raw\\pic\\demo (2).png]]'
  expect(postprocessWikilinkImages(preprocessWikilinkImages(winSlash))).toBe('![[raw/pic/demo (2).png]]')

  const nestedListFromCrepe = [
    '- Outer',
    '  - Inner',
    '',
    '    Continuation with \\[\\[My\\_Page\\]\\] and !\\[\\[raw/pic (1).png\\]\\]'
  ].join('\n')
  const restored = restoreSyntaxFromCrepe(nestedListFromCrepe)
  expect(restored).toContain('    Continuation with [[My_Page]] and ![[raw/pic (1).png]]')
  expect(extractWikiLinks(restored)).toEqual(['My_Page', 'raw/pic (1).png'])

  const headingWithInlineCode = '## Using `fetchPublicHttpResponse` for SSRF\n'
  expect(extractOutlineHeadings(headingWithInlineCode)).toEqual([
    { level: 2, text: 'Using for SSRF' }
  ])
})

it('skips 4-space indented code blocks when preprocessing wikilink images while keeping nested list continuations', () => {
  const withIndentedCode = [
    '正文示例：',
    '',
    '    ![[a.png]]',
    '',
    '真实图片 ![[real.png]]'
  ].join('\n')
  const preview = preprocessWikilinkImages(withIndentedCode)
  expect(preview).toContain('    ![[a.png]]')
  expect(preview).not.toContain('wiki-asset://vault/a.png')
  expect(preview).toContain('![real.png](wiki-asset://vault/real.png)')
  const fencedByMilkdown = preview.replace('    ![[a.png]]', '```\n![[a.png]]\n```')
  expect(postprocessWikilinkImages(fencedByMilkdown)).toBe([
    '正文示例：',
    '',
    '```',
    '![[a.png]]',
    '```',
    '',
    '真实图片 ![[real.png]]'
  ].join('\n'))

  const nestedList = [
    '- Outer',
    '  - Inner',
    '',
    '    Continuation with ![[nested.png]]'
  ].join('\n')
  const nestedPreview = preprocessWikilinkImages(nestedList)
  expect(nestedPreview).toContain('![nested.png](wiki-asset://vault/nested.png)')
  expect(postprocessWikilinkImages(nestedPreview)).toBe(nestedList)
})
