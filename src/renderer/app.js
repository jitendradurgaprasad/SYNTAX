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
let editingKeyId = null;
let toastTimer = null;

const PROVIDER_MODELS = {
  gemini: [
    'gemini-flash-latest',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-pro-latest',
    'gemini-2.5-flash'
  ],
  groq: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'],
  openrouter: ['openrouter/free', 'meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-2-9b-it:free'],
  openai: ['gpt-5-mini', 'gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini']
};

const $ = (id) => document.getElementById(id);

function showToast(msg, type = 'info') {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `toast show ${type}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 4500);
}

function detectProviderClient(rawKey) {
  const k = (rawKey || '').trim();
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-')) return 'openai';
  return 'gemini';
}

function populateModelSelect(selectEl, provider, currentModel = '') {
  const resolved = provider === 'auto' ? detectProviderClient($('newKeyValue')?.value || '') : provider;
  const models = PROVIDER_MODELS[resolved] || PROVIDER_MODELS.gemini;
  selectEl.innerHTML = '';

  for (const m of models) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    selectEl.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = 'Custom model…';
  selectEl.appendChild(customOpt);

  if (currentModel && models.includes(currentModel)) {
    selectEl.value = currentModel;
  } else if (currentModel) {
    selectEl.value = '__custom__';
  } else {
    selectEl.value = models[0];
  }
}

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
    showToast(err.message || 'Failed to get AI response.', 'error');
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
    row.style.flexDirection = 'column';
    row.style.alignItems = 'stretch';
    const badgeClass = k.status || 'ready';
    const isEditing = editingKeyId === k.id;

    row.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
        <div style="min-width:0; flex:1;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong class="key-label-text"></strong>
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
          <button class="btn btn-sm edit-key-btn">${isEditing ? 'Close' : 'Edit'}</button>
          <button class="btn btn-sm test-key-btn">Test</button>
          <button class="btn btn-sm toggle-key-btn">${k.enabled !== false ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-sm del-key-btn" style="color:var(--danger);">Delete</button>
        </div>
      </div>
    `;
    row.querySelector('.key-label-text').textContent = k.label;

    row.querySelector('.edit-key-btn').addEventListener('click', () => {
      editingKeyId = isEditing ? null : k.id;
      renderKeys();
    });

    row.querySelector('.test-key-btn').addEventListener('click', async (e) => {
      const btn = e.target;
      btn.textContent = 'Testing...';
      btn.disabled = true;
      try {
        await window.syntaxAPI.testApiKey(k.id);
        showToast(`${k.label} is working!`, 'success');
      } catch (err) {
        showToast(`Key test failed: ${err.message}`, 'error');
      } finally {
        btn.textContent = 'Test';
        btn.disabled = false;
      }
    });

    row.querySelector('.toggle-key-btn').addEventListener('click', () => {
      window.syntaxAPI.updateApiKey(k.id, { enabled: k.enabled === false });
    });

    row.querySelector('.del-key-btn').addEventListener('click', () => {
      if (editingKeyId === k.id) editingKeyId = null;
      window.syntaxAPI.deleteApiKey(k.id);
    });

    if (isEditing) {
      const form = document.createElement('div');
      form.className = 'key-edit-form';
      form.innerHTML = `
        <div class="grid-2">
          <input class="input edit-label" type="text" placeholder="Label" />
          <input class="input edit-key" type="password" placeholder="New API key (leave blank to keep current)" />
        </div>
        <div class="grid-2">
          <select class="select edit-provider">
            <option value="gemini">Google Gemini</option>
            <option value="groq">Groq (Free Tier)</option>
            <option value="openrouter">OpenRouter</option>
            <option value="openai">OpenAI / Custom</option>
          </select>
          <select class="select edit-model-select"></select>
        </div>
        <input class="input edit-model-custom" type="text" placeholder="Custom model ID" style="display:none;" />
        <div style="display:flex; gap:8px; justify-content:flex-end;">
          <button class="btn btn-sm cancel-edit-btn">Cancel</button>
          <button class="btn btn-primary btn-sm save-edit-btn">Save Changes</button>
        </div>
      `;

      const labelEl = form.querySelector('.edit-label');
      const keyEl = form.querySelector('.edit-key');
      const provEl = form.querySelector('.edit-provider');
      const modSel = form.querySelector('.edit-model-select');
      const modCust = form.querySelector('.edit-model-custom');

      labelEl.value = k.label || '';
      provEl.value = k.provider || 'gemini';
      populateModelSelect(modSel, provEl.value, k.model || '');
      if (modSel.value === '__custom__') {
        modCust.style.display = 'block';
        modCust.value = k.model || '';
      }

      provEl.addEventListener('change', () => {
        populateModelSelect(modSel, provEl.value, '');
        modCust.style.display = modSel.value === '__custom__' ? 'block' : 'none';
      });
      modSel.addEventListener('change', () => {
        modCust.style.display = modSel.value === '__custom__' ? 'block' : 'none';
      });

      form.querySelector('.cancel-edit-btn').addEventListener('click', () => {
        editingKeyId = null;
        renderKeys();
      });

      form.querySelector('.save-edit-btn').addEventListener('click', async () => {
        const chosenModel = modSel.value === '__custom__' ? modCust.value.trim() : modSel.value;
        const patch = {
          label: labelEl.value.trim() || k.label,
          provider: provEl.value,
          model: chosenModel || k.model,
          status: 'ready',
          cooldownUntil: 0,
          lastError: ''
        };
        const newRawKey = keyEl.value.trim();
        if (newRawKey) {
          patch.key = newRawKey;
        }
        await window.syntaxAPI.updateApiKey(k.id, patch);
        editingKeyId = null;
        showToast('API key updated.', 'success');
      });

      row.appendChild(form);
    }

    container.appendChild(row);
  }
}

