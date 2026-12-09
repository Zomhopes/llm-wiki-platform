# LLM Wiki Platform

[English](./README.md) | 简体中文

全自包含的 **macOS（Apple Silicon `arm64`）** 与 **Windows（`x64`）** 本地个人知识库运维与编排桌面平台。

基于 **「本地算法主干（0 Token · 毫秒级）+ 内置 [OpenCode](https://github.com/anomalyco/opencode) AI 引擎（按需显式触发）」** 双引擎架构，并深度集成 **[Milkdown](https://github.com/Milkdown/milkdown)**（`@milkdown/crepe`）所见即所得编辑器，兼容 Karpathy LLM Wiki v2.2 知识库目录规范与 Obsidian Vault，在保证隐私安全与零后台 Token 消耗的前提下，实现 `raw/` 原始资料自动摄取、方案 A 级联清理、断链/健康体检、所见即所得双模编辑与 AI 深度精修。

---

## 核心特性

### 1. 本地算法主干（0 Token · 毫秒级确定性运行）
- **多工作区与骨架生成**：支持导入已有 Obsidian 知识库，或在指定目录一键生成完整 Karpathy LLM Wiki v2.2 骨架（`raw/`、`wiki/` 七大分区、`claude.md`、`SCHEMA.md`、`index.md`、`log.md`、`scripts/*.py` 及可选 `git init`）。
- **`raw/*.md` 原生递归监听与增量联动**：
  - 使用 macOS 原生递归 `fs.watch(..., { recursive: true, persistent: false })` 监听 `raw/` 与 `wiki/`（全库仅 2 个句柄，彻底避免数千子目录导致 `Cmd + Q` 阻塞挂死）。
  - 支持 **自动防抖联动** 与 **手动暂存队列** 双模式、3 秒自操作防回环抑制、可配置等待防抖时间（2/5/10/30 秒）与大批量变更溢出暂停保护（默认 20 个，可自定义）。
  - 新增或修改 `raw/*.md` 自动生成 `wiki/sources/` 来源摘要页（避免覆写手写源页），按词边界匹配向关联实体/概念页插入 `<!-- src:... -->` 锚点，并在修改后自动回收过期旧锚点。
- **多源资料摄取与原件归档（`v1.0.13+`）**：
  - 支持直接**抓取公开网页 URL**（轻量 HTTP `fetch` + DNS 级 SSRF 拦截，遇 JS 动态渲染 SPA 自动降级至独立沙箱隐藏窗口提取）以及拖入/选择本地 **PDF / DOCX / PPTX / XLSX / HTML / TXT** 一键转换为带标准 YAML Frontmatter 的 `raw/*.md`（单文件/URL 先预览微调，多文件批量直转汇总，重名自动递增防覆盖）。
  - 本地文档原件自动归档至 `raw/_attachments/`（系统级固定忽略监听与扫描），支持一键打开/定位原件，并在方案 A 删除预览与回收站恢复中提供原件共享检测与可选同步软删/恢复。
- **方案 A 级联删除与老页安全防护**：支持新建 `raw/*.md` 防重名静默覆写保护；删除 `raw/*.md` 时自动软删至平台回收站，按用户自定义忽略目录过滤后安全清理单源 `wiki/sources/` 页（防止跨子目录同名误删）与对应 `<!-- src:... -->` 锚点块；**对无锚点的老页面残句绝不盲删**，标记交由 AI 语义精修处理。
- **内置体检与本地检索**：
  - **断链检测 v5**（四重防护、同页 `#锚点` 与相对 `wiki/` 路径兼容、路径穿越拦截）、Frontmatter/类型结构健康检查、同名页感知孤儿页识别（自动豁免 `wiki/sources/` 来源页与 `wiki/maps/` 导航图页）、启发式同义合并候选（过滤版本变体并支持高关联出链跨语言召回）、覆盖率盲区分析。
  - **本地 BM25 中英文全文检索与独立 Worker 线程**：剥离 Frontmatter 噪声、支持 `C++`/`C#` 等符号词与中文 bigram/unigram 差异加权；BM25 检索与健康体检均运行在常驻 Node `worker_threads` 线程（`wiki-worker.ts`）中，配合按库写盘/监听失效与 `mtimeMs/size` 增量内存缓存，大库检索不阻塞主界面。
  - **`index.md` Diff 同步与独立「变更日志」页**：支持 `index.md` Diff 同步预览（保留同名页手工简介与自定义区块）与一键更新；提供独立「变更日志」页面（`log.md` 全量按月倒序展示、关键词/类型/月份筛选、双链与路径点击预览、`log.md` 原文查看、写前自动快照与输入清洗校验，严格按时间倒序追加）。

### 2. 内置双模编辑器（Milkdown Crepe + CodeMirror 6）
- **所见即所得 ↔ Markdown 源码双向同步与按需懒加载**：支持在设置中心指定默认打开模式（`Crepe` 所见即所得或 `CodeMirror 6` 源码模式），两大编辑器内核与非首屏页面均采用按需懒加载以降低前台内存占用；切换模式实时同步防丢稿，切页、切换工作区或关窗时均具备未保存内容保护。
- **Obsidian 语法无损兼容**：通过共享层 `src/shared/markdown-syntax.ts` 与 `markdown-codec.ts` 拆分顶部 YAML Properties 与正文，保障 Crepe ↔ 源码模式双向切换与保存均无损保留 `[[双链]]`、`![[图片]]` 与 `<!-- src:... -->` 来源锚点，并对非法 YAML Frontmatter 提供切模保护。
- **日常写作体验**：Obsidian 风格属性栏、`Cmd + S` 快捷保存、外部文件修改冲突提醒与一键重载、`wiki-asset://` 主进程媒体白名单安全解码（兼容中文路径）渲染，以及支持一键在外部软件（Obsidian / VS Code / Cursor / Typora）中打开。

### 3. 内置 OpenCode AI 引擎（按需显式触发）
- **严格零隐式消耗**：支持封装或在线下载官方 `opencode`（`resources/bin/opencode`），绝不在后台静默触发，仅由用户手动派发或点击按钮后非交互运行（`opencode run --standalone --format json ... -- "<prompt>"`），同一时刻单任务串行运行并按工作区隔离历史记录。
- **自带 330+ 服务商目录与自定义网关**：直接展示 OpenCode 内置的 330+ 标准服务商（含 OpenCode Zen、OpenAI、Anthropic、Google、DeepSeek、OpenRouter、阿里云百炼、火山引擎、月之暗面 Kimi、智谱 AI / Z.AI、MiniMax、硅基流动、LMStudio 等），支持中英文别名搜索、多服务商 API Key 隔离共存，以及添加自定义 OpenAI / Anthropic / Google 兼容中转站。
- **双路「检测模型列表」与一键默认**：支持填写 Key 后未保存直接测活——**远程直连 `/models` 实时鉴权**（兼容 OpenAI `Bearer`、Anthropic `x-api-key`、Google `x-goog-api-key` / `?key=`）与 **隔离配置执行 `opencode models --standalone`** 双路融合去重，点击即可设为默认模型（远程/中转站新模型自动登记至 `provider.<id>.models`）。
- **4 个只读锁定内置任务 + 两段式精简方案确认**：内置「语义纠错与矛盾排查」「知识去重与结构整理」「新资料深度融合」「知识盲区与综合页提案」4 套不可修改的锁定任务，支持在「AI 协作任务」页「+ 添加任务」管理自定义任务；全站所有 AI 协作入口均强制先只读生成（阶段 1 引擎权限层隔离禁用 `edit`/`bash` 且不传 `--auto`）「一句话总览 + 逐条精简提案卡片（涉及页面 / 原因 / 改法）」报告，由用户逐条勾选确认后再执行修改；阶段 2 执行（含失败重试）前后自动生成精准维护层快照（仅包含本次改动原文件与新建文件清单，不误伤其他手改页面）并暂停自动联动、互斥本地并发写入，支持一键撤销回滚。

### 4. 统一系统设置中心与数据安全隔离
- **统一系统设置页（`Cmd + ,`）**：5 大分组覆盖**界面多语言切换（简体中文 / English，即时生效且联动托盘/通知/弹窗）**、浅色/深色/跟随系统三态主题、关闭窗口收进顶部菜单栏托盘并释放界面内存（销毁渲染窗口仅留后台托盘低内存监听，有未保存草稿时弹窗保护）、开机自启、系统通知开关、启动默认页、工作区管理（改名/移除不删磁盘）、外部打开软件、快照上限清理、清空运行历史与 **3 次递进确认清空回收站**。
- **隐私与写保护红线**：
  - 维护层接口严禁写入 `raw/` 目录，所有写盘操作全部通过 `globalWriteQueue` 串行队列执行并统一原子落盘，AI 阶段 2 执行期间与本地写入串行互斥；渲染进程启用 `sandbox: true`、严格限制 `will-navigate`；事务快照支持回滚时同步清理新建文件。
  - 所有平台配置（`settings.json`）、OpenCode 密钥与配置（`opencode/opencode.json`）、自定义模板（`opencode/templates.json`）、写前快照（`backups/`）、软删回收站（`trash/`）与运行日志（`runs/`）均独立存放在 `~/Library/Application Support/llm-wiki-platform/`，**绝不写入用户知识库目录**。
  - 回滚依赖平台自带事务快照与回收站，绝不替用户知识库自动执行 `git commit`（仅保留手动提交按钮）。

---

## 下载安装（macOS Apple Silicon `arm64` & Windows `x64`）

### macOS（Apple Silicon `arm64`）
1. 前往 [GitHub Releases](https://github.com/Zomhopes/llm-wiki-platform/releases) 下载 `LLM Wiki Platform-<version>-arm64.dmg`（由 GitHub Actions 云端自动构建并附带 `.sha256` 校验文件）。
2. 将 **LLM Wiki Platform.app** 拖入 `/Applications`。
3. **首次打开未签名应用提示处理**：因目前未配置付费 Apple Developer 签名公证（`identity: null`），首次打开如遇 macOS Gatekeeper 提示「无法验证开发者」或「已损坏」，请在终端执行一次以下命令：
   ```bash
   xattr -cr "/Applications/LLM Wiki Platform.app"
   ```

### Windows（`x64`）
1. 前往 [GitHub Releases](https://github.com/Zomhopes/llm-wiki-platform/releases) 下载 `LLM Wiki Platform Setup <version>-x64.exe`（全自包含 NSIS 安装包，已内置 `opencode.exe`、`ripgrep` 与 `MinGit`）。
2. 如遇 Windows SmartScreen 未签名提示，点击「更多信息 → 仍要运行」即可。
3. 可在 PowerShell 中运行 `Get-FileHash "LLM Wiki Platform Setup <version>-x64.exe" -Algorithm SHA256` 对照 `.sha256` 文件校验完整性。

---

## 界面导览与快捷键

| 导航页面 | 核心职责 |
| :--- | :--- |
| **运维总览** | 全库页面分类统计、`raw/` 摄取状态、待提交快照提示、最近 `log.md` 流水与手动 Git 提交 |
| **知识编辑器** | 左侧页面筛选树 + 中央 Milkdown Crepe / CodeMirror 6 双模编辑器 + 右侧大纲与双向链面板 |
| **Raw 资料库** | `raw/` 目录树、网页 URL 抓取、PDF / Office / HTML / TXT / `.md` 拖拽与批量转存、原件归档（`raw/_attachments/`）、外部变更扫描、同步队列控制与方案 A 删除影响预览 |
| **体检中心** | 断链检测 v5、Frontmatter/结构健康问题、孤儿页归档、同义合并候选与覆盖率盲区分析 |
| **Index 同步** | 对比磁盘目录生成 `index.md` 统一 Diff 预览，一键写前快照并同步更新 `index.md` 与 `log.md` |
| **变更日志** | 全量 `log.md` 按月倒序展示、关键词/类型/月份筛选、双链直达预览、`log.md` 原文查看与手动记录 |
| **AI 协作任务** | 展示当前默认模型与服务商状态、4 个锁定内置任务与自定义任务管理、两段式精简提案勾选确认、执行结果 Diff 与一键回滚 |
| **系统设置** | 全应用 5 大设置分区（通用与外观 / 知识库与同步 / 编辑器偏好 / OpenCode 引擎与模型 / 数据安全与维护） |

**常用快捷键**：
- `Cmd + S`：在编辑器中保存当前页面（写前自动创建快照）
- `Cmd + ,`：打开「系统设置」页
- `Cmd + Q`：彻底退出应用（中止活跃任务、释放文件监听并退出托盘）

---

## 环境要求与源码构建

### 环境要求
- macOS（Apple Silicon `arm64`）或 Windows（`x64`）
- Node.js 22+ & pnpm

> **说明**：为控制仓库体积，Git 仓库未包含上游源码目录（`opencode-dev/`、`milkdown/`）、打包产物（`release/`）以及 200+ MB 的 `resources/bin/opencode` 二进制。克隆后即可直接运行 `pnpm run dev` 体验本地知识库功能；如需内置 AI 引擎与完整安装包打包，先运行 `pnpm run fetch:opencode` 拉取官方二进制即可。

```bash
# 1. 安装依赖
pnpm install

# 2. （可选）从官方 OpenCode Releases 下载对应平台二进制至 resources/bin/
pnpm run fetch:opencode

# 3. 开发模式启动 Electron 应用
pnpm run dev

# 4. 类型检查、静态规则检查、生产构建、单元测试与 Electron E2E 冒烟
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm test
pnpm run test:e2e

# 5. 编译并打包安装包（产物输出在 release/ 目录）
pnpm run dist:mac   # macOS arm64 DMG
pnpm run dist:win   # Windows x64 NSIS Setup.exe
```

---

## 核心上游项目与致谢

本项目的实现离不开优秀开源项目的支持，在此向深度集成的两大核心上游项目的原作者与社区贡献者致以诚挚感谢：

- **[OpenCode](https://github.com/anomalyco/opencode)**（`MIT License`）— 由 **[Anomaly](https://github.com/anomalyco)** 团队及开源社区贡献者打造。为本项目提供内置按需 AI 协作引擎（`opencode` CLI）、权限隔离的两段式提案工作流以及 330+ 内置服务商目录。
- **[Milkdown](https://github.com/Milkdown/milkdown)**（`MIT License`）— 由 **[Saul Mirone](https://github.com/Saul-Mirone)** 及开源社区贡献者打造。通过 `@milkdown/crepe` 为本项目提供优雅、流畅的所见即所得 Markdown 编辑体验，并与 CodeMirror 6 共同组成双模编辑器。
- **[Defuddle](https://github.com/kepano/defuddle)**（`MIT License`）— 由 **[Steph Ango (`kepano`)](https://github.com/kepano)** 及社区贡献者打造。为本项目提供现代网页与 HTML 正文提取转 Markdown 能力，并与 **[Mammoth](https://github.com/mwilliamson/mammoth.js)**、**[unpdf](https://github.com/unjs/unpdf)**、**[Turndown](https://github.com/mixmark-io/turndown)**、**[JSZip](https://github.com/Stuk/jszip)** 共同组成零 Token 本地多源文档转换引擎。

同时感谢：
- **Andrej Karpathy** 提出的 **LLM Wiki** 个人知识库工作流理念。

---

## 开源协议与更多文档

- 本项目基于 [MIT License](./LICENSE) 开源。
- 完整更新日志见 [CHANGELOG.zh-CN.md](./CHANGELOG.zh-CN.md)（英文版见 [CHANGELOG.md](./CHANGELOG.md)，当前版本 `v1.0.18`）。
- 架构边界与开发维护规范见 [AGENTS.md](./AGENTS.md)。
