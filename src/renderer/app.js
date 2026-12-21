let appState = {
  hasKeys: false,
  keys: [],
  chats: [],
  documents: [],
  settings: { launchOnStartup: true, selectionAssistantEnabled: true, ragEnabled: true, theme: 'light' },
  ragStats: { docCount: 0, chunkCount: 0, docs: [] }
};

let currentView = 'chat';
let activeChatId = null;
let activeDocId = null;
const pendingChats = new Map(); // chatId -> { baselineMsgCount, requestToken }
let editingKeyId = null;
let toastTimer = null;
let animatingMessageId = null;
let forceScrollToBottom = true;
let activeRevealTimer = null;
const expandedInspectorIds = new Set();
let sessionMemoryExpanded = false;

const PROVIDER_MODELS = {
  groq: ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
  gemini: [
    'gemini-flash-latest',
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-pro-latest',
    'gemini-2.5-flash'
  ]
};

const MODEL_DESCRIPTIONS = {
  'qwen/qwen3.8-27b': 'Recommended Groq default — fast, accurate coding, syntax fixes, and language conversion.',
  'openai/gpt-oss-120b': 'Best for deep multi-file code analysis and complex architecture reasoning.',
  'openai/gpt-oss-20b': 'Ultra-low latency for instant quick rewrites and lightweight chat.',
  'llama-3.3-70b-versatile': 'Balanced general-purpose writing, summarizing, and everyday chat.',
  'gemini-flash-latest': 'Recommended Gemini default — fast responses, huge context window, plus Hybrid RAG embeddings.',
  'gemini-3.8-flash': 'Next-gen fast reasoning & multi-step document Q&A.',
  'gemini-3.7-flash': 'Fast, reliable chat and structured document extraction.',
  'gemini-4-hydrogen': 'Lightweight fast tier for quick turns.',
  'gemini-4-neon': 'High-throughput balanced tier.',
  'gemini-pro-latest': 'Heaviest reasoning model for dense research & tricky debugging.',
  'gemini-2.5-flash': 'Stable fallback model for general chat and summarization.',
  __custom__: 'Enter any exact model ID supported by your selected provider.'
};

const KEY_GUIDE_TABS = {
  groq: {
    steps: [
      'Open console.groq.com/keys and sign in (free account, no credit card needed).',
      'Click "API Keys" in the left menu, then click "+ Create API Key".',
      'Name your key (e.g. "SYNTAX-Key-1"), click Submit, and copy the secret starting with gsk_...',
      'Paste into SYNTAX and pick qwen/qwen3.8-27b (Recommended) or openai/gpt-oss-120b.',
      'Collecting multiple keys: repeat "+ Create API Key" for extra keys (or teammates/accounts) so SYNTAX rotates automatically when free-tier limits hit.'
    ],
    img: '../assets/manual/groq-key-guide.svg',
    alt: 'Virtual screenshot showing how to create a Groq API key',
    ctaLabel: 'Open Groq Console (Get gsk_... Key) ↗',
    ctaUrl: 'https://console.groq.com/keys'
  },
  gemini: {
    steps: [
      'Open aistudio.google.com/apikey and sign in with your personal Google / Gmail account.',
      'Click "Get API key" on the left panel, then click "+ Create API key".',
      'Choose "Create API key in new project" and copy the generated key starting with AIza...',
      'Paste into SYNTAX and select gemini-flash-latest (Recommended) or gemini-pro-latest.',
      'Bonus: adding even 1 Gemini key also enables vector embeddings for Hybrid RAG PDF search.'
    ],
    img: '../assets/manual/gemini-key-guide.svg',
    alt: 'Virtual screenshot showing how to create a Google Gemini API key',
    ctaLabel: 'Open Google AI Studio (Get AIza... Key) ↗',
    ctaUrl: 'https://aistudio.google.com/apikey'
  }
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
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('AIza')) return 'gemini';
  return 'gemini';
}

