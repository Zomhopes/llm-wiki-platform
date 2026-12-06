export function buildClaudeMd(vaultName: string, today: string): string {
  return `# ${vaultName} 行为契约

> 本文件是 LLM 每次会话开始时的**唯一行为契约（第一跳）**：先读本文件，再读 \`index.md\`，然后开始工作。
> \`SCHEMA.md\` 仅作详细参考手册（两者冲突时一律以本文件与实际文件系统为准）。
> 初始化日期：${today}（v2.2）

---

## 仓库结构

\`\`\`
${vaultName}/
├── claude.md          ← 本文件：行为契约（会话必读）
├── SCHEMA.md          ← 详细参考手册
├── index.md           ← 内容索引（每次 ingest/新建页面后更新）
├── log.md             ← 操作日志（仅追加，日期严格倒序）
├── raw/               ← 原始资料层（只读，只有用户可增删改）
├── wiki/              ← 知识库层（LLM 与平台算法维护）
│   ├── maps/          ← 导航与索引页（type: internal，图谱可按 -tag:#wiki/internal 过滤）
│   ├── entities/      ← 实体页：人、组织、产品、工具
│   ├── concepts/      ← 概念页：原理、方法论、技术术语
│   ├── sources/       ← 来源摘要页
│   ├── comparisons/   ← 对比分析页
│   ├── synthesis/     ← 综合分析页
│   └── queries/       ← 问答回写页
└── scripts/           ← 校验脚本（broken-link-detector.py、wiki-health-check.py）
\`\`\`

---

## 铁律

1. **\`index.md\` 和 \`log.md\` 只放仓库根目录**，绝不放 \`wiki/\` 子目录下。
2. **\`log.md\` 新条目插在 header 后、第一条日期条目之前**，日期严格倒序。
3. **\`raw/\` 对 LLM 不可变**：只读，严禁修改或删除 \`raw/\` 任何文件。
4. **断链检测必须包含 \`raw/\` 与大小写/NFC 归一**；\`log.md\` 历史条目内的断链豁免。
5. **批量修改前先快照备份**。
6. **文件名可合法含 \` #N\`、emoji、中文与点号**，去扩展名只剥尾部 \`.md\`。
7. **\`log.md\` 只记录本仓库自身的变更**，不记无关外部操作。

---

## 工作流

### Ingest
- **精选原则**：仅对高价值单篇或专题建 \`wiki/sources/\` 摘要页。
- **融合改写**：更新相关实体/概念页时优先融合改写主结构，被推翻旧口径移入「历史口径」，避免无限向下堆流水账。
- **同步收尾**：更新 \`index.md\` 并倒序追加 \`log.md\`。

### Query
读 \`index.md\` 定位 → 深入相关页面 → 综合回答并标注来源 → 满足长期价值/综合 ≥3 页/决策建议时回写 \`wiki/queries/\`。

### Lint
1. **机械检查**：运行健康与断链检测（断链、index 同步/去重/计数、frontmatter 一致性、孤儿页、过期提示）。
2. **语义体检**：跨页矛盾、同义页合并候选、值得新建的综合页、知识盲区与调研建议。
`
}

export function buildSchemaMd(today: string): string {
  return `# LLM Wiki Schema 参考手册

> 本文件为详细参考手册。日常会话行为契约以 \`claude.md\` 为准。
> 创建日期：${today}

## Frontmatter 标准

\`\`\`yaml
---
title: 页面标题
type: entity | concept | source | comparison | synthesis | query | internal
tags: [wiki/entity, tag1]
created: YYYY-MM-DD
updated: YYYY-MM-DD
sources:
  - "来源页面名"
confidence: high | medium | low
# archived: true
---
\`\`\`

## Karpathy 自下而上建页原则

- **来源摘要页（\`sources/\`）**：每篇有效 \`raw/*.md\` 对应一篇摘要页。
- **实体 / 概念页**：同一对象在 **≥2 篇不同来源** 中被明确讨论时再创建独立页面；单篇出现时先列在来源页的候选概念中。
- **对比 / 综合页**：积累多来源立场或洞察时沉淀至 \`comparisons/\` 或 \`synthesis/\`。
`
}

export function buildInitialIndexMd(vaultName: string, today: string): string {
  return `# LLM Wiki 索引

> ${vaultName} · Karpathy LLM Wiki 方法论
> 最后更新：${today}

---

## 📊 知识库统计

| 类型 | 数量 | 说明 |
|------|------|------|
| 实体页 (\`entities/\`) | 0 | 人、组织、产品、工具 |
| 概念页 (\`concepts/\`) | 0 | 原理、方法论、技术术语 |
| 导航与运维 (\`maps/\` + 根) | 0 | 主题导航页、索引页（\`type: internal\`） |
| 来源页 (\`sources/\`, 活跃) | 0 | 原始资料摘要 |
| 对比页 (\`comparisons/\`) | 0 | 跨来源对比分析 |
| 综合页 (\`synthesis/\`) | 0 | 全局性洞察与趋势 |
| 查询页 (\`queries/\`) | 0 | 有价值的问答回写 |
| 已归档 (\`archived: true\`) | 0 | 过时/已淘汰页面（保留不删） |
| **总计** | **0** | 活跃 0 + 归档 0 |

---

## 👤 Entities (0)

---

## 🔬 Concepts (0)

---

## 🗺️ Maps & Internal (0)

---

## 📚 Sources (0 活跃)

---

## ⚖️ Comparisons (0)

---

## 🧠 Synthesis (0)

---

## 💬 Queries (0)

---

## 📦 Archived (0)

---

## 📈 运维日志

最近操作记录见 [[log]]
`
}

