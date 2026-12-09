# LLM Wiki Platform

English | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/Zomhopes/llm-wiki-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/Zomhopes/llm-wiki-platform/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Zomhopes/llm-wiki-platform?label=Release)](https://github.com/Zomhopes/llm-wiki-platform/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Platform: macOS arm64](https://img.shields.io/badge/macOS-Apple%20Silicon%20(arm64)-black.svg)](https://github.com/Zomhopes/llm-wiki-platform/releases)
[![Platform: Windows x64](https://img.shields.io/badge/Windows-x64%20(NSIS)-0078D6.svg)](https://github.com/Zomhopes/llm-wiki-platform/releases)

A local-first desktop workbench for **macOS (Apple Silicon `arm64`)** and **Windows (`x64`)** designed to maintain, audit, edit, and evolve personal knowledge bases compatible with **Karpathy's LLM Wiki v2.2** structure and **Obsidian Vaults**.

Built on a dual-engine architecture: a **deterministic zero-token local engine** for daily ingestion, link checking, and search, paired with two core open-source foundations — **[OpenCode](https://github.com/anomalyco/opencode)** (on-demand AI engine with strict read-only proposal confirmation and per-file atomic rollback) and **[Milkdown](https://github.com/Milkdown/milkdown)** (`@milkdown/crepe` WYSIWYG Markdown editor).

> **Language Support (`v1.0.12`)**: The desktop app supports full **English** and **Simplified Chinese (`简体中文`)** UI switching. On first launch the interface defaults to Simplified Chinese; switch anytime in **Settings (`Cmd + ,`) → General & Appearance → Interface Language → English** (applies immediately across pages, menus, tray, and native dialogs).

---

## Key Features

### 1. Zero-Token Local Maintenance Engine
- **Multi-Workspace & Wiki Scaffolding**: Import an existing Obsidian Vault or initialize a complete Karpathy LLM Wiki v2.2 layout (`raw/`, 7 `wiki/` categories, `claude.md`, `SCHEMA.md`, `index.md`, `log.md`, `scripts/*.py`, and optional `git init`).
- **Native Recursive `raw/*.md` Watching & Incremental Sync**:
  - Uses macOS native recursive `fs.watch(..., { recursive: true, persistent: false })` on `raw/` and `wiki/` (only 2 file handles across thousands of files, avoiding `Cmd + Q` shutdown hangs).
  - Supports **Auto-Debounce Sync** and **Manual Staged Queue** modes, self-edit loop suppression, configurable debounce intervals (`2s / 5s / 10s / 30s`), and bulk-change overflow protection.
  - Automatically generates `wiki/sources/` summaries for new or updated `raw/*.md` files (preserving hand-written source pages), injects `<!-- src:... -->` provenance anchors using word-boundary matching, and cleans up stale anchors when raw files change.
- **Multi-Source Raw Ingestion & Original Archiving (`v1.0.13+`)**:
  - Clip public web URLs (lightweight HTTP `fetch` with SSRF protection + automatic sandboxed hidden-browser fallback for JS-rendered SPA pages) and import local **PDF / DOCX / PPTX / XLSX / HTML / TXT** documents directly into clean `raw/*.md` with standardized YAML Frontmatter.
  - Original local documents are archived to `raw/_attachments/` (system-ignored from `raw/` watching), accessible in one click from the Raw Manager, and integrated into Option A delete previews & Trash restore with shared-reference protection.
- **Safe Cascading Deletion**: Protects against silent overwrites when creating `raw/*.md`; deleting raw files soft-deletes them into the platform trash, safely removes single-source `wiki/sources/` pages and `<!-- src:... -->` blocks, and flags unanchored legacy sentences for manual/AI review instead of blind deletion.
- **Diagnostics & Full-Text Search**:
  - **Broken Link Checker v5** (same-page `#anchor` and relative `wiki/` resolution, path-traversal protection), Frontmatter/structure health audits, duplicate-aware orphan detection (exempting `wiki/sources/` and `wiki/maps/`), heuristic synonym candidate detection, and coverage gap analysis.
  - **Local BM25 Search & Off-Main-Thread Execution**: Searches across English & CJK text (strips YAML Frontmatter noise, supports symbol tokens like `C++`/`C#`), offloads both BM25 search and health checks to a persistent Node `worker_threads` worker (`wiki-worker.ts`) with per-vault dirty invalidation and incremental `mtimeMs/size` caching so large vaults never block the UI.
  - **`index.md` Diff Sync & Dedicated Changelog View**: Preview unified diffs before updating `index.md`, browse `log.md` grouped by month with filters and wikilink previews, and append entries safely with pre-write snapshots.

### 2. Dual-Mode Markdown Editor (Milkdown Crepe + CodeMirror 6)
- **WYSIWYG ↔ Source Sync & Lazy Loading**: Choose your default mode (`Crepe` or `CodeMirror 6`) in Settings. Heavy editor bundles and secondary pages load lazily on demand, with unsaved-draft protection across page switches, workspace switches, and window/app closing.
- **Lossless Obsidian Syntax**: Shared parser/codec (`src/shared/markdown-syntax.ts` & `markdown-codec.ts`) separates YAML Properties from body content and preserves `[[wikilinks]]`, `![[embeds]]`, and `<!-- src:... -->` anchors across WYSIWYG ↔ source toggles.
- **Everyday Writing Workflow**: Property editor bar, `Cmd + S` save with pre-write snapshot, external file conflict detection, sandboxed `wiki-asset://` media rendering, and one-click handoff to Obsidian, VS Code, Cursor, or Typora.

### 3. On-Demand OpenCode AI Engine (Zero Background Token Spend)
- **Strictly User-Triggered**: Runs the bundled `opencode` CLI (`opencode run --standalone --format json ... -- "<prompt>"`) only when explicitly triggered by the user, serialized per workspace.
- **330+ Built-in Providers & Custom Gateways**: Includes OpenCode Zen, OpenAI, Anthropic, Google, DeepSeek, OpenRouter, Alibaba Cloud, Volcano Engine, Moonshot Kimi, Z.AI / Zhipu, MiniMax, SiliconFlow, LM Studio, and custom OpenAI/Anthropic/Google-compatible endpoints with isolated per-provider API keys.
- **Dual-Path Model Detection**: Tests live `/models` endpoints alongside isolated `opencode models --standalone` discovery, allowing one-click default model assignment.
- **4 Locked Built-in Tasks + Two-Phase Human-in-the-Loop Execution**:
  - Includes 4 locked templates (*Semantic Audit*, *Structure Cleanup*, *Source Fusion*, *Gap Synthesis*) plus customizable user tasks.
  - **Phase 1 (Read-Only Proposal)**: Enforces `edit: deny` and `bash: deny` at the engine permission layer; produces a concise summary and checkable item cards (`Affected pages / Reason / Proposed change`).
  - **Phase 2 (Scoped Execution & Atomic Rollback)**: Pauses auto-sync and serializes writes, captures a precise pre-write snapshot covering only modified/created maintenance files, renders readable step timelines and unified diffs, and supports one-click rollback.

### 4. Privacy, Isolation & System Integration
- **Strict Write Boundaries**: Maintenance APIs are blocked from writing to `raw/`. All disk mutations pass through a single serialized `globalWriteQueue` with atomic file writes.
- **Vault Cleanliness**: All platform settings, API keys (`opencode/opencode.json`), custom task templates, snapshots (`backups/`), trash (`trash/`), and run logs (`runs/`) live exclusively in `~/Library/Application Support/llm-wiki-platform/` — **never written inside your knowledge vault**.
- **No Unwanted `git commit`**: Rollback relies on platform snapshots and trash; the app never runs `git commit` automatically on your vault.
- **Menu Bar Tray Low-Memory Standby**: Closing the window while `Close to Tray` is enabled destroys the `BrowserWindow` (when no unsaved draft exists) to free Chromium/GPU memory while keeping lightweight background `raw/` watching active.

---

## Installation (macOS Apple Silicon `arm64` & Windows `x64`)

### macOS (Apple Silicon `arm64`)
1. Download `LLM Wiki Platform-<version>-arm64.dmg` (and optional `.sha256` checksum) from [GitHub Releases](https://github.com/Zomhopes/llm-wiki-platform/releases).
2. Drag **LLM Wiki Platform.app** into `/Applications`.
3. **First-launch Gatekeeper note**: Because this open-source build is currently not signed with a paid Apple Developer certificate (`identity: null`), macOS may show *"cannot be opened because the developer cannot be verified"* or *"is damaged"*. Run the following command once after copying to `/Applications`:
   ```bash
   xattr -cr "/Applications/LLM Wiki Platform.app"
   ```

### Windows (`x64`)
1. Download and run `LLM Wiki Platform Setup <version>-x64.exe` (self-contained installer with bundled `opencode.exe`, `ripgrep`, and `MinGit`) from [GitHub Releases](https://github.com/Zomhopes/llm-wiki-platform/releases).
2. If Windows SmartScreen prompts for an unsigned open-source installer, click **More info → Run anyway**.
3. Verify integrity in PowerShell with `Get-FileHash "LLM Wiki Platform Setup <version>-x64.exe" -Algorithm SHA256` against the `.sha256` file.

*(All release artifacts are built transparently in GitHub Actions on `macos-latest` and `windows-latest` with `.sha256` checksums attached.)*

---

## Build from Source

### Prerequisites
- macOS (`arm64` / Apple Silicon) or Windows (`x64`)
- Node.js 22+ & pnpm

> **Note**: Upstream source trees (`opencode-dev/`, `milkdown/`), build artifacts (`release/`), and the 200+ MB `resources/bin/opencode` binary are intentionally excluded from Git. You can run all local knowledge-base features immediately with `pnpm run dev`, or fetch the official `opencode` binary with `pnpm run fetch:opencode` for AI tasks and installer packaging.

```bash
# 1. Install dependencies
pnpm install

# 2. (Optional) Download the official OpenCode binary into resources/bin/
pnpm run fetch:opencode

# 3. Start in Electron dev mode
pnpm run dev

# 4. Run typecheck, lint, production build, unit tests, and Electron E2E smoke test
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm test
pnpm run test:e2e

# 5. Package installers (output in release/)
pnpm run dist:mac   # macOS arm64 DMG
pnpm run dist:win   # Windows x64 NSIS Setup.exe
```

---

## Project Structure

```text
llm-wiki-platform/
├── src/
│   ├── main/                 # Electron main process, IPC, worker_threads, tray, wiki-asset://, scaffold & services
│   ├── preload/              # Sandboxed contextBridge preload API
│   ├── shared/               # Types, bilingual i18n dictionaries, Markdown codec & proposal parser
│   └── renderer/             # React 19 UI (8 pages, lazy-loaded editors & report drawers)
├── scripts/
│   ├── fetch-opencode.mjs    # Fetch official darwin-arm64 OpenCode binary from GitHub Releases
│   ├── build-opencode.sh     # Optional: build OpenCode from a local opencode-dev checkout
│   └── generate-opencode-providers.mjs
├── tests/                    # Isolated Vitest suites (run inside os.tmpdir())
├── e2e/                      # Playwright _electron smoke tests (isolated temp vault & userData)
├── eslint.config.mjs         # ESLint 9 flat config with react-hooks rules
├── .github/workflows/        # Cross-platform CI (macOS + Windows) & automated DMG/NSIS release workflow
├── electron-builder.yml      # macOS arm64 DMG & Windows x64 NSIS packaging config
├── CHANGELOG.md              # Release notes (English, current: v1.0.18) | CHANGELOG.zh-CN.md (中文)
└── AGENTS.md                 # Architecture invariants & developer guidelines
```

---

## Tech Stack

- **Desktop**: Electron 36 + electron-vite 3 + electron-builder 26 (`macOS arm64` & `Windows x64`)
- **Frontend**: React 19 + TypeScript 5.8 + Tailwind CSS 4 + Lucide Icons
- **Editors**: `@milkdown/crepe` 7.23 + CodeMirror 6 + `js-yaml` + `diff`
- **Testing & Quality**: Vitest 3.2 + Playwright (`_electron` E2E) + ESLint 10 (`react-hooks`)

---

## Core Upstream Projects & Acknowledgements

This project would not be possible without the outstanding work of the open-source community. Special thanks to the creators and contributors of the two core upstream projects integrated into LLM Wiki Platform:

- **[OpenCode](https://github.com/anomalyco/opencode)** (`MIT License`) — Created by **[Anomaly](https://github.com/anomalyco)** and the OpenCode contributors. Powers our on-demand AI collaboration engine (`opencode` CLI), permission-isolated read-only proposal workflow, and built-in catalog of 330+ AI providers.
- **[Milkdown](https://github.com/Milkdown/milkdown)** (`MIT License`) — Created by **[Saul Mirone](https://github.com/Saul-Mirone)** and the Milkdown contributors. Powers our built-in WYSIWYG Markdown editor via `@milkdown/crepe`, delivering a smooth, extensible writing experience alongside CodeMirror 6.
- **[Defuddle](https://github.com/kepano/defuddle)** (`MIT License`) — Created by **[Steph Ango (`kepano`)](https://github.com/kepano)** and contributors. Powers clean web & HTML content extraction to Markdown, alongside **[Mammoth](https://github.com/mwilliamson/mammoth.js)**, **[unpdf](https://github.com/unjs/unpdf)**, **[Turndown](https://github.com/mixmark-io/turndown)**, and **[JSZip](https://github.com/Stuk/jszip)** for zero-token local document conversion.

We also gratefully acknowledge:
- **Andrej Karpathy** for inspiring the **LLM Wiki** knowledge-base workflow pattern.

## License

- Licensed under the [MIT License](./LICENSE).
