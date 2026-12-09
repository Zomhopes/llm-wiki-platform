# 更新日志（CHANGELOG）

> 英文版见 [CHANGELOG.md](./CHANGELOG.md)。

## [1.0.18] - 2026-12-09

### 性能与架构

- **检索与体检中心移出主进程（`worker_threads`）**：
  - 将 `wiki:searchBM25` 与 `health:run` 从 Electron 主线程迁至独立常驻工作线程（`out/main/wiki-worker.js`），通过 `WikiWorkerClient` 提供单请求超时保护、异常自动重建与退出前 `dispose()` 清理，消除大知识库下的主进程卡顿风险。
  - 为 BM25 索引新增按库失效标记（`invalidateVaultBm25Cache`）与 30 秒保底刷新窗口：未发生写盘或外部变更时跳过 `walkMarkdownFiles` 与逐文件 `statSync` 全量扫描，直接内存评分。
  - 新增 `tests/wiki-worker.test.ts` 真实工作线程集成测试，并将 `out/main/wiki-worker.js` 纳入 `tests/bundle-cjs-smoke.test.ts` 外部依赖冒烟校验。

### 修复与双语完善

- **修复缩进代码块内图片嵌入被改坏的回归**：
  - 为 `transformOutsideCode()` 增加可选 `includeIndented` 参数并在 `preprocessWikilinkImages()` 中启用，跳过 4 空格缩进代码块中的 `![[a.png]]` 示例（避免经 Milkdown 序列化为围栏代码块后永久残留 `wiki-asset://` 链接），同时保持嵌套列表 4 空格续行的正常往返还原。
- **主进程服务层 72 处中文报错全面国际化**：
  - 新增 `src/main/services/main-i18n.ts` 并与主进程语言切换保持同步，将 `opencode-manager`、`safety`、`workspace`、`wiki-engine`、`raw-ingest`、`raw-manager` 中全部 72 处硬编码中文 `new Error(...)` 迁入 `zh-CN` / `en` 双语字典，消除英文界面下的中文报错泄露。
  - 在 `tests/i18n.test.ts` 新增基于 TypeScript AST 的静态防回归扫描与英文运行时报错校验。

### 质量保障与 CI

- **ESLint（`react-hooks`）、Windows CI 矩阵与 Electron E2E 冒烟**：
  - 引入精简 ESLint 9 Flat Config（`eslint.config.mjs`）与 `pnpm run lint`，强制校验 `react-hooks/rules-of-hooks` 防止 Hooks 顺序白屏回归。
  - 扩展 `.github/workflows/ci.yml` 为 `[macos-latest, windows-latest]` 双平台矩阵，并调整为先构建再跑单测，使 CJS 产物检查与 Worker 集成测试在双平台 CI 全量生效。
  - 新增基于 Playwright `_electron` 的端到端冒烟测试（`pnpm run test:e2e`，`e2e/smoke.spec.ts`），在隔离临时目录与临时库中自动验证首屏无白屏零报错、Wiki 页面加载及 Crepe ↔ 源码双模编辑保存无损，并接入 macOS CI 流水线。

## [1.0.17] - 2026-12-06

### 修复与加固

- **OpenCode 在线更新与快照稳定性**：
  - 将在线更新解压重构为流式写临时文件（解压体积上限提升至 512 MiB），彻底修复 Windows 端 `opencode.exe`（258 MiB）超过 256 MiB 缓冲上限导致热更新 100% 失败的问题，并恢复 Windows `System32\tar.exe` 优先定位与 PowerShell 安全解压兜底。
  - 加固任务取消收尾逻辑，确保 Windows `taskkill` 竞态异常不会跳过阶段 2 回滚快照生成与差异统计。
  - 修复维护备份基线采集过早拒绝 `wiki/` 非 `.md` 图片软链或 `scripts/node_modules` 软链的问题；为 `rebuildFromSource()` 补齐活跃任务锁校验；修复 `extractReportSummary()` 未跳过 `~~~` 围栏、`wrapReportPrompt()` 中文模式 JSON 示例占位符退化为英文，以及按工作区清空历史时无法清除旧版无 `workspaceId` 记录的问题。
