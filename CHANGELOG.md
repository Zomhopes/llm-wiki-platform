# Changelog

> For detailed Chinese release notes, see [CHANGELOG.zh-CN.md](./CHANGELOG.zh-CN.md).

## [1.0.18] - 2026-12-09

### Performance & Architecture

- **Offloaded BM25 Search & Health Checks to Worker Thread**:
  - Moved `wiki:searchBM25` and `health:run` off the Electron main thread into a dedicated persistent Node `worker_threads` bundle (`out/main/wiki-worker.js`) managed by `WikiWorkerClient` with per-request timeout, automatic respawn, and clean shutdown on `before-quit`.
  - Added per-vault dirty invalidation (`invalidateVaultBm25Cache`) with a 30-second fallback staleness window so repeated BM25 queries skip full directory walks and `fs.statSync` scans until vault mutations occur.
  - Added real compiled-worker integration tests (`tests/wiki-worker.test.ts`) and included `out/main/wiki-worker.js` in `tests/bundle-cjs-smoke.test.ts`.

### Fixed & Localized

- **Indented Code Block Wikilink Image Protection**:
  - Added optional `includeIndented` support to `transformOutsideCode()` and enabled it in `preprocessWikilinkImages()` so 4-space indented code examples like `    ![[a.png]]` are no longer rewritten to `wiki-asset://` and permanently corrupted when Milkdown serializes them as fenced code blocks, while preserving nested list continuations.
- **Full Main-Process Service Error Localization (i18n)**:
  - Migrated all 72 hardcoded Chinese `new Error(...)` throws across `src/main/services/` (`opencode-manager`, `safety`, `workspace`, `wiki-engine`, `raw-ingest`, `raw-manager`) into the shared `zh-CN` / `en` dictionaries via `main-i18n.ts`, synchronized with app language switches.
  - Added AST-based static scanning and runtime English error assertions in `tests/i18n.test.ts` to prevent future hardcoded CJK error regressions.

### Quality & CI

- **ESLint (`react-hooks`), Windows CI Matrix & Playwright Electron E2E**:
  - Added ESLint 9 flat config (`eslint.config.mjs`) with `eslint-plugin-react-hooks` (`rules-of-hooks: error`, `exhaustive-deps: warn`) and `pnpm run lint`.
  - Expanded `.github/workflows/ci.yml` to run across `[macos-latest, windows-latest]` with build-before-test ordering so CJS bundle smoke and worker tests run in CI.
  - Added deterministic Playwright `_electron` E2E smoke coverage (`pnpm run test:e2e`, `e2e/smoke.spec.ts`) verifying Dashboard startup, zero runtime errors, and Crepe ↔ Source mode round-trip editing/saving in isolated temp directories, integrated into macOS CI.

## [1.0.17] - 2026-12-06

### Fixed

- **OpenCode Engine Updates & Snapshot Safety**:
  - Replaced in-memory `maxBuffer` (256 MiB) release extraction with streaming extraction to disk (512 MiB executable limit), fixing 100% failure on Windows where `opencode.exe` exceeds 256 MiB, and restored `%SystemRoot%\System32\tar.exe` + PowerShell ZIP extraction fallback on Windows.
  - Hardened task cancellation so `terminateProcessTree` races (e.g., Windows `taskkill` exit 128) never skip `finalizeBackupSnapshotIfNeeded()` or diff collection.
  - Filtered `SKIP_DIRS` and non-Markdown symlinks in `wiki/` before rejecting links during backup baseline capture, added active-run lock guards to `rebuildFromSource()`, skipped `~~~` fences in `extractReportSummary()`, localized Chinese JSON placeholders in `wrapReportPrompt()`, and included legacy runs without `workspaceId` when clearing workspace history.
- **Editor & Markdown Round-Trip Fidelity**:
  - Fixed Crepe editor false dirty state after pressing `Cmd/Ctrl+S` within `@milkdown/plugin-listener`'s 200ms debounce window by honoring `savingMdRef` and `lastSavedMdRef`.
  - Fixed parenthesized image filenames (`![[raw/assets/screenshot (1).png]]`) and Windows backslash paths in `wiki-images.ts` so Crepe preview and save no longer corrupt image links.
  - Fixed `transformOutsideCode` and list-context tracking in `markdown-syntax.ts` so 4-space nested list continuation paragraphs are not misclassified as indented code blocks, and normalized collapsed whitespace in inline-code outline headings.
