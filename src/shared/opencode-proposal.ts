import { translate, type AppLanguage } from './i18n'
import type {
  OpenCodeExecuteSelection,
  OpenCodeProposalAdvisory,
  OpenCodeProposalItem,
  OpenCodeProposalReport,
  OpenCodeRun
} from './types'

export const LEGACY_BUILTIN_TEMPLATE_IDS = new Set([
  'semantic-lint',
  'fix-health',
  'refine-wiki',
  'cleanup-legacy',
  'query-writeback'
])

export const BUILTIN_TASK_IDS = new Set([
  'semantic-audit',
  'structure-cleanup',
  'source-fusion',
  'gap-synthesis'
])

const PROPOSAL_START_RE = /<!--\s*opencode-proposal:\s*/gi
const PROPOSAL_FENCED_RE =
  /```(?:html|json|markdown|md)?\s*\n?\s*<!--\s*opencode-proposal:\s*([\s\S]*?)\s*-->\s*\n?\s*```/gi
const PROPOSAL_COMMENT_RE = /<!--\s*opencode-proposal:\s*([\s\S]*?)\s*-->/gi
const MAX_FALLBACK_REPORT_CHARS = 24_000

interface ProposalBlockMatch {
  fullStart: number
  fullEnd: number
  jsonText: string
}

