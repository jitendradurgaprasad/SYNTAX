# SYNTAX

**SYNTAX** is a Windows desktop AI writing studio, system-wide text selection assistant, and multi-key rotating AI chatbot.

## Features
- **System-Wide Text Selection Logo & Dropdown**: Select text in any Windows app to summon the floating **SYNTAX** pill near your cursor with:
  - **Syntax Fixing** (grammar & syntax correction)
  - **Efficient Prompt Making** (low-token prompt optimization)
  - **Writing for College** (academic style)
  - **Writing for Professional** (executive/business tone)
  - **Other** (custom instruction input)
  - **Replace Selection**, **Copy**, or **Open in Chat** directly from the popup.
- **Multi-Key API Pool (Groq & Gemini Only)**: Only **Groq** (`gsk_...`) or **Gemini** (`AIza...`) API keys can be used. SYNTAX prioritizes Groq for instant syntax & coding replies, rotates across all enabled keys, and automatically fails over on rate limits or errors.
- **Global AI Chatbot Shortcut**: Press `Ctrl + Shift + Alt` (or `Ctrl + Shift + Alt + Space`) anywhere on your desktop to open SYNTAX directly into a **new chat**, while saving all previous chats in history.
- **Document Studio**: Write and save documents inside SYNTAX with inline AI rewriting tools and token/word counters.
- **Startup & Tray**: Launches on Windows startup and stays in the system tray. AI Chat and system-wide selection features unlock as soon as at least one API key is added.

## Option 1: Windows Desktop Installer (Next → Next → Finish)
Download and run the standalone Windows installer directly from the **GitHub Releases** page (no Node.js required):
- **[Download SYNTAX-Setup-1.0.0.exe (GitHub Releases)](https://github.com/jitendradurgaprasad/SYNTAX/releases/latest)**

Or build it locally:
```powershell
npm install
npm run build:installer
```
This creates `dist/SYNTAX Setup 1.0.0.exe`, which you can double-click on any Windows PC to install SYNTAX with a standard **Next → Install → Finish** wizard.

## Option 2: Run from Command Line
```powershell
npm install
npm run build:hook
npm test
npm start
```

## Code Signing Policy
Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- **Author / Maintainer:** Jitendra Durga Prasad Medisetti (`@jitendradurgaprasad`)
- **Reviewers & Approvers:** `@jitendradurgaprasad` (all releases are built from source via GitHub Actions and manually approved).

## Privacy Policy
This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. When you explicitly trigger an AI action (chat, text rewrite, or key test), SYNTAX sends only your selected/entered text directly to the **Groq** or **Gemini** API using your own configured API key. API keys, chats, and documents are stored locally on your device.