function populateModelSelect(selectEl, provider, currentModel = '', keyInputEl = $('newKeyValue')) {
  const resolved = provider === 'auto' ? detectProviderClient(keyInputEl?.value || '') : provider;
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

function getModelHintText(provider, modelValue, keyValue = '') {
  const resolved = provider === 'auto' ? detectProviderClient(keyValue) : provider;
  const desc = MODEL_DESCRIPTIONS[modelValue] || `Custom model on ${resolved.toUpperCase()}.`;
  const tag = resolved === 'groq' ? 'Groq' : 'Gemini';
  return `${tag} (${modelValue === '__custom__' ? 'Custom' : modelValue}): ${desc}`;
}

function wireModelPicker({ providerEl, keyEl, modelEl, customEl, hintEl }) {
  if (!providerEl || !modelEl) return () => {};
  const syncHint = () => {
    if (customEl) {
      customEl.style.display = modelEl.value === '__custom__' ? 'block' : 'none';
    }
    if (hintEl) {
      hintEl.textContent = getModelHintText(providerEl.value, modelEl.value, keyEl?.value || '');
    }
  };
  const syncAll = () => {
    populateModelSelect(modelEl, providerEl.value, '', keyEl);
    syncHint();
  };

  providerEl.addEventListener('change', syncAll);
  keyEl?.addEventListener('input', () => {
    if (providerEl.value === 'auto') syncAll();
    else syncHint();
  });
  modelEl.addEventListener('change', syncHint);
  syncAll();
  return syncAll;
}

function renderKeyGuideSection(container, { title = 'Step-by-Step: How to Collect Keys & Pick a Model' } = {}) {
  if (!container) return;
  let activeTab = 'groq';

  const card = document.createElement('div');
  card.className = 'guide-card';
  card.innerHTML = `
    <div class="guide-header">
      <div>
        <h3 style="margin:0 0 2px; font-size:15px;">${escapeHtml(title)}</h3>
        <div class="muted" style="font-size:12px;">Follow the virtual screenshots or flow map below to create keys, pick a model, and rotate multiple keys.</div>
      </div>
      <div class="guide-tabs" role="tablist">
        <button type="button" class="guide-tab-btn active" data-tab="groq">1. Groq Key (gsk_)</button>
        <button type="button" class="guide-tab-btn" data-tab="gemini">2. Gemini Key (AIza)</button>
        <button type="button" class="guide-tab-btn" data-tab="flow">3. Flow Map &amp; Models</button>
      </div>
    </div>
    <div class="guide-body"></div>
  `;

  const bodyEl = card.querySelector('.guide-body');
  const renderTab = (tab) => {
    activeTab = tab;
    card.querySelectorAll('.guide-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });

    if (tab === 'flow') {
      bodyEl.innerHTML = `
        <div class="guide-shot-wrap">
          <img class="guide-shot" src="../assets/manual/key-model-flow.svg" alt="API Key Collection and Model Selection Flow Map" />
        </div>
        <div class="model-cheat-grid">
          <div class="model-cheat-card">
            <strong>Best for Speed &amp; Coding (Groq)</strong>
            Use <code>qwen/qwen3.8-27b</code> (recommended default) or <code>openai/gpt-oss-120b</code> for deep code conversions.
          </div>
          <div class="model-cheat-card">
            <strong>Best for Long PDFs &amp; Hybrid RAG (Gemini)</strong>
            Use <code>gemini-flash-latest</code> for large PDFs and vector embeddings, or <code>gemini-pro-latest</code> for heavy reasoning.
          </div>
          <div class="model-cheat-card">
            <strong>Why Add Multiple Keys?</strong>
            Free-tier keys have per-minute limits. Collecting 2–4 individual keys lets SYNTAX rotate evenly and auto-failover without pausing.
          </div>
        </div>
      `;
      return;
    }

    const cfg = KEY_GUIDE_TABS[tab];
    const stepsHtml = cfg.steps
      .map((txt, i) => `<li class="guide-step"><span class="guide-step-num">${i + 1}</span><span>${escapeHtml(txt)}</span></li>`)
      .join('');

    bodyEl.innerHTML = `
      <div class="guide-split">
        <div style="display:flex; flex-direction:column; gap:10px;">
          <ol class="guide-steps">${stepsHtml}</ol>
          <div>
            <button type="button" class="btn btn-primary btn-sm guide-ext-btn">${escapeHtml(cfg.ctaLabel)}</button>
          </div>
        </div>
        <div class="guide-shot-wrap">
          <img class="guide-shot" src="${cfg.img}" alt="${escapeHtml(cfg.alt)}" />
        </div>
      </div>
    `;
    bodyEl.querySelector('.guide-ext-btn')?.addEventListener('click', () => {
      window.syntaxAPI.openExternal(cfg.ctaUrl);
    });
  };

  card.querySelectorAll('.guide-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => renderTab(btn.dataset.tab));
  });

  container.innerHTML = '';
  container.appendChild(card);
  renderTab(activeTab);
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

function syncChatActionButton() {
  const btn = $('sendChatBtn');
  if (!btn) return;
  const isPending = Boolean(activeChatId && pendingChats.has(activeChatId));
  if (isPending) {
    btn.className = 'btn btn-stop';
    btn.disabled = false;
    btn.title = 'Stop current response and send a new prompt';
    btn.innerHTML =
      '<span class="stop-btn-icon" aria-hidden="true"><span class="stop-ring"></span><span class="stop-square"></span></span><span>Stop</span>';
  } else {
    btn.className = 'btn btn-primary';
    btn.disabled = false;
    btn.title = 'Send message (Enter)';
    btn.textContent = 'Send';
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
      const isPending = pendingChats.has(chat.id);
      item.className = `list-item ${chat.id === activeChatId ? 'active' : ''}`;
      item.innerHTML = `
        <span class="list-item-title-wrap">
          ${isPending ? '<span class="chat-pending-dot" title="Generating response…"></span>' : ''}
          <span class="list-item-title"></span>
        </span>
        <button class="icon-btn" title="Delete chat">✕</button>
      `;
      item.querySelector('.list-item-title').textContent = chat.title || 'New Chat';
      item.addEventListener('click', (e) => {
        if (e.target.closest('.icon-btn')) return;
        activeChatId = chat.id;
        forceScrollToBottom = true;
        renderChats();
      });
      item.querySelector('.icon-btn').addEventListener('click', async () => {
        pendingChats.delete(chat.id);
        await window.syntaxAPI.deleteChat(chat.id);
        if (activeChatId === chat.id) activeChatId = null;
      });
      list.appendChild(item);
    }
  }

  syncChatActionButton();
  renderActiveChatMessages();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMd(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code class="md-inline">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function renderMarkdown(rawText) {
  const codeBlocks = [];
  let text = String(rawText || '').replace(/```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: lang || 'code', code: code.replace(/\r?\n$/, '') });
    return `\n@@CODEBLOCK_${idx}@@\n`;
  });

  // Extract \[ ... \] or $$ ... $$ display formulas
  const mathBlocks = [];
  text = text.replace(/\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g, (_, a, b) => {
    const idx = mathBlocks.length;
    mathBlocks.push((a || b || '').trim());
    return `\n@@MATHBLOCK_${idx}@@\n`;
  });

  const lines = text.split(/\r?\n/);
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const codeMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (codeMatch) {
      const blk = codeBlocks[Number(codeMatch[1])];
      const codeLinesHtml = blk.code
        .split(/\r?\n/)
        .map((ln) => `<span class="md-code-line">${escapeHtml(ln) || ' '}</span>`)
        .join('');
      out.push(
        `<div class="md-code-wrap"><div class="md-code-header"><span>${escapeHtml(blk.lang)}</span><button class="md-copy-btn" data-code="${escapeHtml(blk.code)}">Copy</button></div><pre><code>${codeLinesHtml}</code></pre></div>`
      );
      i++;
      continue;
    }

    const mathMatch = trimmed.match(/^@@MATHBLOCK_(\d+)@@$/);
    if (mathMatch) {
      out.push(`<div class="md-math">${escapeHtml(mathBlocks[Number(mathMatch[1])])}</div>`);
      i++;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      out.push('<hr />');
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const lvl = headingMatch[1].length;
      out.push(`<h${lvl}>${formatInlineMd(escapeHtml(headingMatch[2]))}</h${lvl}>`);
      i++;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(formatInlineMd(escapeHtml(lines[i].trim().replace(/^>\s?/, ''))));
        i++;
      }
      out.push(`<blockquote>${quoteLines.join('<br />')}</blockquote>`);
      continue;
    }

    // Markdown table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:-]+\|/.test(lines[i + 1])) {
      const parseRow = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => formatInlineMd(escapeHtml(c.trim())));
      const headers = parseRow(trimmed);
      i += 2; // skip header + separator
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      const thHtml = headers.map((h) => `<th>${h}</th>`).join('');
      const trHtml = rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
      out.push(`<table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table>`);
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMd(escapeHtml(lines[i].trim().replace(/^[-*•]\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMd(escapeHtml(lines[i].trim().replace(/^\d+\.\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    out.push(`<p>${formatInlineMd(escapeHtml(trimmed))}</p>`);
    i++;
  }

  return out.join('');
}

function createKurtosisLoaderEl(label = 'SYNTAX is generating…') {
  const el = document.createElement('div');
  el.className = 'msg assistant';
  el.innerHTML = `
    <div class="kurtosis-loader">
      <svg class="kurtosis-svg" viewBox="0 0 96 36" aria-hidden="true">
        <defs>
          <linearGradient id="kurtGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#38bdf8" />
            <stop offset="50%" stop-color="#7c5cff" />
            <stop offset="100%" stop-color="#38bdf8" />
          </linearGradient>
        </defs>
        <line x1="4" y1="32" x2="92" y2="32" stroke="rgba(148,163,184,0.28)" stroke-width="1" />
        <path class="kurtosis-path" d="M 4 31 C 22 31, 32 30, 40 16 C 45 7, 47 4, 48 4 C 49 4, 51 7, 56 16 C 64 30, 74 31, 92 31" />
        <circle class="kurtosis-dot" cx="48" cy="31" r="2.6" />
      </svg>
      <span class="muted">${escapeHtml(label)}</span>
    </div>
  `;
  return el;
}

function formatGateDecision(decision) {
  switch (decision) {
    case 'skip': return 'SKIP';
    case 'memory_only': return 'MEMORY';
    case 'docs_only': return 'DOCS';
    case 'full_rag': return 'FULL RAG';
    default: return 'DIRECT';
  }
}

function createSessionMemoryBanner(chat) {
  const facts = Array.isArray(chat?.activeFacts) ? chat.activeFacts : [];
  const summary = String(chat?.rollingSummary || '').trim();
  const archivedCount = chat?.summarizedCount || 0;
  if (!summary && facts.length === 0 && archivedCount === 0) return null;

  const banner = document.createElement('div');
  banner.className = 'session-memory-banner';

  const header = document.createElement('div');
  header.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer;';
  const title = document.createElement('div');
  title.innerHTML = `<strong>🧠 Session Memory</strong> <span class="muted">• ${archivedCount} summarized turns • ${facts.length} active fact(s)</span>`;
  const toggle = document.createElement('span');
  toggle.className = 'muted';
  toggle.textContent = sessionMemoryExpanded ? 'Hide ▴' : 'Inspect ▾';
  header.appendChild(title);
  header.appendChild(toggle);

  const details = document.createElement('div');
  details.className = `session-memory-details${sessionMemoryExpanded ? ' open' : ''}`;
  if (summary) {
    const sumEl = document.createElement('div');
    sumEl.textContent = `Summary: ${summary}`;
    details.appendChild(sumEl);
  }
  if (facts.length > 0) {
    const factsEl = document.createElement('div');
    factsEl.style.marginTop = '4px';
    factsEl.textContent = `Active Decisions: ${facts.join(' | ')}`;
    details.appendChild(factsEl);
  }

  header.addEventListener('click', () => {
    sessionMemoryExpanded = !sessionMemoryExpanded;
    details.classList.toggle('open', sessionMemoryExpanded);
    toggle.textContent = sessionMemoryExpanded ? 'Hide ▴' : 'Inspect ▾';
  });

  banner.appendChild(header);
  banner.appendChild(details);
  return banner;
}

function createContextInspectorFooter(m) {
  const ctx = m.contextMeta;
  const hasMeta = !!m.keyLabel;
  if (!hasMeta && !ctx) return null;

  const wrap = document.createElement('div');
  const footer = document.createElement('div');
  footer.className = 'msg-footer';

  if (hasMeta) {
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.style.marginTop = '0';
    meta.textContent = `${m.provider?.toUpperCase() || 'AI'} • ${m.model || ''} • via ${m.keyLabel}`;
    footer.appendChild(meta);
  }

  if (!ctx) {
    wrap.appendChild(footer);
    return wrap;
  }

  const gateDecision = ctx.gate?.decision || 'direct';
  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'ctx-toggle-btn';
  const dot = document.createElement('span');
  dot.className = `ctx-gate-dot ${gateDecision}`;
  const label = document.createElement('span');
  const saveText = ctx.tokensSaved > 0 ? ` • -${ctx.savingsPct}%` : '';
  label.textContent = `Context: ${formatGateDecision(gateDecision)} • Cache ${ctx.cachedPrefixRatio ?? 100}% • ${ctx.totalTokens || 0} tok${saveText} ▾`;
  toggleBtn.appendChild(dot);
  toggleBtn.appendChild(label);
  footer.appendChild(toggleBtn);
  wrap.appendChild(footer);

  const panel = document.createElement('div');
  const isOpen = m.id && expandedInspectorIds.has(m.id);
  panel.className = `ctx-inspector${isOpen ? ' open' : ''}`;

  // Stacked proportional token bar
  const blocks = ctx.blocks || {};
  const total = Math.max(1, ctx.totalTokens || 1);
  const bar = document.createElement('div');
  bar.className = 'ctx-bar';
  const segments = [
    ['ctx-seg-static', blocks.staticSystemTokens || 0, 'Static Prefix (Cached)'],
    ['ctx-seg-summary', blocks.summaryTokens || 0, 'Session Summary/Facts (Semi-Static)'],
    ['ctx-seg-recent', blocks.recentHistoryTokens || 0, 'Recent Sliding Window'],
    ['ctx-seg-rag', blocks.ragTokens || 0, 'RAG Document Chunks'],
    ['ctx-seg-memory', blocks.memoryTokens || 0, 'Archived Chat Memory'],
    ['ctx-seg-query', blocks.userMessageTokens || 0, 'User Query']
  ];
  for (const [cls, val, title] of segments) {
    if (val <= 0) continue;
    const seg = document.createElement('div');
    seg.className = cls;
    seg.style.width = `${Math.max(2, (val / total) * 100)}%`;
    seg.title = `${title}: ${val} tokens`;
    bar.appendChild(seg);
  }
  panel.appendChild(bar);

  // Metrics grid
  const grid = document.createElement('div');
  grid.className = 'ctx-metrics-grid';
  const metricCards = [
    ['Prefix Cached', `${ctx.cachedPrefixTokens || 0} tok (${ctx.cachedPrefixRatio ?? 100}%)`],
    ['Tokens vs Naive', `${ctx.totalTokens || 0} / ${ctx.naiveTokens || ctx.totalTokens || 0} (${ctx.savingsPct || 0}% saved)`],
    ['Retrieval Gate', `${formatGateDecision(gateDecision)} (${ctx.gate?.reason || 'n/a'})`],
    ['Recent Window', `${ctx.includedRecentCount || 0} kept, ${ctx.droppedRecentCount || 0} dropped`],
    ['RAG / Memory', `${ctx.includedRagCount || 0} docs (${ctx.droppedRagCount || 0} dropped) • ${ctx.includedMemoryCount || 0} mem`],
    ['Summary / Facts', `${blocks.summaryTokens || 0} tok • ${ctx.factsCount || 0} facts`]
  ];
  for (const [k, v] of metricCards) {
    const card = document.createElement('div');
    card.className = 'ctx-metric';
    const kl = document.createElement('div');
    kl.className = 'ctx-metric-label';
    kl.textContent = k;
    const kv = document.createElement('div');
    kv.className = 'ctx-metric-val';
    kv.textContent = v;
    card.appendChild(kl);
    card.appendChild(kv);
    grid.appendChild(card);
  }
  panel.appendChild(grid);

  // Winning and dropped chunk/memory traces
  const traces = [
    ...(ctx.ragTraces || []).map((t) => ({
      name: `📄 ${t.docName} #${(t.chunkIndex ?? 0) + 1}`,
      detail: `${t.tokens} tok • ${t.score}%`,
      status: t.status
    })),
    ...(ctx.memoryTraces || []).map((t) => ({
      name: `💬 Turn ${(t.turnIndex ?? 0) + 1} (${t.role})`,
      detail: `${t.tokens} tok • ${t.score}%`,
      status: t.status
    }))
  ];
  if (traces.length > 0) {
    const traceList = document.createElement('div');
    traceList.className = 'ctx-traces';
    for (const tr of traces) {
      const row = document.createElement('div');
      row.className = 'ctx-trace-row';
      const left = document.createElement('span');
      left.textContent = tr.name;
      const right = document.createElement('span');
      right.style.cssText = 'display:inline-flex; align-items:center; gap:6px;';
      const det = document.createElement('span');
      det.className = 'muted';
      det.textContent = tr.detail;
      const st = document.createElement('span');
      st.className = `ctx-trace-status ${tr.status}`;
      st.textContent = tr.status === 'included' ? 'KEPT' : 'DROPPED';
      right.appendChild(det);
      right.appendChild(st);
      row.appendChild(left);
      row.appendChild(right);
      traceList.appendChild(row);
    }
    panel.appendChild(traceList);
  }

  toggleBtn.addEventListener('click', () => {
    const nowOpen = !panel.classList.contains('open');
    panel.classList.toggle('open', nowOpen);
    if (m.id) {
      if (nowOpen) expandedInspectorIds.add(m.id);
      else expandedInspectorIds.delete(m.id);
    }
  });

  wrap.appendChild(panel);
  return wrap;
}