function findProposalBlocks(rawMarkdown: string): ProposalBlockMatch[] {
  if (!rawMarkdown) return []
  const matches: ProposalBlockMatch[] = []
  const startRe = new RegExp(PROPOSAL_START_RE.source, 'gi')
  let m: RegExpExecArray | null

  while ((m = startRe.exec(rawMarkdown)) !== null) {
    let idx = m.index + m[0].length
    while (idx < rawMarkdown.length && /\s/.test(rawMarkdown[idx])) idx++
    if (rawMarkdown[idx] !== '{') continue

    let depth = 0
    let inString = false
    let escaped = false
    let jsonEnd = -1

    for (let i = idx; i < rawMarkdown.length; i++) {
      const ch = rawMarkdown[i]
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
      } else if (ch === '{') {
        depth++
      } else if (ch === '}') {
        depth--
        if (depth === 0) {
          jsonEnd = i + 1
          break
        }
      }
    }

    if (jsonEnd === -1) continue

    const afterJson = rawMarkdown.slice(jsonEnd)
    const endComment = /^[ \t\r\n]*-->/.exec(afterJson)
    if (!endComment) continue

    const commentEnd = jsonEnd + endComment[0].length
    let fullStart = m.index
    let fullEnd = commentEnd

    const before = rawMarkdown.slice(0, m.index)
    const openFence =
      /(?:```(?:html|json|markdown|md)?[ \t]*\r?\n[ \t]*|```(?:html|json|markdown|md)?[ \t]*)$/i.exec(before)
    const after = rawMarkdown.slice(commentEnd)
    const closeFence = /^[ \t]*\r?\n?[ \t]*```/.exec(after)
    if (openFence && closeFence) {
      fullStart = m.index - openFence[0].length
      fullEnd = commentEnd + closeFence[0].length
    }

    matches.push({
      fullStart,
      fullEnd,
      jsonText: rawMarkdown.slice(idx, jsonEnd)
    })
    startRe.lastIndex = Math.max(startRe.lastIndex, fullEnd)
  }

  return matches
}

export function wrapReportPrompt(
  taskGoal: string,
  opts?: { allowCreatePages?: boolean; hasAdvisories?: boolean; language?: AppLanguage }
): string {
  const cleanGoal = taskGoal.trim()
  if (opts?.language) {
    const language = opts.language
    const create = translate(language, opts.allowCreatePages ? 'prompts.canCreate' : 'prompts.existingOnly')
    const advisory = translate(language, opts.hasAdvisories ? 'prompts.advisoriesOnly' : 'prompts.advisoriesOptional')
    const sampleJson = language === 'zh-CN'
      ? '<!-- opencode-proposal: {"summary":"一句话总览（如：发现 3 处冲突，涉及 4 个页面）","items":[{"id":"1","title":"简短标题","pages":["wiki/...md"],"reason":"1句话原因","action":"1句话拟改法"}],"advisories":[{"title":"只读参考标题","detail":"1句话建议"}]} -->'
      : '<!-- opencode-proposal: {"summary":"Brief overview","items":[{"id":"1","title":"Title","pages":["wiki/...md"],"reason":"Reason","action":"Change"}],"advisories":[{"title":"Title","detail":"Advice"}]} -->'
    return [
      translate(language, 'prompts.reportIntro'),
      translate(language, 'prompts.reportGoal', { goal: cleanGoal }),
      translate(language, 'prompts.reportStyle', { rule: create }),
      translate(language, 'prompts.reportJsonLead'),
      sampleJson,
      translate(language, 'prompts.reportEmpty', { rule: advisory })
    ].join('\n')
  }
  const createRule = opts?.allowCreatePages
    ? '可包含值得新建的对比页/综合页提案。'
    : '聚焦现有知识库页面的修正、合并或增量融合。'
  const advisoryRule = opts?.hasAdvisories
    ? '缺少 raw/ 一手资料的知识盲区或待调研建议只能放入 advisories（只读参考），严禁列入 items。'
    : '若存在暂不宜直接改库的参考建议，可放入 advisories（只读参考），不要混入可执行 items。'

  return [
    '先阅读 claude.md 和 index.md。',
    '【阶段 1：只读方案报告 · 硬性约束】',
    '1. 本阶段严格只读：严禁创建、修改、移动或删除任何文件（包括 wiki/、index.md、log.md 与 raw/）。',
    `2. 任务目标：${cleanGoal}`,
    `3. 报告要求：直接给极简结论，严禁寒暄、方法论铺垫或大段复述原文。${createRule}`,
    '4. 必须在回复最末尾单独另起一行输出如下结构化 JSON 注释块（不要放进代码块，字段尽量精简到 1 句话）：',
    '<!-- opencode-proposal: {"summary":"一句话总览（如：发现 3 处冲突，涉及 4 个页面）","items":[{"id":"1","title":"简短标题","pages":["wiki/...md"],"reason":"1句话原因","action":"1句话拟改法"}],"advisories":[{"title":"只读参考标题","detail":"1句话建议"}]} -->',
    `5. 若未发现需要改动的问题，items 返回空数组 []；${advisoryRule}`
  ].join('\n')
}

export function stripProposalMarker(rawMarkdown: string): string {
  if (!rawMarkdown) return ''
  let out = rawMarkdown
  const blocks = findProposalBlocks(rawMarkdown)
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    out = out.slice(0, b.fullStart) + out.slice(b.fullEnd)
  }
  return out
    .replace(PROPOSAL_FENCED_RE, '')
    .replace(PROPOSAL_COMMENT_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asCleanStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function normalizeProposalItems(raw: unknown): OpenCodeProposalItem[] {
  if (!Array.isArray(raw)) return []
  const items: OpenCodeProposalItem[] = []
  const usedIds = new Set<string>()
  for (let i = 0; i < raw.length; i++) {
    const obj = asObj(raw[i])
    if (!obj) continue
    const title = asCleanStr(obj.title)
    const reason = asCleanStr(obj.reason)
    const action = asCleanStr(obj.action)
    if (!title && !action) continue
    let id = asCleanStr(obj.id) || String(i + 1)
    while (usedIds.has(id)) {
      id = `${id}-${i + 1}`
    }
    usedIds.add(id)
    const pages = Array.isArray(obj.pages)
      ? Array.from(
          new Set(
            obj.pages
              .map((p) => asCleanStr(p))
              .filter(Boolean)
          )
        )
      : []
    items.push({
      id,
      title: title || `建议修改项 ${items.length + 1}`,
      pages,
      reason: reason || '与知识库当前结构或语义规范存在改进空间',
      action: action || title
    })
  }
  return items
}

function normalizeAdvisories(raw: unknown): OpenCodeProposalAdvisory[] {
  if (!Array.isArray(raw)) return []
  const list: OpenCodeProposalAdvisory[] = []
  for (const entry of raw) {
    const obj = asObj(entry)
    if (!obj) continue
    const title = asCleanStr(obj.title)
    const detail = asCleanStr(obj.detail)
    if (!title && !detail) continue
    list.push({
      title: title || '参考建议',
      detail: detail || title
    })
  }
  return list
}

function extractFallbackSummary(cleanMarkdown: string): string {
  if (!cleanMarkdown.trim()) return ''
  const blocks = cleanMarkdown
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)

  for (const block of blocks) {
    if (block.startsWith('```') || /^---+$/.test(block)) continue
    const cleaned = block
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .replace(/^[-*+]\s+/gm, '')
      .replace(/^\d+\.\s+/gm, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleaned) continue
    if (cleaned.length <= 140) return cleaned
    return `${cleaned.slice(0, 140).trimEnd()}…`
  }
  return ''
}

function parseProposalJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    let corrected = ''
    let inString = false
    let escaped = false
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
      } else if (char === '"') {
        inString = true
      } else if (char === ',') {
        let next = i + 1
        while (/\s/.test(text[next] ?? '')) next++
        if (text[next] === '}' || text[next] === ']') continue
      }
      corrected += char
    }
    return JSON.parse(corrected)
  }
}

