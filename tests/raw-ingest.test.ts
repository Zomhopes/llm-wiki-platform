import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  archiveRawAttachment,
  assertSafePublicUrl,
  convertLocalFileToMarkdown,
  fetchWebUrlToMarkdown,
  resolveUniqueRawMarkdownRel
} from '../src/main/services/raw-ingest'
import {
  deleteRawFileToTrash,
  isIgnoredRawRel,
  previewRawDeleteImpact,
  restoreDeletedRawFile,
  scanRawMarkdownFiles,
  writeRawMarkdownFile
} from '../src/main/services/raw-manager'
import { assertRawAttachmentPath, assertRawMarkdownPath, emptyTrash } from '../src/main/services/safety'
import { serializeMarkdownDoc } from '../src/main/services/markdown-codec'

const tmpDirs: string[] = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-ingest-'))
  tmpDirs.push(dir)
  fs.mkdirSync(path.join(dir, 'raw'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'wiki', 'sources'), { recursive: true })
  return dir
}

async function createMinimalDocx(filePath: string, heading: string, paragraph: string): Promise<void> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  )
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${heading}</w:t></w:r></w:p>
    <w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>
  </w:body>
</w:document>`
  )
  const buf = await zip.generateAsync({ type: 'nodebuffer' })
  fs.writeFileSync(filePath, buf)
}

async function createMinimalPptx(filePath: string, slideText: string): Promise<void> {
  const zip = new JSZip()
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${slideText}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`
  )
  fs.writeFileSync(filePath, await zip.generateAsync({ type: 'nodebuffer' }))
}

async function createMinimalXlsx(filePath: string): Promise<void> {
  const zip = new JSZip()
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets><sheet name="Metrics" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
  )
  zip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><t>Model</t></si>
  <si><t>Score</t></si>
</sst>`
  )
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Gemini</t></is></c><c r="B2"><v>99</v></c></row>
  </sheetData>
</worksheet>`
  )
  fs.writeFileSync(filePath, await zip.generateAsync({ type: 'nodebuffer' }))
}

