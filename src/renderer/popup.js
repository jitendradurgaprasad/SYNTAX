let payload = { text: '', hwnd: 0, floatingTabs: [] };
let latestResult = '';

const DEFAULT_TABS = [
  { id: 'syntax_fix', label: 'Syntax Correcting', subtitle: 'Grammar & clean syntax', prompt: '' },
  { id: 'low_token_prompt', label: 'Prompt Correcting', subtitle: 'Low-token AI prompt', prompt: '' },
  { id: 'coding', label: 'Coding Expert', subtitle: 'Fix bugs & optimize code', prompt: '' }
];

const $ = (id) => document.getElementById(id);

function renderOptions(tabs) {
  const list = $('optionsList');
  list.innerHTML = '';

  const activeTabs = Array.isArray(tabs) && tabs.length > 0 ? tabs : DEFAULT_TABS;
  for (const tab of activeTabs) {
    const btn = document.createElement('button');
    btn.className = 'opt-btn';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = tab.label || 'Action';
    const subSpan = document.createElement('span');
    subSpan.className = 'opt-sub';
    subSpan.textContent = tab.subtitle || '';
    btn.appendChild(titleSpan);
    btn.appendChild(subSpan);
    btn.addEventListener('click', () => runTransform(tab.id || 'custom', '', tab.prompt || ''));
    list.appendChild(btn);
  }

  // Always include the 4th "Other" custom input option
  const otherBtn = document.createElement('button');
  otherBtn.className = 'opt-btn';
  otherBtn.innerHTML = '<span>Other</span><span class="opt-sub">Type your own purpose</span>';
  otherBtn.addEventListener('click', () => {
    $('otherBox').classList.toggle('open');
    if ($('otherBox').classList.contains('open')) {
      $('otherInput').focus();
    }
  });
  list.appendChild(otherBtn);
}

function resetToPill(data) {
  payload = data || { text: '', hwnd: 0, floatingTabs: [] };
  latestResult = '';
  renderOptions(payload.floatingTabs);
  $('pill').style.display = 'inline-flex';
  $('panel').classList.remove('open');
  $('optionsList').style.display = 'flex';
  $('otherBox').classList.remove('open');
  $('loadingBox').style.display = 'none';
  $('resultBox').classList.remove('open');
  $('otherInput').value = '';
  $('preview').textContent = `"${(payload.text || '').replace(/\s+/g, ' ').slice(0, 80)}"`;
}

function showOptionsView() {
  $('optionsList').style.display = 'flex';
  $('loadingBox').style.display = 'none';
  $('resultBox').classList.remove('open');
}

async function runTransform(mode, customInstruction = '', customPrompt = '') {
  $('optionsList').style.display = 'none';
  $('otherBox').classList.remove('open');
  $('loadingBox').style.display = 'block';
  $('resultBox').classList.remove('open');

  try {
    const res = await window.syntaxAPI.transformText({
      text: payload.text,
      mode,
      customInstruction,
      customPrompt
    });
    latestResult = res.text;
    $('resultText').textContent = res.text;
    $('resultMeta').textContent = `Completed via ${res.usedKey.label} (${res.usedKey.provider})`;
    $('loadingBox').style.display = 'none';
    $('resultBox').classList.add('open');
  } catch (err) {
    $('resultText').textContent = err.message || 'Failed to process text.';
    $('resultMeta').textContent = 'Error';
    $('loadingBox').style.display = 'none';
    $('resultBox').classList.add('open');
  }
}

$('pill').addEventListener('click', () => {
  $('pill').style.display = 'none';
  $('panel').classList.add('open');
  window.syntaxAPI.popupExpand();
});

$('closeBtn').addEventListener('click', () => {
  window.syntaxAPI.popupDismiss();
});

$('otherRunBtn').addEventListener('click', () => {
  const inst = $('otherInput').value.trim();
  if (!inst) return;
  runTransform('custom', inst);
});

$('otherInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const inst = $('otherInput').value.trim();
    if (inst) runTransform('custom', inst);
  }
});

$('copyBtn').addEventListener('click', async () => {
  await window.syntaxAPI.popupCopy(latestResult);
  $('copyBtn').textContent = 'Copied ✓';
  setTimeout(() => ($('copyBtn').textContent = 'Copy'), 1200);
});

$('replaceBtn').addEventListener('click', async () => {
  if (!latestResult || !$('resultBox').classList.contains('open')) return;
  await window.syntaxAPI.popupReplace(latestResult, payload.hwnd);
});

window.syntaxAPI.onTriggerReplace(() => {
  if (latestResult && $('resultBox').classList.contains('open')) {
    window.syntaxAPI.popupReplace(latestResult, payload.hwnd);
  }
});

// Also handle Shift+Alt directly when popup is focused
window.addEventListener('keydown', (e) => {
  if (e.shiftKey && e.altKey && !e.ctrlKey && latestResult && $('resultBox').classList.contains('open')) {
    e.preventDefault();
    window.syntaxAPI.popupReplace(latestResult, payload.hwnd);
  }
});

$('chatBtn').addEventListener('click', () => {
  window.syntaxAPI.popupOpenInChat(latestResult || payload.text);
});

$('backBtn').addEventListener('click', showOptionsView);

window.syntaxAPI.onSelectionPayload((data) => {
  resetToPill(data);
});

window.syntaxAPI.onStateChanged((state) => {
  if (state?.settings?.floatingTabs) {
    payload.floatingTabs = state.settings.floatingTabs;
    renderOptions(payload.floatingTabs);
  }
});

renderOptions(DEFAULT_TABS);