- **编辑器与 Markdown 无损往返**：
  - 修复 Crepe 模式下停止输入 200ms 内按 `Cmd/Ctrl+S` 保存后因防抖回调未比对 `savingMdRef` / `lastSavedMdRef` 导致重新变脏或卡在「未保存」的问题。
  - 修复含括号的图片文件名（如 `![[raw/assets/screenshot (1).png]]`）在 Crepe 往返后被截断损坏以及 Windows 反斜杠图片路径 404 的问题。
  - 修复 `transformOutsideCode` 误将嵌套列表 4 空格续行段落当作缩进代码块导致双链/图片转义残留损坏的问题，并归并含行内代码标题提取出的连续空白。
- **主进程并发、安全落盘与跨平台边界**：
  - 在 `queueWorkspaceWrite` 执行前二次校验工作区存活与目录存在，并在 `workspace:remove` 前排空写队列，杜绝向已移除工作区落盘重建目录。
  - 为 `before-quit` 等待 OpenCode 退出增加 5 秒超时兜底，防止子进程占住管道导致应用永久无法退出。
  - 修复 Windows 外部编辑器 URI 丢失 UNC 主机名的问题，为 `shell.openPath` 兜底补充安全文档/媒体扩展名白名单；修复 macOS NFD 文件名在 `resolveWikiAsset` 中的 404 问题；补齐 `scripts/fetch-opencode.mjs` 异常时的 staging 临时文件清理。
  - 修复 `softDeleteRawFile` 附件移动失败时误写虚假元数据并在 `meta.json` 写失败时尽力回滚；为 `moveFileSafe` 同卷路径补齐 Windows 锁重试与覆盖保护；修复 `commitSnapshot` 裁剪快照未保护当前快照及未隔离异常的问题；为 `restoreSnapshot` 预检补齐目录冲突拦截，并兼容 Windows 覆写只读文件。
- **Raw 摄取、同步与界面交互回归**：
  - 为 DOCX（`mammoth`）转换补齐 50 MB ZIP 解压体积上限校验；为 SPA 隐藏浏览器抓取增加单响应 10 MB 与总请求 200 次上限，并改用串行复用的固定内存分区 `ingest-isolated` 消除 Electron `Session` 泄漏。
  - 修复 XLSX `workbook.xml.rels` 对 Windows 反斜杠路径、XML 命名空间前缀及大小写路径的兼容；修复 `sanitizeFileBaseName` 截断含句点标题（如 `1. Introduction`、`Node.js`）与未过滤 Windows 保留设备名（`CON`/`NUL` 等）的问题；补齐 `raw:importFilesBatch` 失败时的孤儿附件清理。
  - 修复 macOS/Windows 大小写不敏感文件系统下仅改大小写重命名误触发级联删库、删除 Raw 时重复剥离 frontmatter，以及 `queue` 模式下并发点击同步丢弃二次刷队的问题。
  - 修复「设置 → 工作区」操作后被踢回「常规」分组、`WikiEditorPage` 外部重载被后台 `pages` 刷新静默取消、`PageDetailDrawer` 归档期间关抽屉跳过全站刷新，以及英文模式下自定义任务与模板快捷入口遗漏语言传递的问题。

## [1.0.16] - 2026-12-06

### 修复

- OpenCode 回滚不再受差异展示上限影响，保留被修改的维护文件（含脚本）的内容和权限。备份与回收失败会明确报错，恢复时遇到同名附件会保留原回收站条目。
- 排队写盘固定使用发起操作时的知识库。OpenCode 执行前预约写锁，进程停止后才释放；模型探活会拒绝非 JSON 响应，任务历史支持按知识库清空。
- Raw 重名上传自动加后缀，文档转换限制解压体积，XLSX 按工作簿关系识别表名。网页采集使用隔离的浏览器会话，连接和跳转均校验公开地址。
- 编辑器保留属性、代码示例、图片链接和保存期间的新修改。切库后忽略旧请求返回，操作按钮防止重复提交，英文快捷任务生成英文提案。
- 打包界面增加内容安全策略，OpenCode 热更新限定官方发布下载地址，并完善 Windows 原子替换和外部编辑器调用。

## [1.0.15] - 2026-12-05