function stopActiveLineReveal() {
  if (activeRevealTimer) {
    clearInterval(activeRevealTimer);
    activeRevealTimer = null;
  }
}

function startProgressiveLineReveal(msgEl, bodyEl) {
  stopActiveLineReveal();
  const bodyTargets = Array.from(
    bodyEl.querySelectorAll('h1, h2, h3, h4, p, li, tr, blockquote, .md-code-header, .md-code-line, .md-math, hr')
  );
  const tailTargets = Array.from(msgEl.querySelectorAll(':scope > .rag-sources, :scope > .msg-footer'));
  const targets = [...bodyTargets, ...tailTargets];
  if (targets.length <= 1) return;

  for (let i = 1; i < targets.length; i++) {
    targets[i].classList.add('md-line-pending');
  }
  targets[0].classList.add('md-anim-line');

  let cursor = 1;
  // Reveal line-by-line rapidly downwards without forcing chat scroll
  const perTick = Math.max(1, Math.ceil(targets.length / 48));
  activeRevealTimer = setInterval(() => {
    const end = Math.min(cursor + perTick, targets.length);
    for (; cursor < end; cursor++) {
      const node = targets[cursor];
      node.classList.remove('md-line-pending');
      node.classList.add('md-anim-line');
    }
    if (cursor >= targets.length) {
      stopActiveLineReveal();
    }
  }, 18);
}

