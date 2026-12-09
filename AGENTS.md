# AGENTS.md — LLM Wiki Platform 开发与发版规范

> 新会话先读本文件，再按需查阅 `package.json`、`CHANGELOG.md` 与相关模块代码。

## 核心架构与边界

- **双引擎分工**：
  - **L1 本地算法主干（`src/main/services/` + `src/main/workers/wiki-worker.ts`）**：`0 Token`、毫秒级确定性运行，默认处理建库骨架（`workspace.ts`）、`raw/*.md` 监听与增删联动（`raw-manager.ts`、`raw-sync.ts`）、断链 v5/健康/同义/盲区检查与 BM25 检索（`wiki-engine.ts`，其中 `wiki:searchBM25` 与 `health:run` 通过 `WikiWorkerClient` 下沉至常驻 `worker_threads` 线程并按库写盘/监听失效缓存）、`index.md` Diff 同步。
  - **L2 内置 OpenCode 兜底（`opencode-manager.ts`）**：仅由用户显式触发（语义查矛盾、融合精修、老页残句清理、深度问答），禁止在后台隐式自动调用烧 Token。
- **格式与权限边界**：
  - `raw/` 投放与监控**仅支持 `.md` 文件**；维护层接口（`assertMaintenanceWritable`）严禁写入 `raw/`。
  - 所有平台状态（`settings.json`、`backups/` 快照、`trash/` 软删、隔离版 `opencode/opencode.json` 与 API Key、`opencode/templates.json`、运行日志 `runs/`、热更新 `bin/opencode`）一律存于 Electron `app.getPath('userData')`（测试时注入临时 `stateDir`），**严禁把 API Key 或平台元数据写入用户的知识库目录**。
  - 统一设置中心位于 `SettingsPage.tsx`（含 `OpenCodeProvidersSection.tsx`，全局支持 `Cmd+,`），内置 330+ OpenCode 服务商精简目录 `src/main/data/opencode-providers.json`（由 `pnpm run sync:providers` 从 `opencode-dev` 提取生成）；支持多语言界面（`src/shared/i18n/` 零依赖强类型双语字典 + `src/renderer/i18n/I18nContext.tsx`，首期提供 `zh-CN` 与 `en`，`language` 持久化于 `userData/settings.json`，切换即时刷新渲染进程、托盘菜单与原生弹窗）；`OpenCodePage.tsx` 提供 4 个只读锁定内置任务（`semantic-audit` / `structure-cleanup` / `source-fusion` / `gap-synthesis`）与自定义任务增改删，全站所有 AI 协作入口统一通过 `src/shared/opencode-proposal.ts`（采用 JSON 字符串与括号深度状态机解析，兼容内容中的 `-->` 与内嵌锚点）走「先只读（引擎权限层强制只读）出精简提案卡片 → 用户勾选确认 → 带 `createSnapshotFromBuffers` 精准快照执行 → 一键回滚」两段式流程（与 `TaskProgressDrawer.tsx` 共用 `OpenCodeReportCard.tsx` + `MarkdownReportView.tsx`）；`LogPage.tsx` 负责 `log.md` 全量日志展示、筛选、双链直达与安全追加（`log:list` / `log:append`）。
  - 所有写盘操作（编辑、归档、`index.md` 同步、手动追加 `log.md`、`raw/` 增删上传与同步、回收站恢复/清空）必须统一通过 `globalWriteQueue` 串行队列执行，避免并发写冲突；`RawWatcherManager.flushQueue()` 具备防重入互斥锁；AI 阶段 2 执行前先排空 `globalWriteQueue` 并暂停 `RawWatcherManager` 自动防抖联动，执行期间主进程写入与回滚入口拦截并发写盘；`raw:saveFile` 支持 `createOnly` 阻止新建 `.md` 静默覆盖。
  - 快照支持记录 `createdFiles` 并在 `restoreSnapshot` 时同步清理新建文件（真原子回滚），支持 `maxSnapshots` 上限自动清理（仅清理已提交/已回滚旧快照，保留 `pending` 快照）；清空回收站需经前端 3 次递进确认。
  - 历史本地图片渲染统一通过主进程只读 `wiki-asset://` 协议校验（媒体扩展名白名单与安全解码，兼容中文路径）后返回，不暴露任意磁盘路径；`BrowserWindow` 启用 `sandbox: true`、`will-navigate` 仅放行应用入口页并拦截弹窗；`MarkdownReportView` 覆写 `marked` 的 `html`/`link`/`image`/`code` 防 XSS。
- **Git 策略**：回滚依赖平台自带快照与回收站，严禁替用户的知识库自动执行 `git commit`（仅保留手动提交按钮）。

## 关键不变量与实测踩坑（勿重复踩）

