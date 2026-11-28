let appState = {
  hasKeys: false,
  keys: [],
  chats: [],
  documents: [],
  settings: { launchOnStartup: true, selectionAssistantEnabled: true }
};

let currentView = 'chat';
let activeChatId = null;
let activeDocId = null;
let isSendingChat = false;

const $ = (id) => document.getElementById(id);

function setView(viewName) {
  currentView = viewName;
  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${viewName}`);
  });
  updateGateVisibility();
}

function updateGateVisibility() {
  const gate = $('apiKeyGate');
  // Gate locks AI Chat (and system-wide assistant) until at least 1 API key is added
  const shouldShowGate = !appState.hasKeys && currentView === 'chat';
  gate.classList.toggle('visible', shouldShowGate);
}

function renderStatusPill() {
  const pill = $('statusPill');
  const text = $('statusText');
  const enabledCount = appState.keys.filter((k) => k.enabled !== false).length;
  if (appState.hasKeys) {
    pill.classList.add('ready');
    text.textContent = `Active • ${enabledCount} Key${enabledCount === 1 ? '' : 's'} Rotating`;
  } else {
    pill.classList.remove('ready');
    text.textContent = 'Add API Key to Unlock';
  }
}

function renderChats() {
  const list = $('chatList');
  list.innerHTML = '';

  if (appState.chats.length === 0) {
    list.innerHTML = '<div class="muted" style="padding:8px;">No saved chats yet.</div>';
  } else {
    if (!activeChatId || !appState.chats.some((c) => c.id === activeChatId)) {
      activeChatId = appState.chats[0].id;
    }
    for (const chat of appState.chats) {
      const item = document.createElement('div');
      item.className = `list-item ${chat.id === activeChatId ? 'active' : ''}`;
      item.innerHTML = `
        <span class="list-item-title"></span>
        <button class="icon-btn" title="Delete chat">✕</button>
      `;
      item.querySelector('.list-item-title').textContent = chat.title || 'New Chat';
      item.addEventListener('click', (e) => {
        if (e.target.closest('.icon-btn')) return;
        activeChatId = chat.id;
        renderChats();
      });
      item.querySelector('.icon-btn').addEventListener('click', async () => {
        await window.syntaxAPI.deleteChat(chat.id);
        if (activeChatId === chat.id) activeChatId = null;
      });
      list.appendChild(item);
    }
  }

  renderActiveChatMessages();
}

function renderActiveChatMessages() {
  const box = $('chatMessages');
  const chat = appState.chats.find((c) => c.id === activeChatId);
  box.innerHTML = '';

  if (!chat || chat.messages.length === 0) {
    box.innerHTML = `
      <div class="muted" style="margin:auto; text-align:center;">
        Start a conversation with SYNTAX AI. Press <span class="kbd">Ctrl+Shift+Alt</span> anytime on your desktop for a fresh chat.
      </div>
    `;
    return;
  }

  for (const m of chat.messages) {
    const el = document.createElement('div');
    el.className = `msg ${m.role === 'user' ? 'user' : 'assistant'}`;
    el.textContent = m.content;

    if (m.role === 'assistant' && m.keyLabel) {
      const meta = document.createElement('div');
      meta.className = 'msg-meta';
      meta.textContent = `${m.provider?.toUpperCase() || 'AI'} • ${m.model || ''} • via ${m.keyLabel}`;
      el.appendChild(meta);
    }
    box.appendChild(el);
  }
  box.scrollTop = box.scrollHeight;
}

async function handleSendChat() {
  if (isSendingChat) return;
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;

  if (!appState.hasKeys) {
    updateGateVisibility();
    return;
  }

  isSendingChat = true;
  $('sendChatBtn').disabled = true;
  input.value = '';

  try {
    if (!activeChatId) {
      const created = await window.syntaxAPI.createChat();
      activeChatId = created.id;
    }
    const res = await window.syntaxAPI.sendChatMessage({ chatId: activeChatId, message: text });
    activeChatId = res.chat.id;
  } catch (err) {
    alert(err.message || 'Failed to get AI response.');
  } finally {
    isSendingChat = false;
    $('sendChatBtn').disabled = false;
    input.focus();
  }
}

// Document Studio
function renderDocs() {
  const list = $('docList');
  list.innerHTML = '';

  if (appState.documents.length === 0) {
    list.innerHTML = '<div class="muted" style="padding:8px;">No saved documents yet.</div>';
  } else {
    for (const doc of appState.documents) {
      const item = document.createElement('div');
      item.className = `list-item ${doc.id === activeDocId ? 'active' : ''}`;
      item.innerHTML = `
        <span class="list-item-title"></span>
        <button class="icon-btn" title="Delete document">✕</button>
      `;
      item.querySelector('.list-item-title').textContent = doc.title || 'Untitled Document';
      item.addEventListener('click', (e) => {
        if (e.target.closest('.icon-btn')) return;
        loadDocIntoEditor(doc);
        renderDocs();
      });
      item.querySelector('.icon-btn').addEventListener('click', async () => {
        await window.syntaxAPI.deleteDocument(doc.id);
        if (activeDocId === doc.id) {
          activeDocId = null;
          $('docTitleInput').value = '';
          $('docEditor').value = '';
          updateDocStats();
        }
      });
      list.appendChild(item);
    }
  }
}

function loadDocIntoEditor(doc) {
  activeDocId = doc.id;
  $('docTitleInput').value = doc.title || '';
  $('docEditor').value = doc.content || '';
  updateDocStats();
}

function updateDocStats() {
  const text = $('docEditor').value || '';
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const chars = text.length;
  const estTokens = Math.ceil(chars / 4);
  $('docStats').textContent = `${words} words • ${chars} chars • ~${estTokens} tokens`;
}

async function runDocAiTransform(mode, customInstruction = '') {
  if (!appState.hasKeys) {
    setView('keys');
    return;
  }
  const editor = $('docEditor');
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const hasSelection = end > start;
  const targetText = hasSelection ? editor.value.slice(start, end) : editor.value;

  if (!targetText.trim()) return;

  const statusEl = $('docAiStatus');
  statusEl.textContent = 'Processing with SYNTAX AI...';
  document.querySelectorAll('.doc-ai-btn').forEach((b) => (b.disabled = true));

  try {
    const res = await window.syntaxAPI.transformText({
      text: targetText,
      mode,
      customInstruction
    });
    if (hasSelection) {
      editor.setRangeText(res.text, start, end, 'select');
    } else {
      editor.value = res.text;
    }
    updateDocStats();
    statusEl.textContent = `Done via ${res.usedKey.label}`;
  } catch (err) {
    statusEl.textContent = err.message || 'Transform failed';
  } finally {
    document.querySelectorAll('.doc-ai-btn').forEach((b) => (b.disabled = false));
  }
}

// API Keys
function renderKeys() {
  $('keyCount').textContent = appState.keys.length;
  const container = $('keysList');
  container.innerHTML = '';

  if (appState.keys.length === 0) {
    container.innerHTML = '<div class="muted" style="margin-top:10px;">No API keys configured yet.</div>';
    return;
  }

  for (const k of appState.keys) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const badgeClass = k.status || 'ready';
    row.innerHTML = `
      <div style="min-width:0; flex:1;">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <strong></strong>
          <span class="badge">${k.provider}</span>
          <span class="badge ${badgeClass}">${badgeClass}</span>
          <span class="muted">${k.model || ''}</span>
        </div>
        <div class="muted" style="margin-top:4px; font-size:12px;">
          ${k.maskedKey} • Requests: ${k.requestsCount || 0} • Errors: ${k.errorCount || 0}
          ${k.lastError ? `<span style="color:var(--danger);"> • ${k.lastError}</span>` : ''}
        </div>
      </div>
      <div style="display:flex; gap:6px; align-items:center;">
        <button class="btn btn-sm test-key-btn">Test</button>
        <button class="btn btn-sm toggle-key-btn">${k.enabled !== false ? 'Disable' : 'Enable'}</button>
        <button class="btn btn-sm del-key-btn" style="color:var(--danger);">Delete</button>
      </div>
    `;
    row.querySelector('strong').textContent = k.label;
    row.querySelector('.test-key-btn').addEventListener('click', async (e) => {
      const btn = e.target;
      btn.textContent = 'Testing...';
      btn.disabled = true;
      try {
        await window.syntaxAPI.testApiKey(k.id);
        btn.textContent = 'OK ✓';
      } catch (err) {
        alert(`Key test failed: ${err.message}`);
        btn.textContent = 'Failed';
      } finally {
        setTimeout(() => {
          btn.textContent = 'Test';
          btn.disabled = false;
        }, 1500);
      }
    });
    row.querySelector('.toggle-key-btn').addEventListener('click', () => {
      window.syntaxAPI.updateApiKey(k.id, { enabled: k.enabled === false });
    });
    row.querySelector('.del-key-btn').addEventListener('click', () => {
      window.syntaxAPI.deleteApiKey(k.id);
    });
    container.appendChild(row);
  }
}

function renderSettings() {
  $('settingStartup').checked = !!appState.settings.launchOnStartup;
  $('settingSelection').checked = !!appState.settings.selectionAssistantEnabled;
}

function renderAll() {
  renderStatusPill();
  updateGateVisibility();
  renderChats();
  renderDocs();
  renderKeys();
  renderSettings();
}

// Wire UI events
document.querySelectorAll('.nav-tab').forEach((tab) => {
  tab.addEventListener('click', () => setView(tab.dataset.view));
});

$('gateAddBtn').addEventListener('click', async () => {
  const key = $('gateKeyInput').value.trim();
  const provider = $('gateProviderSelect').value;
  const label = $('gateLabelInput').value.trim();
  const errEl = $('gateError');
  errEl.style.display = 'none';

  try {
    await window.syntaxAPI.addApiKey({ key, provider, label });
    $('gateKeyInput').value = '';
    $('gateLabelInput').value = '';
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  }
});

$('newChatBtn').addEventListener('click', async () => {
  const chat = await window.syntaxAPI.createChat();
  activeChatId = chat.id;
  renderChats();
  $('chatInput').focus();
});

$('sendChatBtn').addEventListener('click', handleSendChat);
$('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    handleSendChat();
  }
});

$('newDocBtn').addEventListener('click', () => {
  activeDocId = null;
  $('docTitleInput').value = '';
  $('docEditor').value = '';
  updateDocStats();
  renderDocs();
});

$('saveDocBtn').addEventListener('click', async () => {
  const saved = await window.syntaxAPI.saveDocument({
    id: activeDocId,
    title: $('docTitleInput').value,
    content: $('docEditor').value
  });
  activeDocId = saved.id;
  $('docSavedLabel').textContent = 'Saved ✓';
  setTimeout(() => ($('docSavedLabel').textContent = 'Ready'), 1500);
});

$('docEditor').addEventListener('input', updateDocStats);

document.querySelectorAll('.doc-ai-btn').forEach((btn) => {
  btn.addEventListener('click', () => runDocAiTransform(btn.dataset.mode));
});

$('docOtherToggleBtn').addEventListener('click', () => {
  const bar = $('docCustomBar');
  bar.style.display = bar.style.display === 'none' ? 'flex' : 'none';
  if (bar.style.display === 'flex') $('docCustomInput').focus();
});

$('docCustomRunBtn').addEventListener('click', () => {
  const inst = $('docCustomInput').value.trim();
  if (!inst) return;
  runDocAiTransform('custom', inst);
});

$('newKeyProvider').addEventListener('change', (e) => {
  $('newKeyBaseUrl').style.display = e.target.value === 'openai' ? 'block' : 'none';
});

$('addKeyBtn').addEventListener('click', async () => {
  const key = $('newKeyValue').value.trim();
  const label = $('newKeyLabel').value.trim();
  const provider = $('newKeyProvider').value;
  const model = $('newKeyModel').value.trim();
  const baseUrl = $('newKeyBaseUrl').value.trim();

  try {
    await window.syntaxAPI.addApiKey({ key, label, provider, model, baseUrl });
    $('newKeyValue').value = '';
    $('newKeyLabel').value = '';
    $('newKeyModel').value = '';
    $('newKeyBaseUrl').value = '';
  } catch (err) {
    alert(err.message);
  }
});

$('settingStartup').addEventListener('change', (e) => {
  window.syntaxAPI.updateSettings({ launchOnStartup: e.target.checked });
});

$('settingSelection').addEventListener('change', (e) => {
  window.syntaxAPI.updateSettings({ selectionAssistantEnabled: e.target.checked });
});

// IPC listeners
window.syntaxAPI.onStateChanged((next) => {
  appState = next;
  renderAll();
});

window.syntaxAPI.onOpenNewChat((chat) => {
  activeChatId = chat.id;
  setView('chat');
  renderChats();
  $('chatInput').focus();
});

window.syntaxAPI.onNavigate((view) => {
  setView(view || 'chat');
});

// Init
(async function init() {
  appState = await window.syntaxAPI.getState();
  renderAll();
})();