function renderActiveChatMessages() {
  const box = $('chatMessages');
  const chat = appState.chats.find((c) => c.id === activeChatId);
  const prevScrollTop = box.scrollTop;

  const targetId = chat?.id || activeChatId;
  const pendingEntry = targetId ? pendingChats.get(targetId) : null;
  const msgs = Array.isArray(chat?.messages) ? chat.messages : [];
  const latestMsg = msgs[msgs.length - 1];
  if (
    pendingEntry &&
    pendingEntry.baselineMsgCount > 0 &&
    msgs.length > pendingEntry.baselineMsgCount &&
    latestMsg?.role === 'assistant'
  ) {
    pendingChats.delete(targetId);
    syncChatActionButton();
    if (!animatingMessageId && latestMsg.id) {
      animatingMessageId = latestMsg.id;
    }
  }

  const stillPending = Boolean(targetId && pendingChats.has(targetId));
  const renderSig = JSON.stringify({
    chatId: targetId || null,
    msgIds: msgs.map((m) => m.id || `${m.role}:${m.content?.length || 0}`),
    stillPending,
    sessionMemoryExpanded,
    summarizedCount: chat?.summarizedCount || 0
  });

  if (box.dataset.renderSig === renderSig && !animatingMessageId && !forceScrollToBottom) {
    return;
  }
  box.dataset.renderSig = renderSig;
  stopActiveLineReveal();
  box.innerHTML = '';

  if (!chat || msgs.length === 0) {
    if (!stillPending) {
      box.innerHTML = `
        <div class="muted" style="margin:auto; text-align:center;">
          Start a conversation with SYNTAX AI. Press <span class="kbd">Ctrl+Shift+Alt</span> anytime on your desktop for a fresh chat.
        </div>
      `;
      return;
    }
  }

  const memBanner = chat ? createSessionMemoryBanner(chat) : null;
  if (memBanner) {
    box.appendChild(memBanner);
  }

  let revealPair = null;
  for (const m of msgs) {
    const el = document.createElement('div');
    const shouldAnimate = Boolean(m.role === 'assistant' && m.id && m.id === animatingMessageId);
    el.className = `msg ${m.role === 'user' ? 'user' : 'assistant'}${shouldAnimate ? ' msg-no-pop' : ''}`;
    let bodyRef = null;
    if (m.role === 'user') {
      el.textContent = m.content;
    } else {
      const body = document.createElement('div');
      body.className = 'md-body';
      body.innerHTML = renderMarkdown(m.content);
      body.querySelectorAll('.md-copy-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          navigator.clipboard?.writeText(btn.dataset.code || '');
          btn.textContent = 'Copied ✓';
          setTimeout(() => (btn.textContent = 'Copy'), 1200);
        });
      });
      el.appendChild(body);
      bodyRef = body;
    }

    if (m.role === 'assistant' && Array.isArray(m.sources) && m.sources.length > 0) {
      const srcWrap = document.createElement('div');
      srcWrap.className = 'rag-sources';
      for (const s of m.sources) {
        const chip = document.createElement('span');
        chip.className = 'rag-chip';
        chip.title = s.preview || '';
        chip.textContent = `${s.kind === 'memory' ? '💬' : '📄'} ${s.docName} (${s.score}%)`;
        srcWrap.appendChild(chip);
      }
      el.appendChild(srcWrap);
    }

    if (m.role === 'assistant') {
      const footerEl = createContextInspectorFooter(m);
      if (footerEl) el.appendChild(footerEl);
    }

    if (shouldAnimate && bodyRef) {
      animatingMessageId = null;
      revealPair = { el, bodyRef };
    }
    box.appendChild(el);
  }

  if (stillPending) {
    box.appendChild(createKurtosisLoaderEl('SYNTAX is thinking…'));
  }

  const shouldScrollForUserSend = Boolean(stillPending && latestMsg?.role === 'user');
  if (forceScrollToBottom || shouldScrollForUserSend) {
    forceScrollToBottom = false;
    box.scrollTop = box.scrollHeight;
  } else {
    box.scrollTop = prevScrollTop;
  }

  if (revealPair) {
    startProgressiveLineReveal(revealPair.el, revealPair.bodyRef);
  }
}