const DEFAULT_FLOATING_TABS = [
  {
    id: 'syntax_fix',
    label: 'Syntax Correcting',
    subtitle: 'Grammar & clean syntax',
    prompt:
      'You are SYNTAX, an expert grammar and syntax editor. Fix all grammatical, spelling, punctuation, and syntax mistakes in the user text while preserving its original meaning and intent. Return ONLY the corrected text with no preamble or quotes.'
  },
  {
    id: 'low_token_prompt',
    label: 'Prompt Correcting',
    subtitle: 'Low-token AI prompt',
    prompt:
      'You are SYNTAX, a prompt compression and optimization specialist. Rewrite the user text into a highly efficient, low-token AI prompt that keeps every constraint, goal, and instruction crystal clear using minimal tokens. Return ONLY the optimized prompt.'
  },
  {
    id: 'coding',
    label: 'Coding Expert',
    subtitle: 'Fix bugs & optimize code',
    prompt:
      'You are SYNTAX, an expert software engineer. Analyze the provided code, fix any syntax errors, bugs, or logical mistakes, and rewrite it to be clean, idiomatic, and maximally efficient while preserving behavior. Return ONLY the corrected, efficient code without extra prose.'
  }
];

let draftFloatingTabs = [];

function renderFloatingTabsEditor() {
  const container = $('floatingTabsEditor');
  if (!container) return;
  container.innerHTML = '';

  draftFloatingTabs.forEach((tab, idx) => {
    const box = document.createElement('div');
    box.className = 'key-row';
    box.style.flexDirection = 'column';
    box.style.alignItems = 'stretch';
    box.style.gap = '8px';
    box.innerHTML = `
      <div class="grid-2">
        <input class="input tab-label-input" type="text" placeholder="Tab Name (e.g. Coding Expert)" />
        <input class="input tab-sub-input" type="text" placeholder="Short subtitle (e.g. Fix bugs & optimize)" />
      </div>
      <div style="display:flex; gap:8px; align-items:flex-start;">
        <textarea class="textarea tab-prompt-input" rows="2" placeholder="AI instruction for this tab..."></textarea>
        <button class="btn btn-sm del-tab-btn" style="color:var(--danger); flex-shrink:0;" title="Remove tab">Delete</button>
      </div>
    `;

    const labelEl = box.querySelector('.tab-label-input');
    const subEl = box.querySelector('.tab-sub-input');
    const promptEl = box.querySelector('.tab-prompt-input');

    labelEl.value = tab.label || '';
    subEl.value = tab.subtitle || '';
    promptEl.value = tab.prompt || '';

    labelEl.addEventListener('input', (e) => (draftFloatingTabs[idx].label = e.target.value));
    subEl.addEventListener('input', (e) => (draftFloatingTabs[idx].subtitle = e.target.value));
    promptEl.addEventListener('input', (e) => (draftFloatingTabs[idx].prompt = e.target.value));

    box.querySelector('.del-tab-btn').addEventListener('click', () => {
      draftFloatingTabs.splice(idx, 1);
      renderFloatingTabsEditor();
    });

    container.appendChild(box);
  });
}

