let payload = { text: '', hwnd: 0, isCode: false, codingLanguages: [], floatingTabs: [] };
let latestResult = '';
let lastView = 'options';

const DEFAULT_TABS = [
  { id: 'syntax_fix', label: 'Syntax Correcting', subtitle: 'Grammar & clean syntax', prompt: '' },
  { id: 'low_token_prompt', label: 'Prompt Correcting', subtitle: 'Low-token AI prompt', prompt: '' },
  { id: 'coding', label: 'Coding Expert', subtitle: 'Fix bugs & optimize code', prompt: '' }
];

const DEFAULT_CODING_LANGUAGES = [
  'Python', 'JavaScript', 'TypeScript', 'Java', 'C++', 'C#', 'C', 'Go',
  'Rust', 'PHP', 'Ruby', 'Swift', 'Kotlin', 'Dart', 'SQL', 'Bash',
  'PowerShell', 'R', 'Scala', 'Lua'
];

const LANG_SWITCH_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<polyline points="16 3 21 8 16 13"></polyline>' +
  '<line x1="21" y1="8" x2="9" y2="8"></line>' +
  '<polyline points="8 21 3 16 8 11"></polyline>' +
  '<line x1="3" y1="16" x2="15" y2="16"></line>' +
  '</svg>';

const $ = (id) => document.getElementById(id);

if ($('replaceKeyHint') && navigator.platform.toUpperCase().includes('MAC')) {
  $('replaceKeyHint').textContent = '(Shift + ⌥)';
}

function getLanguagesList() {
  return Array.isArray(payload.codingLanguages) && payload.codingLanguages.length > 0
    ? payload.codingLanguages
    : DEFAULT_CODING_LANGUAGES;
}

function createLanguageSwitchButton(isCode) {
  const btn = document.createElement('button');
  btn.className = 'opt-btn';
  btn.id = 'changeLangBtn';
  btn.disabled = !isCode;
  btn.title = isCode
    ? 'Convert this code into another programming language'
    : 'Enabled only when the selected text is code';

  const left = document.createElement('span');
  left.className = 'opt-title-wrap';
  const icon = document.createElement('span');
  icon.className = 'opt-icon';
  icon.innerHTML = LANG_SWITCH_ICON_SVG;
  const label = document.createElement('span');
  label.textContent = 'Change Language';
  left.appendChild(icon);
  left.appendChild(label);

  const sub = document.createElement('span');
  sub.className = 'opt-sub';
  sub.textContent = isCode ? 'Convert to another language' : 'Select code to enable';

  btn.appendChild(left);
  btn.appendChild(sub);

  if (isCode) {
    btn.addEventListener('click', showLanguagePicker);
  }
  return btn;
}