async function handleStopChat(targetChatId = activeChatId) {
  if (!targetChatId || !pendingChats.has(targetChatId)) return false;
  pendingChats.delete(targetChatId);
  renderChats();
  $('chatInput')?.focus();
  try {
    await window.syntaxAPI.stopChatMessage(targetChatId);
  } catch {
    // Ignore stop errors if the request already completed
  }
  return true;
}

async function handleSendChat() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;

  if (!appState.hasKeys) {
    updateGateVisibility();
    return;
  }

  // If this chat currently has a stalled request, stop it cleanly before sending the new prompt
  if (activeChatId && pendingChats.has(activeChatId)) {
    await handleStopChat(activeChatId);
  }

  input.value = '';
  input.style.height = 'auto';

  let targetChatId = activeChatId;
  const requestToken = Symbol('chatRequest');

  try {
    if (!targetChatId) {
      const created = await window.syntaxAPI.createChat();
      targetChatId = created.id;
      activeChatId = targetChatId;
    }
    const existingChat = appState.chats.find((c) => c.id === targetChatId);
    pendingChats.set(targetChatId, {
      baselineMsgCount: (existingChat?.messages?.length || 0) + 1,
      requestToken
    });
    forceScrollToBottom = true;
    renderChats();

    const res = await window.syntaxAPI.sendChatMessage({
      chatId: targetChatId,
      message: text,
      useRag: appState.settings?.ragEnabled !== false
    });

    if (res?.cancelled) {
      return;
    }

    if (res?.chat) {
      const idx = appState.chats.findIndex((c) => c.id === res.chat.id);
      if (idx >= 0) appState.chats[idx] = res.chat;
      else appState.chats.unshift(res.chat);

      const entry = pendingChats.get(targetChatId);
      const lastMsg = res.chat.messages[res.chat.messages.length - 1];
      if (entry && entry.requestToken === requestToken && lastMsg && lastMsg.role === 'assistant') {
        animatingMessageId = lastMsg.id;
      }
    }
  } catch (err) {
    const entry = targetChatId ? pendingChats.get(targetChatId) : null;
    if (entry && entry.requestToken === requestToken) {
      showToast(err.message || 'Failed to get AI response.', 'error');
    }
  } finally {
    const entry = targetChatId ? pendingChats.get(targetChatId) : null;
    if (entry && entry.requestToken === requestToken) {
      pendingChats.delete(targetChatId);
      renderChats();
    } else {
      syncChatActionButton();
    }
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
            <option value="groq">Groq (Free Tier)</option>
            <option value="gemini">Google Gemini</option>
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

function applyTheme(theme) {
  const mode = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', mode);
  const btn = $('themeToggleBtn');
  if (btn) {
    btn.textContent = mode === 'dark' ? '☀️' : '🌙';
    btn.title = mode === 'dark' ? 'Switch to White Theme' : 'Switch to Black Programmer Theme';
  }
}

function renderRag() {
  const stats = appState.ragStats || { docCount: 0, chunkCount: 0, docs: [] };
  if ($('ragDocCount')) $('ragDocCount').textContent = stats.docCount || 0;
  if ($('ragChunkCount')) $('ragChunkCount').textContent = stats.chunkCount || 0;

  const toggleBtn = $('ragToggleBtn');
  if (toggleBtn) {
    const ragOn = appState.settings?.ragEnabled !== false;
    toggleBtn.classList.toggle('on', ragOn);
    toggleBtn.textContent = stats.chunkCount > 0 ? `RAG: ${ragOn ? 'ON' : 'OFF'} (${stats.docCount})` : `RAG: ${ragOn ? 'ON' : 'OFF'}`;
  }

  const list = $('ragDocsList');
  if (!list) return;
  list.innerHTML = '';

  if (!stats.docs || stats.docs.length === 0) {
    list.innerHTML = '<div class="muted">No files indexed yet. Click <strong>+ Index Files</strong> or <strong>+ Index Folder</strong> above.</div>';
    return;
  }

  for (const d of stats.docs) {
    const row = document.createElement('div');
    row.className = 'key-row';
    row.innerHTML = `
      <div style="min-width:0; flex:1;">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <strong class="rag-doc-name"></strong>
          <span class="badge">${d.mode || 'local-tfidf'}</span>
          <span class="muted">${d.chunkCount} chunks</span>
        </div>
        <div class="muted" style="font-size:12px; margin-top:3px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"></div>
      </div>
      <button class="btn btn-sm del-rag-btn" style="color:var(--danger);">Remove</button>
    `;
    row.querySelector('.rag-doc-name').textContent = d.name;
    row.querySelectorAll('.muted')[1].textContent = d.sourcePath || `${d.charCount} chars`;
    row.querySelector('.del-rag-btn').addEventListener('click', () => {
      window.syntaxAPI.ragDeleteDoc(d.id);
    });
    list.appendChild(row);
  }
}

function renderAll() {
  applyTheme(appState.settings?.theme || 'light');
  renderStatusPill();
  updateGateVisibility();
  renderChats();
  renderDocs();
  renderRag();
  renderKeys();
  renderSettings();
}

// Wire UI events
$('chatPlusBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  $('chatAttachMenu')?.classList.toggle('open');
});