export function buildInitialLogMd(vaultName: string, today: string): string {
  return `---
title: LLM Wiki Log
description: Append-only chronological record of wiki operations.
---

## [${today}] init | 初始化 ${vaultName} 知识库骨架

- 由 LLM Wiki Platform 自动创建标准目录结构（\`raw/\`、\`wiki/\`、\`claude.md\`、\`SCHEMA.md\`、\`index.md\`、\`log.md\`、\`scripts/\`）
- 影响页面数：4
`
}

export const BROKEN_LINK_DETECTOR_PY = `#!/usr/bin/env python3
"""broken-link-detector — LLM Wiki 断链检测（v5）"""
import os, re, sys, unicodedata
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VAULT = os.path.dirname(ROOT)
EXTS = ['.md', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '']
PLACEHOLDER = ('...', 'XXX', '图片名', '对话记录-XXX')
LINK_RE = re.compile(r'\\[\\[([^\\]|]+?)(?:\\|([^\\]]*))?\\]\\]')
CODE_RE = re.compile(r'\`\`\`.*?\`\`\`', re.S)

def norm(s): return unicodedata.normalize('NFC', s).lower()
def strip_md(s): return s[:-3] if s.lower().endswith('.md') else s

def build_basename_index():
    idx = {}
    roots = [ROOT]
    if os.path.isdir(os.path.join(VAULT, '.obsidian')):
        roots.append(VAULT)
    for root_dir in roots:
        if not os.path.isdir(root_dir): continue
        for base, dirs, files in os.walk(root_dir):
            dirs[:] = [d for d in dirs if d not in ('.git', '.obsidian')]
            for f in files:
                if f.lower().endswith('.md'):
                    idx.setdefault(norm(strip_md(f)), os.path.join(base, f))
    return idx

def try_path(t):
    nt = unicodedata.normalize('NFC', t.strip())
    if not nt:
        return False
    roots = [ROOT]
    if os.path.isdir(os.path.join(VAULT, '.obsidian')):
        roots.append(VAULT)
    for root in roots:
        for ext in EXTS:
            cand = os.path.join(root, nt + ext)
            if os.path.isfile(cand):
                return True
        if os.path.isfile(os.path.join(root, nt)):
            return True
    return False

def main():
    bidx = build_basename_index()
    def resolves(raw):
        t = raw.strip()
        if '/' not in t and norm(strip_md(t)) in bidx: return True
        if try_path(t): return True
        if '#' in t:
            head = t.split('#')[0].strip()
            if '/' not in head and norm(strip_md(head)) in bidx: return True
            if try_path(head): return True
        return False

    broken, checked = [], 0
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d != '.git']
        for f in sorted(files):
            if not f.endswith('.md'): continue
            rel = os.path.relpath(os.path.join(base, f), ROOT)
            if rel.startswith('raw' + os.sep): continue
            text = CODE_RE.sub('', open(os.path.join(base, f), encoding='utf-8', errors='replace').read())
            for m in LINK_RE.finditer(text):
                raw = m.group(1)
                if any(p in raw for p in PLACEHOLDER): continue
                checked += 1
                if not resolves(raw) and rel.lower() != 'log.md': broken.append((rel, raw.strip()))
    print(f"checked={checked} broken={len(broken)} layer=maintained")
    for rel, t in broken: print(f"BROKEN|{rel}|{t[:100]}")
    return 1 if broken else 0

if __name__ == '__main__':
    sys.exit(main())
`

export const WIKI_HEALTH_CHECK_PY = `#!/usr/bin/env python3
"""wiki-health-check — LLM Wiki 结构健康检查脚本"""
import os, re, sys, unicodedata
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WIKI = os.path.join(ROOT, "wiki")
INDEX_MD = os.path.join(ROOT, "index.md")
DIR_TO_TYPE = {"entities": "entity", "concepts": "concept", "sources": "source", "comparisons": "comparison", "synthesis": "synthesis", "queries": "query", "maps": "internal", "": "internal"}

def norm(s): return unicodedata.normalize("NFC", s.strip())

def main():
    errors, total, archived = [], 0, 0
    for base, dirs, files in os.walk(WIKI):
        for f in sorted(files):
            if not f.endswith(".md"): continue
            total += 1
            rel = os.path.relpath(os.path.join(base, f), WIKI)
            text = open(os.path.join(base, f), encoding="utf-8", errors="replace").read()
            m = re.match(r"^---\\r?\\n(.*?)\\r?\\n---", text, re.S)
            if not m:
                errors.append(f"FM_MISSING|{rel}")
            elif re.search(r"^archived:\\s*true\\b", m.group(1), re.M):
                archived += 1
    print(f"wiki_total={total} active={total - archived} archived={archived} errors={len(errors)}")
    return 1 if errors else 0

if __name__ == "__main__":
    sys.exit(main())
`