1. **真实库只读隔离**：所有 Vitest 单元测试必须在 `os.tmpdir()` 临时目录运行；开发与验证严禁改动用户本地真实知识库目录（仅可只读运行 `wiki-engine.ts` 校验基线）。
2. **macOS `/var` → `/private/var` 符号链接与大小写不敏感路径**：计算 `path.relative(vaultRoot, abs)` 前，务必用 `safety.ts` 的 `resolveRealOrLexical(vaultRoot)` 归一，否则在临时目录下会误判路径越界；在 macOS/Windows（`CASE_INSENSITIVE_FS`）下，`assertMaintenanceWritable` 白名单须按小写比对（避免 `fs.realpathSync.native` 返回 `CLAUDE.md` / `schema.md` 误判越权导致快照失败），且 `createSnapshotFromBuffers` 异常时必须清理失败快照目录。
3. **Milkdown Crepe 集成方式与双模切换**：`@milkdown/crepe`（`7.23.1`）内置 Vue UI，直接通过 `new Crepe({ root, defaultValue })` 挂载到独立子容器（不要装 `@milkdown/react`）。调用 `<MilkdownEditor>` 必须传入 `key={`${relPath}:${reloadVersion}`}` 避免动态 `import()` 微任务竞态挂载上一篇旧内容；`restoreSyntaxFromCrepe` 与 $O(N)$ CommonMark 等长反引号状态机已抽离至共享层 `src/shared/markdown-syntax.ts`（`markdown-codec.ts` 复用并 re-export），`transformOutsideCode` 默认保持 `includeIndented = false` 以保护嵌套列表 4 空格续行，仅 `preprocessWikilinkImages` 传入 `{ includeIndented: true }` 跳过 4 空格缩进代码块里的 `![[...]]` 示例；保存时与 Crepe 切源码模式均须调用 `restoreSyntaxFromCrepe` 还原转义，源码切回 Crepe 须拦截非法 YAML 并在删除 Frontmatter 时清空表单态。
4. **OpenCode CLI 非交互调用与两段式安全边界**：内置 `opencode v2.4.3` 必须使用 `opencode run --standalone --format json [--auto] [--model ...] -- "<prompt>"`（务必带 `--` 防止 `-` 开头 Prompt 报错）并注入 `OPENCODE_CONFIG` 与 `OPENCODE_CONFIG_DIR`（顶层 `--prompt` 会拉起交互式 TUI 导致卡死）；**阶段 1（`phase: 'report'`）禁止传 `--auto`，并通过临时隔离配置强制 `permission: { '*': 'allow', edit: 'deny', bash: 'deny' }`（任务结束清理临时目录）**；主进程限制单活跃任务并按 `workspaceId` 隔离历史（跨工作区运行时界面提供跨库提示与一键切换/停止）；4 个内置任务由 `BUILTIN_TASK_IDS` 硬编码锁定不可修改/删除，读取 `templates.json` 时自动过滤 `LEGACY_BUILTIN_TEMPLATE_IDS`；阶段 2 执行（含失败重试，须保留 `phase: 'execute'`、`sourceRunId` 与 `createBackupSnapshot: true`）按 `collectMaintenanceSnapshotDelta` + `createSnapshotFromBuffers` 仅快照实际改动原文件与新建文件（0 改动不生空快照，异常透出 `snapshotWarning` 不静默吞错），支持报告页一键回滚并与 `backup:restoreSnapshot` 联动置 `snapshotRolledBack`；事件流由 `opencode-stream-parser.ts` 解析，任务前后仅对比维护层 `.md`（含 Myers Diff 超时降级与 `@@` hunk 行统计）；热更新 URL 白名单严格限定官方 `anomalyco/opencode` HTTPS 路径且禁止重定向降级 `http:`。
5. **从源码重编 OpenCode**：`opencode-dev/` 目录无 `.git`，执行 `pnpm run build:opencode`（`scripts/build-opencode.sh`）依赖 `~/.bun/bin/bun`（`1.4.4`）且必须传入 `OPENCODE_CHANNEL=local OPENCODE_VERSION=<ver>`，否则 `packages/script/src/index.ts` 会因 `git branch` 退出码 `128` 失败。
6. **pnpm 12 与 `.dmg` 打包约束**：构建脚本白名单写在 `pnpm-workspace.yaml` 的 `allowBuilds:` 下（不是 `package.json`）；`electron-builder.yml` 采用严格打包白名单并显式排除 `opencode-dev/` 与 `milkdown/` 源码树。
7. **方案 A 删除级联、Raw 词边界与 `log.md` 铁律**：`findMatchingWikiTargets` 对英文页面名必须启用非字母数字词边界匹配防止短词误污染；删除 `raw/*.md` 时按 `raw-sync.ts` 删除单源 `wiki/sources/` 页（防止跨子目录同名误删）与大小写兼容的 `<!-- src:... -->` 锚点块，修改 Raw 时回收旧页过期锚点，`previewRawDeleteImpact` 与 `processDeletedRaw` 均须透传用户自定义 `ignoredRawDirs`；**无锚点的老页残句绝不盲删**，标为待 L2 OpenCode 清理。写入 `log.md` 必须通过 `prependLogEntry()` 按正则 `/\n---\s*\n+(?=## \[\d{4}-)/` 严格倒序插入（无日期条目时锚定 header 分隔线或标题之后，绝不倒插标题上方），手动追加须清洗 `|` / 换行 / 行首 `## [` 并校验合法日历日期。
8. **macOS 原生递归监听（严禁换回 `chokidar v4`）**：`chokidar@4` 在 macOS 移除了原生 `fsevents`，会为数千个子目录逐个建 `fs.watch`，按 `Cmd+Q` 时主线程卡死在 `uv__fsevents_close` (`semaphore_wait_trap`)。已彻底移除 `chokidar` 依赖与 `electron-builder.yml` 对应解包项；`raw-sync.ts` 的 `RawWatcherManager` 必须保持使用原生 `fs.watch(..., { recursive: true, persistent: false })`（全库仅 2 个句柄），且 `before-quit` 中调用 `openCodeManager.cancelAllRuns()`、停止 watcher 并销毁 `Tray`。
9. **OpenCode 内置 Provider 目录与双路模型检测**：内置 330+ 服务商目录由 `scripts/generate-opencode-providers.mjs`（`pnpm run sync:providers`）从 `opencode-dev` 生成至 `src/main/data/opencode-providers.json` 并打入主进程 bundle。模型检测 `detectProviderModels()` 必须保持「远程 `/models` 实时探活鉴权 + 临时隔离配置运行 `opencode models --standalone`」双路融合（单靠 CLI 无法校验 API Key 真伪，且远程中转站新模型选中时自动写入 `provider.<id>.models`）。
10. **面向用户界面文案与多语言边界规范**：`src/renderer/` 页面与组件、内置任务模板及自动写入知识库/`log.md` 的文案（含中英文）**严禁出现 `L1` / `L2` 等内部架构黑话**，统一使用面向用户的直观表达（如「本地检测 / Local Check」「自动联动 / Auto Sync」「AI 语义查矛盾 / AI Semantic Audit」）。新增或修改 UI 文案及主进程 `services/` 报错（统一走 `src/main/services/main-i18n.ts` 的 `tMain()`，严禁硬编码中文 `new Error(...)`）须同步维护 `src/shared/i18n/locales/zh-CN.ts` 与 `en.ts` 并通过 `tests/i18n.test.ts` 的键/占位符一致性及 AST 静态防中文报错扫描；**严禁翻译写入用户知识库磁盘的 Markdown 格式与 `index.md` / `log.md` 解析模板**（`scaffold.ts`、`applyIndexSync`、`appendManualLogEntry`），避免破坏正则解析与用户既有库结构。
11. **Electron 36 拖拽路径与原子落盘**：Electron 36 移除了渲染进程 `File.path`，文件拖拽上传必须通过 `preload` 暴露的 `webUtils.getPathForFile()` 获取真实路径；快照、回收站与维护层文件写入统一使用 `safety.ts` 的 `writeFileAtomic()` 及路径/ID 校验。
12. **托盘低内存待机、多屏安全与退出护稿**：开启 `closeToTray` 时，点击窗口红叉在无未保存草稿情况下直接销毁 `BrowserWindow` 释放 Renderer 与 GPU 内存（保存 `getNormalBounds()` 并在重建前做多屏 `workArea` 越界回退）；渲染进程通过 `app:setEditorDirty` 同步脏态（页面重载/崩溃、编辑器卸载与 Raw 删文均自动清零），存在未保存草稿时关窗（含 `Cmd+Q` 与托盘退出）均先弹窗保护，macOS 全屏隐藏前先退出全屏再 `hide()`；关闭 `closeToTray` 时关闭所有窗口触发 `app.quit()`。除首屏 `DashboardPage` 外，其余 7 个页面与 4 个抽屉/弹窗均采用 `React.lazy()` 按需加载。