document.addEventListener('click', (e) => {
  const menu = $('chatAttachMenu');
  if (menu && menu.classList.contains('open') && !e.target.closest('.composer-plus-wrap')) {
    menu.classList.remove('open');
  }
});

$('chatAttachFilesBtn')?.addEventListener('click', async () => {
  $('chatAttachMenu')?.classList.remove('open');
  const added = await window.syntaxAPI.ragPickFiles();
  if (added?.length) showToast(`Indexed ${added.length} file(s) for RAG Chat.`, 'success');
});

$('chatAttachFolderBtn')?.addEventListener('click', async () => {
  $('chatAttachMenu')?.classList.remove('open');
  const added = await window.syntaxAPI.ragPickFolder();
  if (added?.length) showToast(`Indexed ${added.length} file(s) from folder.`, 'success');
});

$('chatManageRagBtn')?.addEventListener('click', () => {
  $('chatAttachMenu')?.classList.remove('open');
  setView('rag');
});

$('ragToggleBtn')?.addEventListener('click', () => {
  const cur = appState.settings?.ragEnabled !== false;
  window.syntaxAPI.updateSettings({ ragEnabled: !cur });
});

$('ragPickFilesBtn')?.addEventListener('click', async () => {
  const added = await window.syntaxAPI.ragPickFiles();
  if (added?.length) showToast(`Indexed ${added.length} file(s) into Knowledge Base.`, 'success');
});