export function parseProposalReport(rawMarkdown: string): OpenCodeProposalReport {
  const blocks = findProposalBlocks(rawMarkdown)
  const candidates: string[] = blocks.map((b) => b.jsonText)

  if (candidates.length === 0) {
    for (const match of rawMarkdown.matchAll(PROPOSAL_COMMENT_RE)) {
      if (match[1]) candidates.push(match[1].trim())
    }
  }

  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const parsed = parseProposalJson(candidates[i])
      const obj = asObj(parsed)
      if (!obj) continue
      const items = normalizeProposalItems(obj.items)
      const advisories = normalizeAdvisories(obj.advisories)
      const rawSummary = asCleanStr(obj.summary)
      const summary =
        rawSummary ||
        (items.length === 0
          ? '当前检查未发现需要修改的问题'
          : `共发现 ${items.length} 项待确认的修改建议`)
      return {
        source: 'structured',
        summary,
        items,
        advisories,
        cleanMarkdown: stripProposalMarker(rawMarkdown)
      }
    } catch {
      // Try earlier candidate if malformed JSON
    }
  }

  const stripped = stripProposalMarker(rawMarkdown)
  let cleanMarkdown = rawMarkdown.trim()
  if (!stripped && cleanMarkdown) {
    const maxRun = [...cleanMarkdown.matchAll(/~+/g)].reduce((max, [run]) => Math.max(max, run.length), 2)
    const fence = '~'.repeat(maxRun + 1)
    cleanMarkdown = `${fence}\n${cleanMarkdown}\n${fence}`
  }
  return {
    source: 'fallback',
    summary: extractFallbackSummary(stripped),
    items: [],
    advisories: [],
    cleanMarkdown
  }
}

export function buildExecutePrompt(
  sourceRun: Pick<OpenCodeRun, 'title' | 'reportMarkdown' | 'output'>,
  parsed: OpenCodeProposalReport,
  selection: OpenCodeExecuteSelection
): string {
  const extraNotes = selection.extraNotes?.trim()
  const lines: string[] = [
    '先阅读 claude.md 和 index.md。',
    '【阶段 2：按已确认方案执行 · 硬性约束】',
    '1. 严禁修改、移动或删除 raw/ 目录下的任何文件。',
    '2. 执行每项修改前，先核对磁盘上对应文件的最新实际内容；若与提案不符则跳过并在最后说明。',
    '3. 若涉及同义页面合并，务必同步更新站内相关 [[双链]]，并将被合并旧页标记 archived: true。',
    '4. 修改已有结论或数据时，请在页面变更历史中保留旧口径记录。',
    '5. 严禁将“只读参考建议（如缺少一手资料的知识盲区）”凭空编造写入知识库。',
    '6. 全部修改完成后，同步更新 index.md 并按 claude.md 倒序规则追加 log.md；最后仅输出 1 句话总结与简明变更清单。'
  ]

  if (parsed.source === 'structured') {
    const selectedSet = new Set(selection.selectedItemIds ?? parsed.items.map((it) => it.id))
    const selectedItems = parsed.items.filter((it) => selectedSet.has(it.id))
    const skippedItems = parsed.items.filter((it) => !selectedSet.has(it.id))

    lines.push('', `来源任务：${sourceRun.title}`, '【本次已确认执行以下条目（仅执行这几项）】')
    for (const item of selectedItems) {
      const pageHint = item.pages.length > 0 ? `（涉及：${item.pages.join('、')}）` : ''
      lines.push(`- [${item.id}] ${item.title}${pageHint}\n  原因：${item.reason}\n  拟改法：${item.action}`)
    }

    if (skippedItems.length > 0) {
      lines.push('', '【以下条目已被用户取消，本次严禁改动】')
      for (const item of skippedItems) {
        lines.push(`- [${item.id}] ${item.title}`)
      }
    }

    if (parsed.advisories.length > 0) {
      lines.push('', '【以下为只读参考建议，严禁自行编造写入】')
      for (const adv of parsed.advisories) {
        lines.push(`- ${adv.title}：${adv.detail}`)
      }
    }
  } else {
    const body = (parsed.cleanMarkdown || stripProposalMarker(sourceRun.reportMarkdown ?? sourceRun.output ?? '')).trim()
    const truncated =
      body.length > MAX_FALLBACK_REPORT_CHARS
        ? `${body.slice(0, MAX_FALLBACK_REPORT_CHARS)}\n\n...（报告过长，已截断尾部）`
        : body
    lines.push('', `来源任务：${sourceRun.title}`, '【请严格按以下确认报告中的有效修改建议执行】', truncated)
  }

  if (extraNotes) {
    lines.push('', `【用户补充要求（优先级最高）】\n${extraNotes}`)
  }

  return lines.join('\n')
}
