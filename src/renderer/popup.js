let payload = { text: '', hwnd: 0 };
let latestResult = '';

const $ = (id) => document.getElementById(id);

function resetToPill(data) {
  payload = data || { text: '', hwnd: 0 };
  latestResult = '';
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

async function runTransform(mode, customInstruction = '') {
  $('optionsList').style.display = 'none';
  $('otherBox').classList.remove('open');
  $('loadingBox').style.display = 'block';
  $('resultBox').classList.remove('open');

  try {
    const res = await window.syntaxAPI.transformText({
      text: payload.text,
      mode,
      customInstruction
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

document.querySelectorAll('.opt-btn[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => runTransform(btn.dataset.mode));
});

$('otherBtn').addEventListener('click', () => {
  $('otherBox').classList.toggle('open');
  if ($('otherBox').classList.contains('open')) {
    $('otherInput').focus();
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
  await window.syntaxAPI.popupReplace(latestResult, payload.hwnd);
});

$('chatBtn').addEventListener('click', () => {
  window.syntaxAPI.popupOpenInChat(latestResult || payload.text);
});

$('backBtn').addEventListener('click', showOptionsView);

window.syntaxAPI.onSelectionPayload((data) => {
  resetToPill(data);
});
