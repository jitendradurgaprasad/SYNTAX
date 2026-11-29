const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const os = require('os');

const outDir = path.join(__dirname, '..', 'src', 'assets', 'manual');

app.on('window-all-closed', (e) => e.preventDefault());

async function captureHtml(win, htmlContent, width, height, outPath) {
  const tmpHtml = path.join(os.tmpdir(), `syntax-shot-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(tmpHtml, htmlContent, 'utf8');
  win.setSize(width, height);
  await win.loadFile(tmpHtml);
  await new Promise((r) => setTimeout(r, 250));
  const image = await win.webContents.capturePage();
  fs.writeFileSync(outPath, image.toPNG());
  try { fs.unlinkSync(tmpHtml); } catch {}
}

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const stylesCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
  const win = new BrowserWindow({
    width: 560,
    height: 340,
    show: false,
    backgroundColor: '#0b0e17',
    webPreferences: { offscreen: true }
  });

  // 1. System-Wide Selection Assistant Screenshot
  const selectionHtml = `<!DOCTYPE html><html><head><style>
    * { box-sizing: border-box; font-family: 'Segoe UI', sans-serif; }
    body { margin:0; padding:18px; background:#090d16; color:#eef2ff; }
    .desktop-mock {
      background: linear-gradient(145deg, #131a2c, #0d1220);
      border: 1px solid rgba(148,163,184,0.18);
      border-radius: 14px; padding: 16px; position: relative;
    }
    .panel {
      width: 340px; background: #101524;
      border: 1px solid rgba(124,92,255,0.65); border-radius: 12px;
      box-shadow: 0 14px 36px rgba(0,0,0,0.65); overflow: hidden; margin-bottom: 12px;
    }
    .panel-header {
      padding: 8px 12px; background: #161c30; border-bottom: 1px solid rgba(148,163,184,0.14);
      display:flex; align-items:center; justify-content:space-between; font-size:11px; font-weight:700;
    }
    .dot { width:16px; height:16px; border-radius:5px; background:linear-gradient(135deg,#38bdf8,#7c5cff); display:inline-grid; place-items:center; font-size:10px; color:#fff; margin-right:6px; }
    .opts { padding:7px; display:flex; flex-direction:column; gap:4px; }
    .opt { display:flex; justify-content:space-between; padding:7px 10px; background:#161c30; border:1px solid rgba(148,163,184,0.12); border-radius:7px; font-size:12px; font-weight:600; }
    .opt.hl { background:#1f2744; border-color:rgba(124,92,255,0.6); }
    .sub { font-size:10px; color:#94a3b8; font-weight:400; }
    .textbox {
      background:#0b0e17; border:1px solid rgba(56,189,248,0.4); border-radius:10px;
      padding:10px 12px; font-size:13px; color:#e2e8f0;
    }
    .selected { background: rgba(124,92,255,0.38); padding: 2px 4px; border-radius: 4px; }
  </style></head><body>
    <div class="desktop-mock">
      <div class="panel">
        <div class="panel-header">
          <div><span class="dot">S</span>SYNTAX ACTIONS</div>
          <span style="color:#94a3b8;">✕</span>
        </div>
        <div class="opts">
          <div class="opt hl"><span>Syntax Fixing</span><span class="sub">Grammar &amp; clean syntax</span></div>
          <div class="opt"><span>Efficient Prompt Making</span><span class="sub">Low-token AI prompt</span></div>
          <div class="opt"><span>Writing for College</span><span class="sub">Academic style</span></div>
          <div class="opt"><span>Writing for Professional</span><span class="sub">Executive tone</span></div>
          <div class="opt"><span>Other</span><span class="sub">Type your own purpose</span></div>
        </div>
      </div>
      <div class="textbox">
        <span class="selected">hey pls send me the report asap i need it for meeting</span>
      </div>
    </div>
  </body></html>`;
  await captureHtml(win, selectionHtml, 420, 340, path.join(outDir, 'manual-selection.png'));

  // 2. Global AI Chatbot Screenshot
  const chatHtml = `<!DOCTYPE html><html><head><style>${stylesCss}
    body { overflow:hidden; }
    .app-shell { height: 100vh; }
    .sidebar { width: 175px; padding: 10px; }
    .chat-messages { padding: 14px; gap: 10px; }
  </style></head><body>
    <div class="app-shell">
      <header class="topbar" style="height:44px; padding:0 12px;">
        <div class="brand" style="font-size:13px;"><div class="brand-badge" style="width:24px;height:24px;font-size:12px;">S</div>SYNTAX</div>
        <div class="status-pill ready" style="font-size:11px; padding:3px 9px;"><span class="status-dot"></span>Active • 2 Keys Rotating</div>
      </header>
      <main class="main-area" style="display:flex;">
        <section class="view active" style="width:100%;">
          <aside class="sidebar">
            <button class="btn btn-primary btn-sm">+ New Chat</button>
            <div class="muted" style="font-size:10px; text-align:center;">Shortcut: <span class="kbd" style="font-size:10px;">Ctrl+Shift+Alt</span></div>
            <div class="sidebar-list">
              <div class="list-item active"><span class="list-item-title">Email Draft Fix</span></div>
              <div class="list-item"><span class="list-item-title">Low-Token Prompt</span></div>
            </div>
          </aside>
          <div class="chat-main">
            <div class="chat-messages">
              <div class="msg user" style="font-size:12px; padding:9px 12px;">Make this concise: Please send the quarterly report before 5 PM.</div>
              <div class="msg assistant" style="font-size:12px; padding:9px 12px;">Please send the Q3 report by 5 PM today.<div class="msg-meta" style="font-size:10px;">GROQ • llama-3.3-70b-versatile • via Groq Key 1</div></div>
            </div>
            <div class="chat-composer" style="padding:10px 12px;">
              <textarea class="textarea" rows="1" style="min-height:34px; font-size:12px;">Ask SYNTAX anything...</textarea>
              <button class="btn btn-primary btn-sm">Send</button>
            </div>
          </div>
        </section>
      </main>
    </div>
  </body></html>`;
  await captureHtml(win, chatHtml, 560, 340, path.join(outDir, 'manual-chat.png'));

  // 3. Document Studio Screenshot
  const docsHtml = `<!DOCTYPE html><html><head><style>${stylesCss}
    body { overflow:hidden; }
    .app-shell { height: 100vh; }
    .sidebar { width: 155px; padding: 10px; }
  </style></head><body>
    <div class="app-shell">
      <header class="topbar" style="height:44px; padding:0 12px;">
        <div class="brand" style="font-size:13px;"><div class="brand-badge" style="width:24px;height:24px;font-size:12px;">S</div>SYNTAX</div>
        <div class="nav-tabs">
          <button class="nav-tab" style="padding:5px 10px; font-size:12px;">AI Chat</button>
          <button class="nav-tab active" style="padding:5px 10px; font-size:12px;">Document Studio</button>
        </div>
      </header>
      <main class="main-area" style="display:flex;">
        <section class="view active" style="width:100%;">
          <aside class="sidebar">
            <button class="btn btn-primary btn-sm">+ New Document</button>
            <div class="sidebar-list">
              <div class="list-item active"><span class="list-item-title">Project Proposal</span></div>
              <div class="list-item"><span class="list-item-title">College Essay</span></div>
            </div>
          </aside>
          <div class="doc-main">
            <div class="doc-toolbar" style="padding:8px 12px; gap:5px;">
              <button class="btn btn-sm" style="font-size:11px;">Syntax Fixing</button>
              <button class="btn btn-sm" style="font-size:11px;">Efficient Prompt</button>
              <button class="btn btn-sm" style="font-size:11px;">College</button>
              <button class="btn btn-sm" style="font-size:11px;">Professional</button>
            </div>
            <div class="doc-title-row" style="padding:10px 14px 0;"><input class="doc-title-input" style="font-size:16px;" value="Project Proposal" /></div>
            <textarea class="doc-editor" style="padding:10px 14px; font-size:13px;">Our AI writing assistant helps teams draft clear, mistake-free documents and optimized prompts in seconds.</textarea>
            <div class="doc-footer" style="padding:6px 14px; font-size:11px;"><span>16 words • 102 chars • ~26 tokens</span><span>Saved ✓</span></div>
          </div>
        </section>
      </main>
    </div>
  </body></html>`;
  await captureHtml(win, docsHtml, 560, 340, path.join(outDir, 'manual-docs.png'));

  // 4. Multi-Key Pool Screenshot
  const keysHtml = `<!DOCTYPE html><html><head><style>${stylesCss}
    body { overflow:hidden; }
    .scroll-view { padding: 14px; }
    .card { padding: 14px; margin-bottom: 10px; }
  </style></head><body>
    <div class="scroll-view">
      <div class="card">
        <h3 style="font-size:14px;">Configured Keys (2)</h3>
        <div class="key-row">
          <div style="flex:1;">
            <div style="display:flex; align-items:center; gap:6px;">
              <strong>Gemini Key 1</strong><span class="badge">gemini</span><span class="badge active">active</span><span class="muted" style="font-size:11px;">gemini-2.5-flash</span>
            </div>
            <div class="muted" style="font-size:11px; margin-top:3px;">AIzaSy••••9xK2 • Requests: 14 • Errors: 0</div>
          </div>
          <div style="display:flex; gap:5px;">
            <button class="btn btn-sm">Edit</button><button class="btn btn-sm">Test</button>
          </div>
        </div>
        <div class="key-row">
          <div style="flex:1;">
            <div style="display:flex; align-items:center; gap:6px;">
              <strong>Groq Free Key</strong><span class="badge">groq</span><span class="badge active">active</span><span class="muted" style="font-size:11px;">llama-3.3-70b-versatile</span>
            </div>
            <div class="muted" style="font-size:11px; margin-top:3px;">gsk_Vm••••m2HJ • Requests: 13 • Errors: 0</div>
          </div>
          <div style="display:flex; gap:5px;">
            <button class="btn btn-sm">Edit</button><button class="btn btn-sm">Test</button>
          </div>
        </div>
      </div>
    </div>
  </body></html>`;
  await captureHtml(win, keysHtml, 560, 260, path.join(outDir, 'manual-keys.png'));
  win.destroy();

  console.log('Captured all manual screenshots into', outDir);
  app.quit();
});