function renderSettings() {
  $('settingStartup').checked = !!appState.settings.launchOnStartup;
  $('settingSelection').checked = !!appState.settings.selectionAssistantEnabled;
  const sourceTabs =
    Array.isArray(appState.settings.floatingTabs) && appState.settings.floatingTabs.length > 0
      ? appState.settings.floatingTabs
      : DEFAULT_FLOATING_TABS;
  draftFloatingTabs = JSON.parse(JSON.stringify(sourceTabs));
  renderFloatingTabsEditor();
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

document.querySelectorAll('.external-link').forEach((btn) => {
  btn.addEventListener('click', () => {
    const url = btn.dataset.url;
    if (url) window.syntaxAPI.openExternal(url);
  });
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

function syncAddKeyModelOptions() {
  const provider = $('newKeyProvider').value;
  populateModelSelect($('newKeyModelSelect'), provider, '');
  $('newKeyModelCustom').style.display = $('newKeyModelSelect').value === '__custom__' ? 'block' : 'none';
  $('newKeyBaseUrl').style.display = provider === 'openai' ? 'block' : 'none';
}

$('newKeyProvider').addEventListener('change', syncAddKeyModelOptions);
$('newKeyValue').addEventListener('input', () => {
  if ($('newKeyProvider').value === 'auto') {
    syncAddKeyModelOptions();
  }
});
$('newKeyModelSelect').addEventListener('change', () => {
  $('newKeyModelCustom').style.display = $('newKeyModelSelect').value === '__custom__' ? 'block' : 'none';
});
syncAddKeyModelOptions();

$('addKeyBtn').addEventListener('click', async () => {
  const key = $('newKeyValue').value.trim();
  const label = $('newKeyLabel').value.trim();
  const provider = $('newKeyProvider').value;
  const selModel = $('newKeyModelSelect').value;
  const model = selModel === '__custom__' ? $('newKeyModelCustom').value.trim() : selModel;
  const baseUrl = $('newKeyBaseUrl').value.trim();

  try {
    await window.syntaxAPI.addApiKey({ key, label, provider, model, baseUrl });
    $('newKeyValue').value = '';
    $('newKeyLabel').value = '';
    $('newKeyModelCustom').value = '';
    $('newKeyBaseUrl').value = '';
    syncAddKeyModelOptions();
    showToast('API key added!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('settingStartup').addEventListener('change', (e) => {
  window.syntaxAPI.updateSettings({ launchOnStartup: e.target.checked });
});

$('settingSelection').addEventListener('change', (e) => {
  window.syntaxAPI.updateSettings({ selectionAssistantEnabled: e.target.checked });
});

$('addFloatingTabBtn').addEventListener('click', () => {
  draftFloatingTabs.push({
    id: 'custom_' + Date.now(),
    label: 'Custom Action',
    subtitle: 'Custom AI rewrite',
    prompt: 'Rewrite the provided text clearly and concisely. Return ONLY the rewritten text.'
  });
  renderFloatingTabsEditor();
});

$('resetFloatingTabsBtn').addEventListener('click', async () => {
  draftFloatingTabs = JSON.parse(JSON.stringify(DEFAULT_FLOATING_TABS));
  await window.syntaxAPI.updateSettings({ floatingTabs: draftFloatingTabs });
  renderFloatingTabsEditor();
  showToast('Floating SYNTAX tabs reset to defaults.', 'success');
});

$('saveFloatingTabsBtn').addEventListener('click', async () => {
  const cleaned = draftFloatingTabs
    .map((t, i) => ({
      id: t.id || `custom_${i}`,
      label: (t.label || '').trim() || `Action ${i + 1}`,
      subtitle: (t.subtitle || '').trim(),
      prompt: (t.prompt || '').trim() || 'Follow the user instruction precisely.'
    }));
  if (cleaned.length === 0) {
    showToast('Keep at least one action tab.', 'error');
    return;
  }
  await window.syntaxAPI.updateSettings({ floatingTabs: cleaned });
  showToast('Floating SYNTAX tabs saved!', 'success');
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
