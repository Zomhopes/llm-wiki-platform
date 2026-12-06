# Changelog

> For detailed Chinese release notes, see [CHANGELOG.zh-CN.md](./CHANGELOG.zh-CN.md).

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