### 修复与优化
- **修复新资料提交至 `raw/` 后体检中心误报「孤儿页」的问题**：
  - 调整 `src/main/services/wiki-engine.ts` 中 `runWikiHealthCheck()` 的孤儿页判定规则：将原仅豁免 `wiki/sources/wechat/` 的特判扩展为统一豁免全部来源摘要页（`category === 'sources'` 或 `type === 'source'`）及顶层导航图页（`category === 'maps'` 或 `type === 'map'`），避免正常入库新主题资料即触发孤儿页告警。
  - `concepts/`、`entities/`、`synthesis/` 等核心知识页的无入链孤儿检测保持不变。
  - 在 `tests/wiki-engine.test.ts` 与 `tests/safety-and-sync.test.ts` 中补充来源页/导航图页豁免、同名多目标入链解析以及新主题 `raw/*.md` 自动联动体检回归测试。
- **修复 GitHub Actions Windows 构建参数解析**：
  - 将 `.github/workflows/release.yml` 与 `.github/workflows/build-windows.yml` 中的 `-c.win.signAndEditExecutable=true` 更正为兼容 `electron-builder@26` 的 `--config.win.signAndEditExecutable=true`。

## [1.0.14] - 2026-12-05

### 修复与加固
- **修复 `v1.0.13` 打包产物启动即崩溃（`ERR_PACKAGE_PATH_NOT_EXPORTED`）**：
  - 将 `src/main/services/raw-ingest.ts` 的 `defuddle/node` 导入（该子路径未导出 CommonJS `require` 条件）切换为同时支持 `import` / `require` 的 `defuddle` 主入口并统一经 `turndown` + `turndown-plugin-gfm` 输出 Markdown，彻底修复 macOS `.dmg` 与 Windows `Setup.exe` 启动即崩溃问题。
  - 新增 `tests/bundle-cjs-smoke.test.ts` 防回归测试，自动扫描构建产物 `out/main/index.js` 与 `out/preload/index.js` 中的所有外部 CommonJS `require()` 并校验可正常加载。
- **加固多源摄取与 SPA 网页抓取边界**：
  - 修复 XLSX 解析正则遇到 Excel 自闭合空样式单元格（`<c r="B2" s="2"/>`）时跨列吞并错位的问题，并增加单表最大行列上限（`2000` 行 × `200` 列）防止空白格式列膨胀。
  - 为 `decodeXmlEntities()` 增加 Unicode 码点范围校验（防 `RangeError`），并为 `unpdf` 的 `getMeta` / `extractText` 分别传入独立 `Uint8Array`。
  - 修复 SPA 隐藏窗口 `did-fail-load` 未过滤子 `iframe` 及 `ERR_ABORTED (-3)` 导致误中断网页抓取的问题，统一清理超时与渲染稳定定时器，并在 `raw:commitIngest` 写 `.md` 失败时清理本次归档的孤儿附件。

## [1.0.13] - 2026-12-05

### 新特性
- **多源资料摄取（网页 URL + PDF / DOCX / PPTX / XLSX / HTML / TXT 一键转存至 `raw/*.md`）**：
  - 新增纯 JS/TS 本地转换引擎（`src/main/services/raw-ingest.ts`），集成 `defuddle` + `linkedom`（网页/HTML 正文提取）、`mammoth` + `turndown` + GFM（DOCX 转 Markdown）、`unpdf`（PDF 文本提取与疑似纯图扫描件告警）及 `jszip`（PPTX 幻灯片与 XLSX Markdown 表格提取），零原生编译、零后台 Token 消耗。
  - 新增「抓取网页」两级抓取能力：优先轻量 HTTP `fetch`（严格校验 `http/https` 与 DNS 级内网 SSRF 拦截），遇到 JS 动态渲染 SPA 空壳时自动降级至独立内存分区的沙箱隐藏窗口渲染提取。
  - `RawManagerPage` 升级为智能双通道导入：URL 与单个非 `.md` 文档弹出 `RawIngestModal` 预览微调目标子目录、文件名与正文后入库；多文件批量拖入/选择则直接批量转换并弹出结果汇总弹窗，重名自动追加 `-2` 序号绝不静默覆盖。