- **Main Process Concurrency, Safety & Cross-Platform Hardening**:
  - Validated workspace existence inside `queueWorkspaceWrite` and drained queued writes before `workspace:remove` to prevent writes into removed/deleted vaults.
  - Added a 5-second timeout fallback in `before-quit` when waiting for active OpenCode runs so orphaned child stdio handles cannot block app exit indefinitely.
  - Preserved UNC hostnames in Windows external editor URIs, restricted `shell.openPath` fallback to safe document/media extensions, normalized macOS NFD filenames in `resolveWikiAsset`, and cleaned staging files in `scripts/fetch-opencode.mjs`.
  - Fixed `softDeleteRawFile` to record attachment metadata only after moving succeeds (with best-effort rollback on `meta.json` write failure), added Windows retry + conflict checks to same-volume `moveFileSafe`, isolated `pruneSnapshots(keepId)` in `commitSnapshot`, guarded `restoreSnapshot` preflight against directory targets, and handled Windows read-only target files in `writeFileAtomic`.
- **Raw Ingestion, Sync & UI Regressions**:
  - Added 50 MB uncompressed ZIP limit verification before DOCX (`mammoth`) conversion, bounded SPA response body size (10 MB) and request count (200), and reused a serialized isolated memory session (`ingest-isolated`) to prevent Electron `Session` leaks.
  - Fixed XLSX `workbook.xml.rels` parsing for Windows backslashes, XML namespace prefixes, and case-insensitive ZIP paths; preserved dots in titles (`1. Introduction`, `Node.js`) while neutralizing Windows reserved device names (`CON`, `NUL`, etc.); cleaned orphan attachments on `raw:importFilesBatch` failure.
  - Prevented case-only renames on macOS/Windows from triggering cascading deletes in `RawWatcherManager`, fixed `processDeletedRaw` double-frontmatter stripping, and ensured queued manual `flushQueue()` follow-ups execute in `queue` mode.
  - Fixed Settings jumping back to General on workspace operations, `WikiEditorPage` cancelling `onReloadExternal` on background `pages` refresh, `PageDetailDrawer` skipping `refreshVaultData()` when closed mid-archive, and missing English language propagation in `OpenCodePage` and template dispatch.

## [1.0.16] - 2026-12-06

### Fixed

- OpenCode rollback tracks existing files independently of diff display limits and preserves the contents and permissions of changed maintenance files, including scripts. Snapshot and trash errors remain visible, and a same-name attachment conflict leaves the trash entry available for recovery.
- Queued writes stay bound to their original workspace. OpenCode reserves the write lock before execution and finishes stopping child processes before releasing it. Model detection rejects non-JSON responses and task history can be cleared per workspace.
- Raw uploads assign unique names, document conversion limits decompression, and XLSX import follows workbook sheet relationships. Web ingestion uses isolated browser sessions and checked public addresses for connections and redirects.
- The editor preserves frontmatter, code samples, image links and edits made during a save. Vault switches discard stale responses, action buttons guard against duplicate submissions, and English shortcuts generate English proposals.
- The packaged interface applies a content security policy, OpenCode updates accept official release URLs, and Windows file replacement and external editor launches handle platform differences.

## [1.0.15] - 2026-12-05

### Fixed
- **Fixed False Orphan Alerts for Newly Ingested `raw/` Sources**:
  - Updated `runWikiHealthCheck()` in `src/main/services/wiki-engine.ts` to exempt all source summary pages (`category === 'sources'` or `type === 'source'`) and top-level map/index navigation pages (`category === 'maps'` or `type === 'map'`) from orphan page detection, replacing the previous `wiki/sources/wechat/`-only special case.
  - Isolated knowledge pages (`concepts/`, `entities/`, `synthesis/`, etc.) continue to be accurately flagged as orphans.
  - Added regression tests in `tests/wiki-engine.test.ts` and `tests/safety-and-sync.test.ts` covering source/map exemptions, duplicate-name inbound link resolution, and unseen-topic `raw/` sync health checks.