function renderOptions(tabs, isCode = !!payload.isCode) {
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

  // Code-only language conversion icon tab
  list.appendChild(createLanguageSwitchButton(isCode));

  // Always include the "Other" custom input option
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

function renderLanguageGrid(filterText = '') {
  const grid = $('langGrid');
  grid.innerHTML = '';

  const query = filterText.trim().toLowerCase();
  const languages = getLanguagesList();
  const matches = query
    ? languages.filter((lang) => lang.toLowerCase().includes(query))
    : languages;

  for (const lang of matches) {
    const btn = document.createElement('button');
    btn.className = 'lang-btn';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = lang;
    const arrowSpan = document.createElement('span');
    arrowSpan.className = 'lang-arrow';
    arrowSpan.textContent = '→';
    btn.appendChild(nameSpan);
    btn.appendChild(arrowSpan);
    btn.addEventListener('click', () => runLanguageConvert(lang));
    grid.appendChild(btn);
  }

  const exactMatch = languages.some((lang) => lang.toLowerCase() === query);
  if (query && !exactMatch) {
    const customLang = filterText.trim();
    const customBtn = document.createElement('button');
    customBtn.className = 'lang-btn';
    customBtn.style.gridColumn = '1 / -1';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = `Convert to "${customLang}"`;
    const arrowSpan = document.createElement('span');
    arrowSpan.className = 'lang-arrow';
    arrowSpan.textContent = '→';
    customBtn.appendChild(nameSpan);
    customBtn.appendChild(arrowSpan);
    customBtn.addEventListener('click', () => runLanguageConvert(customLang));
    grid.appendChild(customBtn);
  }
}

function showOptionsView() {
  lastView = 'options';
  $('optionsList').style.display = 'flex';
  $('langBox').classList.remove('open');
  $('loadingBox').style.display = 'none';
  $('resultBox').classList.remove('open');
}

function showLanguagePicker() {
  lastView = 'languages';
  $('optionsList').style.display = 'none';
  $('otherBox').classList.remove('open');
  $('loadingBox').style.display = 'none';
  $('resultBox').classList.remove('open');
  $('langBox').classList.add('open');
  $('langSearchInput').value = '';
  renderLanguageGrid('');
  $('langSearchInput').focus();
}

function resetToPill(data) {
  payload = data || { text: '', hwnd: 0, isCode: false, codingLanguages: [], floatingTabs: [] };
  latestResult = '';
  lastView = 'options';
  renderOptions(payload.floatingTabs, !!payload.isCode);
  $('pill').style.display = 'inline-flex';
  $('panel').classList.remove('open');
  $('optionsList').style.display = 'flex';
  $('langBox').classList.remove('open');
  $('otherBox').classList.remove('open');
  $('loadingBox').style.display = 'none';
  $('resultBox').classList.remove('open');
  $('otherInput').value = '';
  $('langSearchInput').value = '';
  $('preview').textContent = `"${(payload.text || '').replace(/\s+/g, ' ').slice(0, 80)}"`;
}

async function runTransform(mode, customInstruction = '', customPrompt = '', targetLanguage = '') {
  lastView = mode === 'convert_language' ? 'languages' : 'options';
  $('optionsList').style.display = 'none';
  $('langBox').classList.remove('open');
  $('otherBox').classList.remove('open');
  $('loadingLabel').textContent = targetLanguage
    ? `Converting code to ${targetLanguage}…`
    : 'Generating response…';
  $('loadingBox').style.display = 'block';
  $('resultBox').classList.remove('open');

  try {
    const res = await window.syntaxAPI.transformText({
      text: payload.text,
      mode,
      customInstruction,
      customPrompt,
      targetLanguage
    });
    latestResult = res.text;
    $('resultText').textContent = res.text;
    $('resultMeta').textContent = targetLanguage
      ? `Converted to ${targetLanguage} via ${res.usedKey.label} (${res.usedKey.provider})`
      : `Completed via ${res.usedKey.label} (${res.usedKey.provider})`;
    $('loadingBox').style.display = 'none';
    $('resultBox').classList.add('open');
  } catch (err) {
    $('resultText').textContent = err.message || 'Failed to process text.';
    $('resultMeta').textContent = 'Error';
    $('loadingBox').style.display = 'none';
    $('resultBox').classList.add('open');
  }
}

function runLanguageConvert(targetLanguage) {
  runTransform('convert_language', '', '', targetLanguage);
}

$('pill').addEventListener('click', () => {
  $('pill').style.display = 'none';
  $('panel').classList.add('open');
  window.syntaxAPI.popupExpand();
});

$('closeBtn').addEventListener('click', () => {
  window.syntaxAPI.popupDismiss();
});

$('langBackBtn').addEventListener('click', showOptionsView);

$('langSearchInput').addEventListener('input', (e) => {
  renderLanguageGrid(e.target.value);
});

$('langSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const firstBtn = $('langGrid').querySelector('.lang-btn');
    if (firstBtn) {
      firstBtn.click();
    } else {
      const typed = $('langSearchInput').value.trim();
      if (typed) runLanguageConvert(typed);
    }
  }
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

$('backBtn').addEventListener('click', () => {
  if (lastView === 'languages') {
    showLanguagePicker();
  } else {
    showOptionsView();
  }
});

window.syntaxAPI.onSelectionPayload((data) => {
  resetToPill(data);
});

window.syntaxAPI.onStateChanged((state) => {
  if (state?.settings?.floatingTabs) {
    payload.floatingTabs = state.settings.floatingTabs;
    renderOptions(payload.floatingTabs, !!payload.isCode);
  }
});

renderOptions(DEFAULT_TABS, false);