- **原件归档（`raw/_attachments/`）与方案 A 删除/回收站联动**：
  - 本地文档转换入库时自动将原件归档至 `raw/_attachments/`（系统级固定忽略监听与扫描），并在生成的 `.md` Frontmatter 中写入 `attachment`；`RawManagerPage` 详情栏提供一键「打开原件」与「在文件夹中定位原件」。
  - 扩展 `previewRawDeleteImpact`、`softDeleteRawFile` 与 `restoreTrashItem`：删除影响预览自动检测该原件是否被其他 `raw/*.md` 共享引用，提供可勾选开关（无共享时默认勾选同步软删原件至回收站），在回收站抽屉恢复时亦同步还原原件。
- **Windows（`x64`）正式支持与双平台同步发行**：
  - 将 `feat/windows-x64` 全自包含 Windows 运行时支持（内置 `opencode.exe`、`ripgrep`、`MinGit`、NSIS 安装包与多尺寸 `build/icon.ico`）合入 `main`。
  - 升级 `.github/workflows/release.yml` 为 `macos-latest` + `windows-latest` 并行构建，打版本 tag 后自动同步发布 **macOS Apple Silicon (`.dmg`)** 与 **Windows `x64` (`Setup.exe`)** 双平台安装包、SHA-256 校验与双语说明。

## [1.0.12] - 2026-12-03

### 新特性
- **界面多语言支持（简体中文 + English，切换即时生效）**：
  - 构建零外部依赖、强类型 i18n 核心层（`src/shared/i18n/` + `src/renderer/i18n/I18nContext.tsx`），以 `zh-CN` 源字典为类型基准，编译期强制 `en` 字典 100% 键对齐。
  - 在「系统设置 → 通用与外观」新增**界面语言**选择器（持久化于 `userData/settings.json` 的 `language` 字段，默认 `zh-CN`），切换后无需重启即刻生效，自动同步 `<html lang>` 与日期时间格式。
  - 全量覆盖渲染进程 8 个页面、10 个组件、`App.tsx` 提示/确认框（含清空回收站第 3 步确认短语随语言切换为 `清空回收站` / `EMPTY TRASH`），并同步覆盖主进程托盘右键菜单（切换即刷新）、系统通知、未保存草稿关闭/退出确认弹窗、文件/目录选择框标题及体检/总览/AI 实时进度与模型检测诊断提示。
  - 严格隔离知识库磁盘 Markdown 格式（`index.md`、`log.md`、`wiki/*.md`、`raw/*.md` 与建库脚手架保持原样，不破坏既有正则解析与用户知识库规范），并新增 `tests/i18n.test.ts` 验证字典键、占位符、设置持久化及服务层英文输出。

## [1.0.11] - 2026-12-03

### 修复与安全加固
- **AI 协作两段式闭环与并发保护**：
  - 修复阶段 2 执行失败后点击「重试任务」错误降级为报告阶段、丢失回滚快照保护与原报告关联的问题（`OpenCodePage`、`TaskProgressDrawer`、`App.tsx`）。
  - 阶段 1（方案报告）由引擎权限层强制隔离只读：不再传 `--auto`，并通过临时隔离配置将 `edit` 与 `bash` 设为 `deny`，任务结束后自动清理临时目录。
  - 阶段 2（执行修改）运行期间暂停 `raw/` 自动防抖联动，并在主进程写入入口拦截并发操作，避免回滚快照被非 AI 改动污染。
  - 重构 `opencode-proposal.ts` 为 JSON 字符串与大括号深度状态机解析，解决提案内容含 `-->`（如 `A --> B` 或 `<!-- src:... -->`）时提前截断并泄露残缺 JSON 的问题。
  - 修复多工作区下切换工作区后顶栏与任务页状态错位、无法停止跨工作区运行中任务的问题，新增跨工作区运行横幅与一键切换/停止操作。
  - 修复已完成任务收到更新时意外折叠「查看过程」步骤列表的问题，增强提案卡片与页面标签的双向链接匹配，增加执行按钮防双击保护与快照创建异常告警展示。
- **编辑器、文件系统与总览修复**：
  - 抽离 `src/shared/markdown-syntax.ts`，修复 Milkdown Crepe 切换至源码模式时未还原 `\[\[双链\]\]`、`!\[\[图片\]\]` 与 `\<!-- src:... --\>` 转义导致保存破坏文档的问题；修复源码模式删去 Frontmatter 或存在 YAML 语法错误时切回 Crepe 的状态异常。
  - 修复 macOS 大小写不敏感文件系统下 `assertMaintenanceWritable` 对 `CLAUDE.md` / `schema.md` 误报越权导致 AI 快照静默失败的问题，并在异常时自动清理孤立快照目录。
  - `RawManagerPage` 新建 `.md` 增加未保存草稿确认与 `createOnly` 唯一性保护，杜绝同名静默覆写；`previewRawDeleteImpact` 与删文级联透传用户自定义忽略目录；总览分布补齐 `other` 自定义子目录统计。