## 版本更新与 `.dmg` 发版清单

每次在本项目新增功能或修复 Bug，按以下顺序收尾才算完成：

1. **代码校验（全部通过）**：
   ```bash
   pnpm run typecheck && pnpm run lint && pnpm run build && pnpm test && pnpm run test:e2e
   ```
2. **更新版本号与文档**（如更新了 `opencode-dev/` 源码先跑 `pnpm run build:opencode && pnpm run sync:providers`）：
   - 升级 `package.json` 中的 `"version"`（如 `1.0.0` → `1.0.1`）
   - 在 `CHANGELOG.md` 与 `CHANGELOG.zh-CN.md` 顶部追加对应版本条目，并同步更新 `README.md`、`README.zh-CN.md` 中的当前版本号与相关特性/命令说明
3. **重新封装并验证 `.dmg`**：
   ```bash
   pnpm run dist:mac
   hdiutil attach "release/LLM Wiki Platform-<version>-arm64.dmg" -nobrowse -mountpoint /tmp/llmwiki-dmg-check
   "/tmp/llmwiki-dmg-check/LLM Wiki Platform.app/Contents/Resources/bin/opencode" --version
   hdiutil detach /tmp/llmwiki-dmg-check
   ```
   - 若涉及前端渲染进程或窗口初始化改动，须使用临时 `--user-data-dir` 拉起打包产物（`release/mac-arm64/LLM Wiki Platform.app`）做一次主界面渲染冒烟验证，防止 React Hooks 顺序等仅在运行时暴露的白屏回归。
4. **提交仓库版本**：
   ```bash
   git add -A && git commit -m "chore: release v<version>" && git tag "v<version>"
   ```
