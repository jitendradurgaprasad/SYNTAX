# SYNTAX

**SYNTAX** is a desktop AI writing studio, coding assistant, local RAG knowledge agent, and system-wide text selection assistant for **Windows** and **macOS** powered by **Groq** and **Gemini**.

## Features
- **System-Wide Floating Selection Assistant**: Highlight text or code in any app (PowerPoint, Telegram, VS Code, Chrome, Word, Notes, Notepad) to summon the floating **SYNTAX** pill right above the selection:
  - **Syntax Correcting** (grammar & syntax correction — prioritizes Groq for instant replies)
  - **Prompt Correcting** (low-token AI prompt optimization)
  - **Coding Expert** (fixes bugs/mistakes and optimizes code — prioritizes Groq for instant replies)
  - **Change Language** (code-only action: converts selected code into 20+ coding languages)
  - **Other** (custom instruction input)
  - **Replace Selection (`Shift + Alt` / `Shift + ⌥`)**, **Copy**, or **Open in Chat** directly from the popup.
  - All floating action tabs can be customized, renamed, or edited in **Settings → Floating SYNTAX Icon Tabs**.
- **Local RAG Knowledge Base & 7-Stage Hybrid Context Engine**:
  - Index local **PDFs** (including layout-aware table extraction for multi-page documents), files, project folders, or quick notes in the **Knowledge Base (RAG)** tab.
  - **Hybrid Retrieval**: Combines **BM25 lexical scoring**, **Gemini vector embeddings** (when available), and recency weighting in **AI Chat** (`RAG: ON / OFF`) with source citation chips.
  - **Smart Context Budgeting & Long-Conversation Memory**: Sliding recent window + incremental BM25/vector archived-turn memory, batched asynchronous summarization with sticky facts, retrieval gating on greetings/follow-ups, and prompt-cache-friendly static prefix ordering.
  - **Context Inspector Drawer**: Click the **Context** pill on any assistant reply to inspect token budget bars, retrieval gate status, archived summary/facts, and included vs. dropped RAG & memory candidates.
- **Global AI Chatbot (`Ctrl + Shift + Alt`)**:
  - Press `Ctrl + Shift + Alt` (or `Ctrl + Shift + Alt + Space`) anywhere on your desktop to open SYNTAX directly into a **new chat**, while keeping previous chats saved.
  - Formatted Markdown, tables, and code blocks with one-click Copy, fast line-by-line fade-in replies, and an animated kurtosis wave loader.
  - **White / Black Programmer Theme**: Clean white default theme with grey chat bubbles and a **🌙 / ☀️** toggle in the top bar.
- **Multi-Key API Pool (Groq & Gemini Only)**:
  - Only **Groq** (`gsk_...`) or **Gemini** (`AIza...`) API keys can be used. SYNTAX prioritizes Groq for instant syntax & coding replies, rotates across enabled keys, and fails over automatically on rate limits.
- **Document Studio & Built-In User Manual**:
  - Draft and rewrite documents in-app with live word/token counters, plus a **User Manual** tab in the navbar with direct links to obtain Groq and Gemini API keys.
- **Startup & System Tray / Menu Bar**: Launches on startup and stays in the Windows system tray or macOS menu bar.

## Option 1: Desktop Installers (Windows & macOS)
Download and run the standalone installer for your platform directly from **GitHub Releases** (no Node.js required):
- **[Download Latest SYNTAX Installers (GitHub Releases)](https://github.com/jitendradurgaprasad/SYNTAX/releases/latest)**
  - **Windows:** `SYNTAX-Setup-<version>.exe` (Next → Install → Finish wizard)
  - **macOS (Apple Silicon M1/M2/M3/M4):** `SYNTAX-<version>-arm64.dmg`
  - **macOS (Intel):** `SYNTAX-<version>-x64.dmg`

### macOS First-Launch Notes
1. Drag **SYNTAX.app** into **Applications**.
2. Because the macOS build is ad-hoc signed (not notarized with an Apple Developer ID yet), on first launch **Control-click (Right-click) → Open** on `SYNTAX.app` in Applications (or run `xattr -cr /Applications/SYNTAX.app` in Terminal).
3. Grant **Accessibility** access when prompted (**System Settings → Privacy & Security → Accessibility**) so SYNTAX can detect system-wide text selections and auto-replace text in other apps.

Or build locally:
```powershell
npm install
npm run build:installer
```
*(On macOS, run `npm run build:hook:mac` then `npm run build:installer:mac`.)*

## Option 2: Run from Command Line
```powershell
npm install
npm run build:hook
npm test
npm run eval
npm start
```

## 100-Turn Eval Benchmarks (`npm run eval`)
SYNTAX includes an automated 100-turn (200-message) evaluation harness (`tests/evalHarness.js` and `scripts/generate-eval-report.js`) comparing **Naive Full-History Replay** against the **SYNTAX 7-Stage Hybrid Context Engine** across planted recall facts, state overrides (`PORT`, deploy region), exact-code RAG lookups, greetings, and immediate follow-ups:

| Metric | Naive Full History | SYNTAX 7-Stage Engine |
| :--- | :--- | :--- |
| **Total Input Tokens (100 turns)** | 875,791 tokens | **138,681 tokens (84.2% saved / -737,110)** |
| **Average / Peak Tokens per Turn** | 8,758 avg / 17,980 peak | **1,387 avg / 1,920 peak** |
| **Recall & State-Override Probes** | — | **100% recall / 100% override (5/5 passed)** |
| **Retrieval Gate Skip Rate** | 0% | **18% (18 turns skipped unnecessary RAG/memory search)** |
| **Mean Prompt-Cacheable Prefix** | — | **10.6%** (static system instructions + summary prefix) |
| **Context Assembly Latency (p50 / p95)** | — | **7 ms / 14 ms** (31 async summary batches) |

![SYNTAX 100-Turn Scorecard](docs/benchmarks/eval-summary.svg)

![100-Turn Token Usage](docs/benchmarks/tokens-per-turn.svg)

## Antivirus & Previous Version Note (`v1.3.4` → `v1.3.5`)
- **Known issue in `v1.3.4` (and earlier):** Because `syntax-hook.exe` is an unsigned helper executable that listens for global text selections and keyboard shortcuts (`Ctrl + Shift + Alt`, `Shift + Alt`), **McAfee** and some other strict antivirus software can falsely flag and delete/quarantine `resources/syntax-hook.exe` after installation. In `v1.3.4` and earlier, this caused SYNTAX to crash on startup with `Error: spawn ... syntax-hook.exe ENOENT`.
- **Fixed in `v1.3.5`:** SYNTAX now catches missing or blocked hook executable errors without crashing and automatically falls back to running `SyntaxHook.cs` through Windows' signed PowerShell (`resources/native/run-hook.ps1`). If you saw the `syntax-hook.exe ENOENT` error on `v1.3.4`, update to **`v1.3.5` or later** (and optionally add the SYNTAX install folder to your antivirus exclusions if your AV restricts global hooks).

## Code Signing Policy
Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- **Author / Maintainer:** Jitendra Durga Prasad Medisetti (`@jitendradurgaprasad`)
- **Reviewers & Approvers:** `@jitendradurgaprasad` (all releases are built from source via GitHub Actions and manually approved).

## Privacy Policy
This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. When you explicitly trigger an AI action (chat, text rewrite, or key test), SYNTAX sends only your selected/entered text directly to the **Groq** or **Gemini** API using your own configured API key. API keys, chats, documents, and the local RAG index are stored locally on your device.