## [1.0.10] - 2026-12-03

### 重构与新特性
- **AI 协作任务页重做与全站两段式安全流程（先出精简提案报告 → 勾选确认再执行）**：
  - 彻底替换原有 5 套内置模板为 **4 个只读锁定内置任务**：`语义纠错与矛盾排查`（`semantic-audit`）、`知识去重与结构整理`（`structure-cleanup`）、`新资料深度融合`（`source-fusion`）、`知识盲区与综合页提案`（`gap-synthesis`）；内置任务全站锁定（不可修改、不可编辑、不可删除），并支持升级时自动迁移清理旧内置 ID、无损保留用户原有自定义任务。
  - 重做 `OpenCodePage`：移除左侧自由编辑 Prompt 输入框，支持「+ 添加任务」弹窗创建、编辑与删除自定义任务（自动附加只读精简报告与 `raw/` 写保护约束）；同步移除「系统设置」页冗余的模板编辑器。
  - 新增 `src/shared/opencode-proposal.ts` 轻量结构化提案协议与精简报告视图（`OpenCodeReportCard`）：阶段 1 严禁写盘，仅输出「一句话总览 + 逐条精简提案卡片（涉及页面 + 1 句话原因 + 1 句话拟改法）+ 只读参考建议区」，支持逐条勾选、可选补充说明与降级兜底；阶段 2 执行支持提案报告与执行结果双向溯源跳转。
  - 精准维护层原子快照与一键回滚：阶段 2 执行前捕获维护层基线，结束时通过 `createSnapshotFromBuffers` 仅将本次实际修改/删除的原文件与新建文件清单落盘为快照（0 改动不生空快照），执行报告顶部直接提供「撤销本次修复（回滚快照）」，回滚绝不误伤用户后续手动编辑的其他无关页面，且与顶栏备份抽屉状态实时同步。
  - 全站快捷入口统一：首页、体检中心、知识编辑器、Raw 资料库与页面详情抽屉触发的所有 AI 协作均统一进入两段式精简提案确认流程。

## [1.0.9] - 2026-12-02

### 修复
- 修复 `v1.0.8` 中 `App.tsx` 的 `openEditorWithDirtyGuard`（`useCallback`）误置于 `if (!settings) return` 条件分支之后，导致初始化完成渲染主界面时触发 React Hooks 顺序异常（`Rendered more hooks than during the previous render`）而白屏无法进入主界面的严重回归问题。

## [1.0.8] - 2026-12-02

### 修复与重构
- **安全漏洞与数据保护（P0/P1）**：
  - 根治 `MilkdownEditor` 在切换文件或外部修改点击「重新加载」时因动态导入微任务竞态挂载旧内容、保存可能覆写目标文件的问题（按 `relPath:reloadVersion` 重建实例并隔离挂载容器）。
  - 修复 `MarkdownReportView` 未覆写 `marked` 的 `image` renderer 导致的 XSS 漏洞，统一拦截非 `http/https` 协议图片并转义属性；修复双链装饰器在 `<a>` 内嵌 `<button>`、未解码 `&amp;` HTML 实体及路径双链失效问题。
  - 修复 `Cmd+Q` / 托盘「退出」绕过未保存草稿确认及提前销毁后台服务的问题；监听页面重载/崩溃与 Raw 删文后自动重置脏态；将 `raw:saveFile` / `raw:uploadFiles` / `raw:deleteFile` / `backup:restoreTrash` / `backup:emptyTrash` 全部纳入 `globalWriteQueue` 串行队列；开启渲染进程 `sandbox: true`、收紧 `will-navigate` 与热更新官方下载白名单并禁止降级 `http:`。
  - 窗口边界改用 `getNormalBounds()` 并做多屏可见区回退校验；macOS 全屏状态选择「仅隐藏窗口」时先退出全屏再隐藏，避免黑屏 Space。