- **Fixed Windows CI `electron-builder` Flag Parsing**:
  - Updated `.github/workflows/release.yml` and `.github/workflows/build-windows.yml` to pass `--config.win.signAndEditExecutable=true` instead of `-c.win.signAndEditExecutable=true` for `electron-builder@26`.

## [1.0.14] - 2026-12-05

### Fixed & Hardened
- **Fixed Packaged App Startup Crash (`ERR_PACKAGE_PATH_NOT_EXPORTED`)**:
  - Switched `src/main/services/raw-ingest.ts` from `defuddle/node` (whose `exports["./node"]` lacks a CommonJS `"require"` condition) to the dual-mode `defuddle` main entry paired with `turndown` + `turndown-plugin-gfm`, resolving the immediate startup crash in packaged macOS `.dmg` and Windows `Setup.exe` builds.
  - Added `tests/bundle-cjs-smoke.test.ts` to scan compiled `out/main/index.js` and `out/preload/index.js` and verify every external CommonJS `require()` resolves cleanly before release.
- **Hardened Multi-Source Ingestion & SPA Web Clipping**:
  - Fixed XLSX cell regex in `raw-ingest.ts` so self-closing empty styled cells (`<c r="B2" s="2"/>`) no longer swallow subsequent columns, and added row/column caps (`2000` rows × `200` cols) to guard against sparse sheet bloat.
  - Guarded `decodeXmlEntities()` against out-of-range Unicode code points and passed isolated `Uint8Array` buffers to `unpdf`'s `getMeta` and `extractText`.
  - Updated hidden SPA rendering window (`renderWebPageInHiddenWindow`) to ignore non-main-frame (`iframe`) and `ERR_ABORTED (-3)` load failures, clean up both load/render timers deterministically, and clean up archived attachments if writing the `.md` fails in `raw:commitIngest`.

## [1.0.13] - 2026-12-05

### Added
- **Multi-Source Raw Ingestion (Web URL + PDF / DOCX / PPTX / XLSX / HTML / TXT → `raw/*.md`)**:
  - Added pure-JS/TS local conversion engine (`src/main/services/raw-ingest.ts`) powered by `defuddle` + `linkedom` (web/HTML), `mammoth` + `turndown` + GFM (DOCX), `unpdf` (PDF with low-text scanned-PDF warning detection), and `jszip` (PPTX slides & XLSX Markdown tables) — zero native binary build dependencies and zero background token spend.
  - Added **Clip Web URL** with two-stage extraction: lightweight HTTP `fetch` with strict `http/https` + DNS SSRF protection, automatically falling back to an ephemeral sandboxed hidden Electron window for JS-rendered SPA pages.
  - Added smart dual-channel import in `RawManagerPage`: single non-`.md` file or URL opens `RawIngestModal` for title/folder/filename/Markdown preview and editing; multi-file drop/pick runs batch conversion with a structured result summary and automatic numeric suffix collision avoidance.
- **Original File Archiving (`raw/_attachments/`) & Option A Trash Integration**:
  - Automatically archives imported original local documents into `raw/_attachments/` (system-ignored from `raw/` watching/scanning) and writes `attachment` into the generated `.md` Frontmatter; `RawManagerPage` provides one-click **Open Original** and **Reveal Original File** actions.
  - Extended `previewRawDeleteImpact`, `softDeleteRawFile`, and `restoreTrashItem` with shared-reference detection and an opt-in checkbox (checked by default when unshared) to soft-delete and restore archived original files alongside their `.md` counterparts.
- **Windows (`x64`) Support & Dual-Platform Automated Releases**:
  - Merged self-contained Windows `x64` runtime support (bundled `opencode.exe`, `ripgrep`, `MinGit`, NSIS installer, and multi-resolution `build/icon.ico`) into `main`.
  - Upgraded `.github/workflows/release.yml` to build and publish both **macOS Apple Silicon (`.dmg`)** and **Windows `x64` (`Setup.exe`)** with SHA-256 checksums and bilingual release notes on every version tag.

## [1.0.12] - 2026-12-03