$('ragPickFolderBtn')?.addEventListener('click', async () => {
  const added = await window.syntaxAPI.ragPickFolder();
  if (added?.length) showToast(`Indexed ${added.length} file(s) from folder.`, 'success');
});

$('ragAddNoteBtn')?.addEventListener('click', async () => {
  const name = $('ragNoteTitle').value.trim() || 'Quick Note';
  const content = $('ragNoteContent').value.trim();
  if (!content) return showToast('Enter some note text to index.', 'error');
  await window.syntaxAPI.ragAddText({ name, content });
  $('ragNoteTitle').value = '';
  $('ragNoteContent').value = '';
  showToast(`Indexed "${name}" into Knowledge Base.`, 'success');
});

$('ragClearBtn')?.addEventListener('click', async () => {
  await window.syntaxAPI.ragClearAll();
  showToast('Knowledge Base cleared.', 'info');
});

$('themeToggleBtn')?.addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  window.syntaxAPI.updateSettings({ theme: next });
});

document.querySelectorAll('.nav-tab').forEach((tab) => {
  tab.addEventListener('click', () => setView(tab.dataset.view));
});

document.querySelectorAll('.external-link').forEach((btn) => {
  btn.addEventListener('click', () => {
    const url = btn.dataset.url;
    if (url) window.syntaxAPI.openExternal(url);
  });
});