- **底层核心算法重构**：
  - 修复 `extractWikiLinks` 相邻双链（`[[A]][[B]]`）必漏提第二个的问题，并用 CommonMark 等长反引号状态机重构行内代码/代码块剥离。
  - 统一双链解析器与断链检测 v5：豁免同页锚点 `[[#章节]]`、支持相对 `wiki/` 路径与 `.svg` 等媒体扩展、阻断 `tryPath` 路径穿越、修复错误路径回退吞掉真断链与同名页误报孤儿页。
  - 重构本地 BM25 检索：剥离 YAML Frontmatter 噪声、支持 `C++`/`C#` 等符号词、中文 bigram/unigram 差异加权并消除中文文档长度双倍惩罚、新增按 `mtimeMs/size` 增量更新的内存倒排缓存。
  - 优化同义合并算法：过滤版本号变体（如 `HTTP`/`HTTP2`、`GPT-4`/`GPT-5`）误报、预缓存 bigram、支持高关联出链重合召回跨语言同义词（如 `[[大语言模型]]` vs `[[LLM]]`）。
  - 加固 Raw 自动联动与方案 A 删文级联：对英文短页面名启用词边界匹配防止误污染无关概念页、修改 Raw 时回收旧关联页过期锚点、防止跨子目录同名误删与手写来源页覆写、快照回滚支持同步删除新建文件、`RawWatcherManager.flushQueue()` 增加防重入互斥锁。
  - 修复 `index.md` 同步丢失同名页手工简介与硬编码私有入口断链的问题；加固 `log.md` 解析与追加（单次读盘、跳过代码块、字段清洗与日历合法性校验、无历史条目时不倒插到标题前）。
- **OpenCode 运行时与界面体验**：
  - 维护层快照收窄至 `wiki/` 与核心根文件、纯增删采用线性 Diff、修改文件 Myers Diff 增加超时/长度保护防止大文件卡死主进程；修复 `countDiffChanges` 与 `DiffViewer` 误将删除的 Markdown `---` 当文件头的问题。
  - CLI 传参补充 `--` 分隔符支持 `-` 开头 Prompt；修复自定义 Google 服务商 `apiStyle` 反推遗漏；优化 `opencode-runs.json` 去双份冗余并按工作区隔离与单任务并发保护；修复托盘重建窗口状态回退卡在「执行中」、崩溃恢复虚假耗时、失败态胶囊文案与 `LogPage` 切库筛选/展开错位问题。

## [1.0.7] - 2026-12-02

### 优化
- **AI 协作任务模块非终端化重构（结构化任务报告体验）**：
  - 底层切换为 `--format json` 结构化事件流解析（`opencode-stream-parser.ts`），彻底移除命令行头尾噪声（`$ opencode ...`、`[cwd]`、`exit code`），并在任务前后自动对比维护层文件生成精准的新增/修改/删除清单与 Unified Diff。
  - 全新 `OpenCodeReportCard` + `MarkdownReportView` 组件：以清晰排版的 Markdown 文档卡片呈现分析结论，正文与改动文件中的 `[[双链]]` 及 `wiki/.../*.md` 路径均可直接点击弹出页面详情预览或跳转编辑器；改动文件支持就地展开明暗自适应 Diff 对比；顶部提供「复制报告」「重新运行」「微调后重跑」。
  - 执行过程默认采用折叠胶囊呈现：运行中动态显示当前中文步骤，完成后自动收起为一行摘要条，点开可查看人类可读的步骤耗时与目标文件。
  - 优化空间布局：精简顶部状态栏（隐藏二进制与配置绝对路径），将历史记录收为报告顶部的「最近任务」快捷切换栏与「全部历史」下拉菜单，留出 80%+ 垂直空间阅读报告。
  - 全局同步去终端化：将右上角「终端抽屉」重构为复用同款报告组件的「任务进度」抽屉（`TaskProgressDrawer`），统一清理「控制台 / 终端」术语；在「AI 协作任务」页内执行任务时不再冗余弹出抽屉遮挡画面。

## [1.0.6] - 2026-12-01