function createMinimalPdf(filePath: string, textContent: string): void {
  const stream = textContent ? `BT /F1 12 Tf 72 720 Td (${textContent}) Tj ET` : ''
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf-8')} >> stream\n${stream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf-8'))
    pdf += obj
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf-8')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  fs.writeFileSync(filePath, Buffer.from(pdf, 'utf-8'))
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('raw-ingest converters & SSRF protection', () => {
  it('converts txt, html, docx, pptx, xlsx, and pdf to structured markdown', async () => {
    const dir = makeTmpDir()

    const txtPath = path.join(dir, 'sample.txt')
    fs.writeFileSync(txtPath, 'Plain text knowledge note about distributed systems.', 'utf-8')
    const txtRes = await convertLocalFileToMarkdown(txtPath)
    expect(txtRes.sourceType).toBe('txt')
    expect(txtRes.markdown).toContain('source_type: txt')
    expect(txtRes.markdown).toContain('distributed systems')

    const htmlPath = path.join(dir, 'article.html')
    fs.writeFileSync(
      htmlPath,
      '<html><head><title>Web Article</title></head><body><article><h1>Web Article</h1><p>This is a detailed article body with enough content for extraction by defuddle.</p></article></body></html>',
      'utf-8'
    )
    const htmlRes = await convertLocalFileToMarkdown(htmlPath)
    expect(htmlRes.sourceType).toBe('html')
    expect(htmlRes.title).toBe('Web Article')
    expect(htmlRes.markdown).toContain('detailed article body')

    const docxPath = path.join(dir, 'notes.docx')
    await createMinimalDocx(docxPath, 'Architecture Overview', 'Local-first deterministic wiki engine.')
    const docxRes = await convertLocalFileToMarkdown(docxPath)
    expect(docxRes.sourceType).toBe('docx')
    expect(docxRes.markdown).toContain('Architecture Overview')
    expect(docxRes.markdown).toContain('Local-first deterministic wiki engine.')

    const pptxPath = path.join(dir, 'deck.pptx')
    await createMinimalPptx(pptxPath, 'Slide One Key Takeaway')
    const pptxRes = await convertLocalFileToMarkdown(pptxPath)
    expect(pptxRes.sourceType).toBe('pptx')
    expect(pptxRes.markdown).toContain('## Slide 1')
    expect(pptxRes.markdown).toContain('Slide One Key Takeaway')

    const xlsxPath = path.join(dir, 'table.xlsx')
    await createMinimalXlsx(xlsxPath)
    const xlsxRes = await convertLocalFileToMarkdown(xlsxPath)
    expect(xlsxRes.sourceType).toBe('xlsx')
    expect(xlsxRes.markdown).toContain('## Metrics')
    expect(xlsxRes.markdown).toContain('| Model | Score |')
    expect(xlsxRes.markdown).toContain('| Gemini | 99 |')

    const pdfPath = path.join(dir, 'paper.pdf')
    createMinimalPdf(
      pdfPath,
      'Hello from a valid text PDF document with enough characters to avoid scanned PDF suspicion.'
    )
    const pdfRes = await convertLocalFileToMarkdown(pdfPath)
    expect(pdfRes.sourceType).toBe('pdf')
    expect(pdfRes.pageCount).toBe(1)
    expect(pdfRes.markdown).toContain('Hello from a valid text PDF document')
  })

  it('flags suspected scanned PDF when extracted text is nearly empty', async () => {
    const dir = makeTmpDir()
    const scannedPdf = path.join(dir, 'scanned.pdf')
    createMinimalPdf(scannedPdf, '')
    const res = await convertLocalFileToMarkdown(scannedPdf)
    expect(res.warnings.some((w) => w.code === 'scanned_pdf_suspected')).toBe(true)
  })

  it('blocks SSRF targets (non-http protocols, localhost, private IPs)', async () => {
    await expect(assertSafePublicUrl('file:///etc/passwd')).rejects.toThrow()
    await expect(assertSafePublicUrl('http://localhost:3000/secret')).rejects.toThrow()
    await expect(assertSafePublicUrl('http://127.0.0.1/admin')).rejects.toThrow()
    await expect(assertSafePublicUrl('http://192.168.1.1/router')).rejects.toThrow()
    await expect(assertSafePublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow()
    await expect(
      assertSafePublicUrl('https://internal.example.com', 'en', async () => [{ address: '10.0.0.5' }])
    ).rejects.toThrow()
  })

  it('fetches static web page and falls back to browser renderer on SPA shell', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34' }]
    const spaHtml = '<html><head><title>SPA App</title></head><body><div id="root"></div></body></html>'
    const renderedHtml =
      '<html><head><title>Hydrated Guide</title></head><body><article><h1>Hydrated Guide</h1><p>' +
      'Rendered SPA article content that is long enough to prove browser fallback extraction works cleanly. '.repeat(4) +
      '</p></article></body></html>'

    const mockFetch = (async () =>
      new Response(spaHtml, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })) as unknown as typeof fetch

    const res = await fetchWebUrlToMarkdown('https://example.com/spa', {
      language: 'en',
      fetchImpl: mockFetch,
      lookupImpl: publicLookup,
      renderHtmlFallback: async () => renderedHtml
    })

    expect(res.usedBrowserFallback).toBe(true)
    expect(res.warnings.some((w) => w.code === 'spa_fallback')).toBe(true)
    expect(res.title).toBe('Hydrated Guide')
    expect(res.markdown).toContain('Rendered SPA article content')
    expect(res.markdown).toContain('source_url: https://example.com/spa')
  })
})