const syncGateModelOptions = wireModelPicker({
  providerEl: $('gateProviderSelect'),
  keyEl: $('gateKeyInput'),
  modelEl: $('gateModelSelect'),
  customEl: $('gateModelCustom'),
  hintEl: $('gateModelHint')
});

$('gateAddBtn').addEventListener('click', async () => {
  const key = $('gateKeyInput').value.trim();
  const provider = $('gateProviderSelect').value;
  const label = $('gateLabelInput').value.trim();
  const selModel = $('gateModelSelect')?.value || '';
  const model = selModel === '__custom__' ? ($('gateModelCustom')?.value.trim() || '') : selModel;
  const errEl = $('gateError');
  errEl.style.display = 'none';

  try {
    await window.syntaxAPI.addApiKey({ key, provider, label, model });
    $('gateKeyInput').value = '';
    $('gateLabelInput').value = '';
    if ($('gateModelCustom')) $('gateModelCustom').value = '';
    syncGateModelOptions();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  }
});

$('newChatBtn').addEventListener('click', async () => {
  const chat = await window.syntaxAPI.createChat();
  activeChatId = chat.id;
  forceScrollToBottom = true;
  renderChats();
  $('chatInput').focus();
});

$('sendChatBtn').addEventListener('click', () => {
  if (activeChatId && pendingChats.has(activeChatId)) {
    handleStopChat(activeChatId);
  } else {
    handleSendChat();
  }
});
$('chatInput').addEventListener('input', () => {
  const el = $('chatInput');
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
});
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

const syncAddKeyModelOptions = wireModelPicker({
  providerEl: $('newKeyProvider'),
  keyEl: $('newKeyValue'),
  modelEl: $('newKeyModelSelect'),
  customEl: $('newKeyModelCustom'),
  hintEl: $('newKeyModelHint')
});

$('toggleKeysGuideBtn')?.addEventListener('click', () => {
  const host = $('keysGuideHost');
  if (!host) return;
  const opening = host.style.display === 'none';
  host.style.display = opening ? 'block' : 'none';
  $('toggleKeysGuideBtn').textContent = opening
    ? 'Hide Key & Model Guide ▴'
    : 'How to Get Keys & Choose Models ▾';
});

renderKeyGuideSection($('gateGuideHost'), { title: 'How to Create Your First Key & Pick a Model' });
renderKeyGuideSection($('keysGuideHost'), { title: 'Key Collection Procedure, Model Guide & Flow Map' });
renderKeyGuideSection($('manualGuideHost'), { title: 'Visual Step-by-Step Key & Model Guide' });

$('addKeyBtn').addEventListener('click', async () => {
  const key = $('newKeyValue').value.trim();
  const label = $('newKeyLabel').value.trim();
  const provider = $('newKeyProvider').value;
  const selModel = $('newKeyModelSelect').value;
  const model = selModel === '__custom__' ? $('newKeyModelCustom').value.trim() : selModel;

  try {
    await window.syntaxAPI.addApiKey({ key, label, provider, model });
    $('newKeyValue').value = '';
    $('newKeyLabel').value = '';
    $('newKeyModelCustom').value = '';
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
  forceScrollToBottom = true;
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