### 优化
- **托盘后台真释放内存（Electron 内存瘦身）**：
  - 开启「关闭窗口时收进菜单栏托盘并释放界面内存」后，点击窗口红叉在无未保存草稿时将直接销毁 `BrowserWindow`，彻底释放 Chromium 渲染进程与 GPU 进程内存（后台仅保留主进程与菜单栏托盘监听 `raw/`，内存直降约 70%）；点击托盘图标或 Dock 图标即可按上次窗口位置与尺寸秒速恢复。
  - 新增编辑器未保存状态同步与关窗原生弹窗防丢稿保护：存在未保存修改时点击红叉会提示「返回保存 / 仅隐藏窗口（保留草稿）/ 放弃修改并关闭」，确保不丢失任何草稿。
  - 托盘菜单实时反映队列数量与「raw/ 后台低内存监听中」状态；取消勾选 `closeToTray` 时关闭窗口将正常退出应用。
- **前端路由与双编辑器内核按需懒加载**：
  - 除首屏「运维总览」外，其余 7 个功能页面与 4 个抽屉/弹窗全面改为 `React.lazy()` 按需加载。
  - `MilkdownEditor` 内部对 `@milkdown/crepe` 与 `CodeMirror 6` 改为按模式动态导入，未进入编辑页或仅使用单一模式时不加载冗余重型编辑器内核。
- **工程清理**：移除已在 `v1.0.1` 弃用的 `chokidar` 依赖及 `electron-builder.yml` 中残留的 `chokidar`/`fsevents` `asarUnpack` 配置。

## [1.0.5] - 2026-12-01

### 新增
- **独立「变更日志」页面（`log.md`）**：
  - 左侧导航新增「变更日志」入口，支持从「运维总览 → 近期变更日志」卡片右上角一键直达。
  - 支持解析与展示全量 `log.md` 记录（按月份分组倒序展示）、关键词检索、操作类型筛选胶囊、月份筛选与 `log.md` 完整原文切换查看。
  - 智能识别日志条目中的 `[[页面名称]]` 与 `wiki/.../*.md` 路径，点击即可弹出对应页面详情抽屉；支持单条复制 Markdown、Finder 定位与外部编辑器打开。
  - 新增「记录日志」手动追加表单，写前自动创建快照并按日期倒序插入 `log.md`。

### 修复
- 修复 `log.md` 仅在历史条目之间存在 `---` 分隔线时，`prependLogEntry()` 误将新条目插入首条历史之后而非最顶部的问题。

## [1.0.4] - 2026-12-01

### 修复
- **安全与权限边界**：补全 `readWikiPage`、`createSnapshot`、`restoreSnapshot`、`restoreTrashItem` 路径越界与 ID 校验；修复 macOS 大小写不敏感路径绕过 `ignoredRawDirs` 的问题；为 `BrowserWindow` 增加导航与弹窗拦截防护；为 `wiki-asset://` 协议增加媒体扩展名白名单与安全解码（修复中文目录 Punycode 404）；修复 `RawManagerPage` 在 Electron 36 下因 `File.path` 移除导致拖拽上传失效的问题（改用 `webUtils.getPathForFile`）。
- **编辑器与前端交互防丢稿**：实现 `MilkdownEditor` 所见即所得与源码模式双向状态同步；稳定 `fileKey` 与 `frontmatter` 引用避免每次 `Cmd+S` 或父组件重渲染重置编辑器；补齐切页/切换工作区未保存提示、工作区切换状态清理、异步请求竞态防护以及全局错误提示。
- **同步引擎与数据完整性**：为快照与回收站引入防同毫秒碰撞 ID、原子写盘与跨文件系统 `EXDEV` 移动支持；修复方案 A 删除级联中的 `/\.md$/i` 正则双反斜杠、`$2$1` 别名拼接、`$` 注入与无锚点老页误删问题；修复 `RawWatcherManager` 的异步启动竞态、`flushQueue` 失败丢队列及目录重命名漏报，并将维护层写操作统一纳入 `globalWriteQueue` 串行队列。
- **Wiki 引擎与 OpenCode 运行时**：统一双链出入链/断链/健康检查解析规则（兼容 `#section`、` #N` 与相对路径），修复 `index.md` 同步漏检归档与 CRLF 丢区块问题及盲区短路；修复 `OpenCodeManager` 子进程树强杀（`exitCode`/`signalCode` + 进程组）、UTF-8 分片乱码、JSON 异常防护、重编脚本随 `.dmg` 打包与网络重定向/超时保护。

## [1.0.3] - 2026-12-01

