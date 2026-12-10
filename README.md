# SYNTAX

**SYNTAX** is a Windows desktop AI writing studio, coding assistant, local RAG knowledge agent, and system-wide text selection assistant powered by **Groq** and **Gemini**.

## Features
- **System-Wide Floating Selection Assistant**: Highlight text or code in any Windows app (PowerPoint, Telegram, VS Code, Chrome, Word, Notepad) to summon the floating **SYNTAX** pill right above the first letter of the textbox:
  - **Syntax Correcting** (grammar & syntax correction — prioritizes Groq for instant replies)
  - **Prompt Correcting** (low-token AI prompt optimization)
  - **Coding Expert** (fixes bugs/mistakes and optimizes code — prioritizes Groq for instant replies)
  - **Other** (custom instruction input)
  - **Replace Selection (`Shift + Alt`)**, **Copy**, or **Open in Chat** directly from the popup.
  - All floating action tabs can be customized, renamed, or edited in **Settings → Floating SYNTAX Icon Tabs**.
- **Local RAG Knowledge Base Agent**:
  - Index local **PDFs** (including 15–20+ page documents), files, project folders, or quick notes in the **Knowledge Base (RAG)** tab.
  - Uses hybrid retrieval (Gemini vector embeddings when available + local TF-IDF cosine similarity) and a multi-step query-planning agent in **AI Chat** (`RAG: ON / OFF`) with source citation chips.
- **Global AI Chatbot (`Ctrl + Shift + Alt`)**:
  - Press `Ctrl + Shift + Alt` (or `Ctrl + Shift + Alt + Space`) anywhere on your desktop to open SYNTAX directly into a **new chat**, while keeping previous chats saved.
  - Formatted Markdown, tables, and code blocks with one-click Copy, fast line-by-line fade-in replies, and an animated kurtosis wave loader.
  - **White / Black Programmer Theme**: Clean white default theme with grey chat bubbles and a **🌙 / ☀️** toggle in the top bar.
- **Multi-Key API Pool (Groq & Gemini Only)**:
  - Only **Groq** (`gsk_...`) or **Gemini** (`AIza...`) API keys can be used. SYNTAX prioritizes Groq for instant syntax & coding replies, rotates across enabled keys, and fails over automatically on rate limits.
- **Document Studio & Built-In User Manual**:
  - Draft and rewrite documents in-app with live word/token counters, plus a **User Manual** tab in the navbar with direct links to obtain Groq and Gemini API keys.
- **Startup & System Tray**: Launches on Windows startup and stays in the system tray.

## Option 1: Windows Desktop Installer (Next → Next → Finish)
Download and run the standalone Windows installer directly from **GitHub Releases** (no Node.js required):
- **[Download Latest SYNTAX Installer (GitHub Releases)](https://github.com/jitendradurgaprasad/SYNTAX/releases/latest)**

Or build it locally:
```powershell
npm install
npm run build:installer
```
This creates `dist/SYNTAX-Setup-<version>.exe`, which you can double-click on any Windows PC to install SYNTAX with a standard **Next → Install → Finish** wizard.

## Option 2: Run from Command Line
```powershell
npm install
npm run build:hook
npm test
npm start
```

## Antivirus & Previous Version Note (`v1.3.4` → `v1.3.5`)
- **Known issue in `v1.3.4` (and earlier):** Because `syntax-hook.exe` is an unsigned helper executable that listens for global text selections and keyboard shortcuts (`Ctrl + Shift + Alt`, `Shift + Alt`), **McAfee** and some other strict antivirus software can falsely flag and delete/quarantine `resources/syntax-hook.exe` after installation. In `v1.3.4` and earlier, this caused SYNTAX to crash on startup with `Error: spawn ... syntax-hook.exe ENOENT`.
- **Fixed in `v1.3.5`:** SYNTAX now catches missing or blocked hook executable errors without crashing and automatically falls back to running `SyntaxHook.cs` through Windows' signed PowerShell (`resources/native/run-hook.ps1`). If you saw the `syntax-hook.exe ENOENT` error on `v1.3.4`, update to **`v1.3.5` or later** (and optionally add the SYNTAX install folder to your antivirus exclusions if your AV restricts global hooks).

## Code Signing Policy
Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- **Author / Maintainer:** Jitendra Durga Prasad Medisetti (`@jitendradurgaprasad`)
- **Reviewers & Approvers:** `@jitendradurgaprasad` (all releases are built from source via GitHub Actions and manually approved).

## Privacy Policy
This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. When you explicitly trigger an AI action (chat, text rewrite, or key test), SYNTAX sends only your selected/entered text directly to the **Groq** or **Gemini** API using your own configured API key. API keys, chats, documents, and the local RAG index are stored locally on your device.