### Added
- **Bilingual UI Support (Simplified Chinese & English, live switching)**:
  - Introduced a zero-dependency, strictly typed i18n layer (`src/shared/i18n/` + `src/renderer/i18n/I18nContext.tsx`) with compile-time key parity enforced between `zh-CN` and `en`.
  - Added an **Interface Language** selector under **Settings → General & Appearance** (`language` persisted in `userData/settings.json`), applying immediately across all 8 pages, 10 shared components, tray menus, system notifications, unsaved-draft close/quit confirmations, native dialogs, and live task diagnostics.
  - Preserved on-disk vault Markdown formats (`index.md`, `log.md`, `wiki/*.md`, `raw/*.md`, and workspace scaffolds) untouched so existing user vaults remain 100% compatible.
  - Added `tests/i18n.test.ts` covering key/placeholder parity, settings persistence, and localized service outputs.

## [1.0.11] - 2026-12-03

### Fixed & Hardened
- **Two-Phase AI Workflow & Concurrency Safety**:
  - Preserved `execute` phase, `sourceRunId`, and snapshot protection when retrying failed Phase 2 runs.
  - Enforced read-only isolation in Phase 1 (reports) by omitting `--auto` and setting `edit: deny` and `bash: deny` in temporary isolated configs.
  - Paused `raw/` auto-sync and serialized conflicting writes during Phase 2 execution to keep rollback snapshots uncontaminated.
  - Replaced proposal parsing with a JSON string/brace-depth state machine in `src/shared/opencode-proposal.ts` to handle `-->` inside proposal content safely.
  - Added cross-workspace active-task banners, double-click guards, and snapshot warning surfacing.
- **Editor, Filesystem & Overview**:
  - Extracted `src/shared/markdown-syntax.ts` so Milkdown Crepe → source mode switches restore `[[wikilinks]]`, `![[embeds]]`, and `<!-- src:... -->` anchors cleanly, with invalid-YAML guardrails.
  - Fixed case-insensitive path matching in `assertMaintenanceWritable` on macOS/Windows and cleaned up failed snapshot directories on error.
  - Added `createOnly` uniqueness protection for new `raw/*.md` creation and passed custom `ignoredRawDirs` consistently through delete previews and cascades.

## [1.0.10] - 2026-12-03

### Changed & Added
- **Two-Phase AI Proposal Workflow & Precision Rollback**:
  - Replaced legacy templates with 4 locked read-only built-in tasks (`semantic-audit`, `structure-cleanup`, `source-fusion`, `gap-synthesis`) plus custom task management.
  - Standardized all AI entry points onto a unified read-only proposal card → user checkbox confirmation → scoped execution → one-click rollback flow (`createSnapshotFromBuffers`).

## [1.0.9] - 2026-12-02

### Fixed
- Fixed a React Hooks ordering regression in `App.tsx` that could cause a blank screen after startup initialization.

## [1.0.8] - 2026-12-02

### Fixed & Refactored
- Hardened `MilkdownEditor` instance lifecycle, `MarkdownReportView` XSS sanitization, `globalWriteQueue` write serialization, Electron `sandbox: true`, and multi-display window bounds restoration.
- Rebuilt core algorithms: CommonMark code-fence state machine for wikilink extraction, Broken Link Checker v5, incremental CJK/English BM25 search, synonym merging heuristics, `raw/` word-boundary anchoring, and `log.md` chronological insertion.

## [1.0.7] - 2026-12-02

### Improved
- Replaced raw CLI terminal noise with structured `--format json` event parsing (`OpenCodeReportCard`, `MarkdownReportView`, and `TaskProgressDrawer`) and unified maintenance-layer diffs.

## [1.0.6] - 2026-12-01

### Improved
- Implemented low-memory tray standby (`closeToTray` destroys `BrowserWindow` when clean, freeing Chromium/GPU memory) with unsaved-draft quit protection and `React.lazy()` code splitting across secondary pages and editors.

## [1.0.5] - 2026-12-01

### Added
- Added a dedicated **Change Log** (`LogPage.tsx`) for browsing, filtering, previewing links, and safely appending entries to `log.md`.

## [1.0.0] - [1.0.4] - 2026-12-01

### Added & Fixed
- Initial macOS Apple Silicon (`arm64`) release with Karpathy LLM Wiki v2.2 scaffolding, native recursive `fs.watch` replacement for `chokidar` (fixing `Cmd + Q` hang), Milkdown Crepe + CodeMirror 6 dual editor, 330+ OpenCode provider catalog, atomic snapshots, and trash management.