### 优化
- 移除全部前端界面、任务模板及自动生成来源页/日志中的内部技术术语 `L1` / `L2`，替换为更直观的面向用户文案（如「本地检测」「自动联动」「AI 语义查矛盾」「任务模板」等）。

## [1.0.2] - 2026-12-01

### 新增
- **全新统一「系统设置」中心**（支持左侧导航与 `Cmd + ,` 快捷键），整合全应用 5 大设置分区并精简侧边栏：
  - **通用与外观**：浅色/深色/跟随系统三态切换、红叉最小化到托盘、开机自启、`raw/` 自动同步系统通知开关、启动默认页（记住上次/运维总览/知识编辑器）与一键恢复默认偏好。
  - **知识库与自动同步**：多工作区列表管理（重命名、Finder 打开、安全移除不删磁盘文件）、同步模式与防抖等待时间（2/5/10/30 秒）、大批量改动保护上限配置、外部打开软件选择（Obsidian / VS Code / Cursor / Typora）、可视化 `raw/` 忽略目录标签增删。
  - **编辑器偏好**：支持设置默认打开模式（Milkdown Crepe 所见即所得 / CodeMirror 6 Markdown 源码）。
  - **OpenCode 引擎与模型**：直接展示 OpenCode 自带的 330+ 服务商目录（热门排序与中英文搜索）、支持直接填写 API Key 与可选 Base URL、支持添加自定义中转站/兼容网关、双路实时检测模型列表（远程 `/models` 实时鉴权 + `opencode models --standalone` 融合）与一键设为默认模型，并支持自定义任务提示词模板、在线更新与源码重编。
  - **数据安全与维护**：自动快照保留上限（20/50/100/不限）与自动清理、一键打开平台隔离数据目录、清空 OpenCode 运行历史、以及严格 3 次递进确认的清空当前知识库回收站功能。

### 优化
- **OpenCode 控制台瘦身**：聚焦任务模板派发、实时终端与历史回放，顶部直显当前默认模型与已配置服务商数量，并提供快捷跳转直达设置页。

## [1.0.1] - 2026-12-01

### 修复
- 将 `RawWatcherManager` 的文件监听从 `chokidar` 替换为 Node.js 原生递归 `fs.watch(..., { recursive: true })`（配合轻量写入稳定防抖与 `.md`/忽略目录过滤），根治 macOS 下因数千个子目录创建海量 `FSEventStream` 而在按 `Command + Q` 退出时主线程阻塞于 `uv__fsevents_close` (`semaphore_wait_trap`) 导致的卡死问题。
- 完善退出清理流程：在 `app.on('before-quit')` 中同步向活跃 OpenCode 子进程发送 `SIGTERM`（`OpenCodeManager.cancelAllRuns()`）并安全销毁系统托盘 `Tray` 句柄。

## [1.0.0] - 2026-12-01

### 新增
- 完成 macOS Apple Silicon (`arm64`) 桌面端应用 **LLM Wiki Platform**，支持封装为自包含 `.dmg` 安装镜像。
- **本地算法主干（0 Token）**：
  - 指定目录一键生成 Karpathy LLM Wiki v2.2 骨架（含 `raw/`、`wiki/` 7 大分区、`claude.md`、`SCHEMA.md`、`index.md`、`log.md`、`scripts/*.py`）及多工作区切换。
  - `raw/*.md` 实时监听、自动生成摘要页与来源锚点，删除按方案 A 自动级联清理。
  - 内置断链检测 v5（四重防护）、结构健康检查、启发式同义合并候选、覆盖率盲区分析、本地 BM25 中文/英文全文检索与 `index.md` Diff 同步。
  - 写前事务快照（`backups/`）、软删回收站（`trash/`）、倒序写入 `log.md` 及可选手动 Git 提交。
- **内置 Milkdown Crepe 编辑器**：支持所见即所得与 CodeMirror 6 源码切换、Obsidian 风格 YAML 属性栏、`Cmd+S` 保存、外部修改冲突提示及 `wiki-asset://` 本地图片渲染。
- **内置 OpenCode 引擎**：支持独立隔离配置、流式输出、在线热更（支持自动回滚）与源码一键重编。
- **原生体验**：浅色 / 深色 / 跟随 macOS 系统三态切换、自定义图标与顶部菜单栏托盘常驻监听。
