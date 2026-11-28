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
- **Multi-Key API Pool & Automatic Failover**: Add Gemini (`AIza...`), Groq (`gsk_...`), OpenRouter (`sk-or-...`), or OpenAI-compatible keys. SYNTAX rotates across all enabled keys and automatically fails over on rate limits or errors.
- **Global AI Chatbot Shortcut**: Press `Ctrl + Shift + Alt` (or `Ctrl + Shift + Alt + Space`) anywhere on your desktop to open SYNTAX directly into a **new chat**, while saving all previous chats in history.
- **Document Studio**: Write and save documents inside SYNTAX with inline AI rewriting tools and token/word counters.
- **Startup & Tray**: Launches on Windows startup and stays in the system tray. AI Chat and system-wide selection features unlock as soon as at least one API key is added.

## Running
```powershell
npm run build:hook
npm test
npm start
```