describe('raw/_attachments system ignore, unique naming, and Option A delete/restore', () => {
  it('ignores raw/_attachments even if user clears ignoredRawDirs and prevents overwriting', () => {
    const vault = makeTmpDir()
    expect(isIgnoredRawRel('_attachments/doc.pdf', [])).toBe(true)
    expect(() => assertRawMarkdownPath(vault, 'raw/_attachments/hack.md', [])).toThrow()
    expect(() => assertRawAttachmentPath(vault, 'raw/other/doc.pdf')).toThrow()
    expect(() => assertRawAttachmentPath(vault, 'raw/_attachments/evil.exe')).toThrow()

    const src = path.join(vault, 'tmp-source.txt')
    fs.writeFileSync(src, 'original content', 'utf-8')
    const archived1 = archiveRawAttachment(vault, src)
    const archived2 = archiveRawAttachment(vault, src)
    expect(archived1).toBe('raw/_attachments/tmp-source.txt')
    expect(archived2).toBe('raw/_attachments/tmp-source-2.txt')

    // Ensure scanRawMarkdownFiles never picks up anything in raw/_attachments
    const rel1 = resolveUniqueRawMarkdownRel(vault, 'raw/uploads', 'demo.md', [])
    writeRawMarkdownFile(vault, rel1, '# Demo 1\n', [])
    const rel2 = resolveUniqueRawMarkdownRel(vault, 'raw/uploads', 'demo.md', [])
    expect(rel1).toBe('raw/uploads/demo.md')
    expect(rel2).toBe('raw/uploads/demo-2.md')
    expect(scanRawMarkdownFiles(vault, []).map((f) => f.relPath)).toEqual(['raw/uploads/demo.md'])
  })

  it('previews, soft-deletes, restores, and protects shared attachments', () => {
    const vault = makeTmpDir()
    const stateDir = makeTmpDir()
    const vaultId = 'test-vault'

    const src = path.join(vault, 'spec.txt')
    fs.writeFileSync(src, 'raw attachment payload', 'utf-8')
    const attachRel = archiveRawAttachment(vault, src)
    const attachAbs = path.join(vault, attachRel)

    const mdA = serializeMarkdownDoc({ title: 'Spec A', attachment: attachRel }, '# Spec A\n\nBody A')
    writeRawMarkdownFile(vault, 'raw/uploads/spec-a.md', mdA, [])

    // 1. Single reference -> preview shows exists=true, sharedByOthers=false
    const preview1 = previewRawDeleteImpact(vault, 'raw/uploads/spec-a.md', [])
    expect(preview1.attachmentToDelete).toEqual({
      relPath: attachRel,
      exists: true,
      sharedByOthers: false
    })

    // 2. Delete with deleteAttachment=false keeps original file
    const trashKeep = deleteRawFileToTrash(stateDir, vaultId, vault, 'raw/uploads/spec-a.md', [], {
      deleteAttachment: false
    })
    expect(trashKeep.attachmentRelPath).toBeUndefined()
    expect(fs.existsSync(attachAbs)).toBe(true)
    restoreDeletedRawFile(stateDir, vaultId, vault, trashKeep.id, [])

    // 3. Delete with deleteAttachment=true moves both .md and attachment to trash, restore brings both back
    const trashBoth = deleteRawFileToTrash(stateDir, vaultId, vault, 'raw/uploads/spec-a.md', [], {
      deleteAttachment: true
    })
    expect(trashBoth.attachmentRelPath).toBe(attachRel)
    expect(fs.existsSync(attachAbs)).toBe(false)
    restoreDeletedRawFile(stateDir, vaultId, vault, trashBoth.id, [])
    expect(fs.existsSync(path.join(vault, 'raw/uploads/spec-a.md'))).toBe(true)
    expect(fs.existsSync(attachAbs)).toBe(true)

    // 4. Shared by another raw file -> protected even if deleteAttachment=true is passed
    const mdB = serializeMarkdownDoc({ title: 'Spec B', attachment: attachRel }, '# Spec B\n\nBody B')
    writeRawMarkdownFile(vault, 'raw/uploads/spec-b.md', mdB, [])
    const previewShared = previewRawDeleteImpact(vault, 'raw/uploads/spec-a.md', [])
    expect(previewShared.attachmentToDelete?.sharedByOthers).toBe(true)
    expect(previewShared.attachmentToDelete?.sharedBy).toContain('raw/uploads/spec-b.md')

    const trashShared = deleteRawFileToTrash(stateDir, vaultId, vault, 'raw/uploads/spec-a.md', [], {
      deleteAttachment: true
    })
    expect(trashShared.attachmentRelPath).toBeUndefined()
    expect(fs.existsSync(attachAbs)).toBe(true)

    const freed = emptyTrash(stateDir, vaultId)
    expect(freed.removedCount).toBe(1)
  })

  it('handles self-closing empty XLSX cells and out-of-range XML entities safely', async () => {
    const dir = makeTmpDir()
    const xlsxPath = path.join(dir, 'sparse.xlsx')
    const zip = new JSZip()
    zip.file(
      'xl/workbook.xml',
      '<workbook><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    zip.file(
      'xl/sharedStrings.xml',
      '<sst><si><t>ColA</t></si><si><t>ColC &#99999999;</t></si></sst>'
    )
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<worksheet><sheetData>
        <row r="1">
          <c r="A1" t="s"><v>0</v></c>
          <c r="B1" s="2"/>
          <c r="C1" t="s"><v>1</v></c>
        </row>
        <row r="2">
          <c r="A2"><v>10</v></c>
          <c r="B2" s="2"/>
          <c r="C2"><v>30</v></c>
        </row>
      </sheetData></worksheet>`
    )
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    fs.writeFileSync(xlsxPath, buf)

    const preview = await convertLocalFileToMarkdown(xlsxPath, 'en')
    expect(preview.body).toContain('| ColA |  | ColC &#99999999; |')
    expect(preview.body).toContain('| 10 |  | 30 |')
  })
})

it('keeps the fetch time limit active after receiving response headers', async () => {
  vi.useFakeTimers()
  try {
    const request = fetchWebUrlToMarkdown('https://example.com/article', {
      language: 'en',
      lookupImpl: async () => [{ address: '93.184.216.34' }],
      fetchImpl: async () => new Response(new ReadableStream(), {
        headers: { 'content-type': 'text/html' }
      })
    })
    const checked = expect(request).rejects.toThrow(/timed out/i)
    await vi.advanceTimersByTimeAsync(12_100)
    await checked
  } finally {
    vi.useRealTimers()
  }
})

it('orders spreadsheet sheets using workbook relationships', async () => {
  const root = makeTmpDir()
  const file = path.join(root, 'report.xlsx')
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet r:id="rId2" name="Summary"/><sheet name="Details" r:id="rId1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Target="/xl/worksheets/sheet2.xml" Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>')
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><row><c r="A1" t="inlineStr"><is><t>Details row</t></is></c></row></worksheet>')
  zip.file('xl/worksheets/sheet2.xml', '<worksheet><row><c r="A1" t="inlineStr"><is><t>Summary row</t></is></c></row></worksheet>')
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const result = await convertLocalFileToMarkdown(file)
  expect(result.markdown).toMatch(/Summary[\s\S]*?Summary row[\s\S]*?Details[\s\S]*?Details row/)
})

it('rejects an oversized local attachment before archiving it', () => {
  const root = makeTmpDir()
  const file = path.join(root, 'document.txt')
  fs.writeFileSync(file, '')
  fs.truncateSync(file, 50 * 1024 * 1024 + 1)
  expect(() => archiveRawAttachment(root, file, 'en')).toThrow(/50 MB/)
  expect(fs.existsSync(path.join(root, 'raw/_attachments'))).toBe(false)
})

it('handles XLSX backslash targets, XML namespaces, title dots, Windows reserved names, and DOCX zip-bomb limits', async () => {
  const root = makeTmpDir()
  const xlsx = path.join(root, 'ns.xlsx')
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheets><x:sheet r:id="rId1" name="1. Intro & Node.js"/></x:sheets></x:workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<pr:Relationships><pr:Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets\\Sheet1.xml"/></pr:Relationships>')
  zip.file('xl/worksheets/Sheet1.xml', '<worksheet><row><c r="A1" t="inlineStr"><is><t>Backslash OK</t></is></c></row></worksheet>')
  fs.writeFileSync(xlsx, await zip.generateAsync({ type: 'nodebuffer' }))
  const converted = await convertLocalFileToMarkdown(xlsx, 'en')
  expect(converted.body).toContain('Backslash OK')

  const txtFile = path.join(root, '1. Introduction to Node.js.txt')
  fs.writeFileSync(txtFile, 'Hello world', 'utf-8')
  const txtPreview = await convertLocalFileToMarkdown(txtFile, 'en')
  expect(txtPreview.suggestedFileName).toBe('1. Introduction to Node.js.md')

  const reservedFile = path.join(root, 'CON.txt')
  fs.writeFileSync(reservedFile, 'Reserved name', 'utf-8')
  const reservedPreview = await convertLocalFileToMarkdown(reservedFile, 'en')
  expect(reservedPreview.suggestedFileName).toBe('CON_file.md')

  // DOCX zip-bomb protection (> 50 MB uncompressed inside small compressed zip)
  const bombPath = path.join(root, 'bomb.docx')
  const bombZip = new JSZip()
  bombZip.file('word/document.xml', 'a'.repeat(51 * 1024 * 1024))
  fs.writeFileSync(bombPath, await bombZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } }))
  await expect(convertLocalFileToMarkdown(bombPath, 'en')).rejects.toThrow(/50 MB/)
})
