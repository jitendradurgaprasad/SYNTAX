const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  globalShortcut,
  screen,
  clipboard,
  nativeImage,
  shell,
  dialog
} = require('electron');
const path = require('path');
const crypto = require('crypto');
const { createHookController, getHookPaths } = require('./hookRunner');
const { isLikelyCode, CODING_LANGUAGES } = require('./codeUtils');
const { SyntaxStore } = require('./store');
const { AiRouter } = require('./aiRouter');
const { RagEngine } = require('./ragEngine');
const { ChatMemoryEngine, partitionChatHistory } = require('./chatMemory');
const { shouldRunSummaryBatch, summarizeArchivedBatch } = require('./summarizer');

const isHiddenStart = process.argv.includes('--hidden');
const isMac = process.platform === 'darwin';

let mainWindow = null;
let popupWindow = null;
let tray = null;
let hookController = null;
let isQuitting = false;
let currentSelectionHwnd = 0;
let lastSelectionAnchor = { x: 0, y: 0 };

let store;
let router;
let ragEngine;
let chatMemory;
const summarizingChats = new Set();
const activeChatRequests = new Map();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady()) {
      openMainWindow('chat');
    }
  });
}

function getIconPath() {
  return path.join(__dirname, '..', 'assets', 'icon.png');
}

function getPublicState() {
  return {
    hasKeys: store.hasActiveKeys(),
    keys: store.getApiKeys(),
    chats: store.getChats(),
    documents: store.getDocuments(),
    settings: store.getSettings(),
    ragStats: ragEngine ? ragEngine.getStats() : { docCount: 0, chunkCount: 0, docs: [] },
    memoryStats: chatMemory ? chatMemory.getStats() : { chatCount: 0, turnCount: 0 }
  };
}

function broadcastState() {
  const state = getPublicState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('syntax:stateChanged', state);
  }
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.webContents.send('syntax:stateChanged', state);
  }
  syncHookSelectionState();
  updateTrayMenu();
}

function applyStartupSetting(enabled) {
  try {
    if (isMac) {
      app.setLoginItemSettings({
        openAtLogin: !!enabled,
        openAsHidden: true
      });
      return;
    }
    const args = app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'];
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      path: process.execPath,
      args
    });
  } catch (err) {
    console.error('Failed to update login item settings:', err);
  }
}

function createMacAppMenu() {
  if (!isMac) return;
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Quit SYNTAX',
          accelerator: 'Command+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 860,
    minHeight: 600,
    title: 'SYNTAX',
    icon: getIconPath(),
    backgroundColor: '#0b0e17',
    show: !isHiddenStart,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (!isHiddenStart) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

function openMainWindow(view = 'chat') {
  const win = createMainWindow();
  if (isMac && app.dock) {
    app.dock.show();
  }
  if (!win.isVisible()) {
    win.show();
  }
  if (win.isMinimized()) {
    win.restore();
  }
  if (isMac) {
    app.focus({ steal: true });
    win.focus();
  } else {
    // Ensure Windows brings SYNTAX to the front even when triggered from another app
    win.setAlwaysOnTop(true);
    win.focus();
    win.setAlwaysOnTop(false);
  }
  win.webContents.send('syntax:navigate', view);
}

function createPopupWindow() {
  if (popupWindow && !popupWindow.isDestroyed()) {
    return popupWindow;
  }

  popupWindow = new BrowserWindow({
    width: 128,
    height: 44,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    focusable: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  popupWindow.setAlwaysOnTop(true, isMac ? 'pop-up-menu' : 'screen-saver');
  if (isMac && typeof popupWindow.setVisibleOnAllWorkspaces === 'function') {
    popupWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  popupWindow.loadFile(path.join(__dirname, '..', 'renderer', 'popup.html'));

  popupWindow.on('closed', () => {
    popupWindow = null;
  });

  return popupWindow;
}

function positionPopupNearCursor(x, y, width, height) {
  const display = screen.getDisplayNearestPoint({ x, y });
  const area = display.workArea;

  let px = x;
  if (px < area.x + 8) {
    px = area.x + 8;
  }
  if (px + width > area.x + area.width) {
    px = Math.max(area.x + 8, area.x + area.width - width - 12);
  }

  // Always appear above the first letter / top of the textbox unless
  // there is not enough space at the very top of the screen.
  let py = y - height - 8;
  if (py < area.y + 8) {
    py = Math.min(y + 24, area.y + area.height - height - 8);
  }
  if (py + height > area.y + area.height - 8) {
    py = Math.max(area.y + 8, area.y + area.height - height - 8);
  }

  return { x: Math.round(px), y: Math.round(py) };
}

function showSelectionPill(payload) {
  if (!store.hasActiveKeys()) return;
  if (!store.getSettings().selectionAssistantEnabled) return;

  currentSelectionHwnd = payload.hwnd || 0;
  lastSelectionAnchor = { x: payload.x, y: payload.y };
  const win = createPopupWindow();
  const pillW = 132;
  const pillH = 44;
  const pos = positionPopupNearCursor(payload.x, payload.y, pillW, pillH);

  win.setBounds({ x: pos.x, y: pos.y, width: pillW, height: pillH });
  win.webContents.send('syntax:selectionPayload', {
    text: payload.text,
    hwnd: currentSelectionHwnd,
    x: pos.x,
    y: pos.y,
    isCode: isLikelyCode(payload.text),
    codingLanguages: CODING_LANGUAGES,
    floatingTabs: store.getSettings().floatingTabs || []
  });

  win.setAlwaysOnTop(true, isMac ? 'pop-up-menu' : 'screen-saver');
  if (typeof win.moveTop === 'function') {
    win.moveTop();
  }
  if (typeof win.showInactive === 'function') {
    win.showInactive();
  } else {
    win.show();
  }
}

function hideSelectionPopup() {
  if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) {
    popupWindow.hide();
  }
}

function triggerNewChatShortcut() {
  if (!store.hasActiveKeys()) {
    openMainWindow('keys');
    return;
  }
  const chat = store.createChat('New Chat');
  openMainWindow('chat');
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('syntax:openNewChat', chat);
      broadcastState();
    }
  }, 80);
}

function sendHookCmd(obj) {
  if (hookController) {
    hookController.send(obj);
  }
}

function syncHookSelectionState() {
  const enabled = store.hasActiveKeys() && store.getSettings().selectionAssistantEnabled;
  sendHookCmd({ cmd: 'enable_selection', value: !!enabled });
}

function handleHookMessage(msg) {
  if (msg.type === 'ready') {
    syncHookSelectionState();
  } else if (msg.type === 'permission_needed') {
    console.warn('SYNTAX hook requires Accessibility permission to monitor system-wide selections.');
  } else if (msg.type === 'hotkey') {
    triggerNewChatShortcut();
  } else if (msg.type === 'replace_hotkey') {
    if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) {
      popupWindow.webContents.send('syntax:triggerReplace');
    }
  } else if (msg.type === 'selection') {
    showSelectionPill(msg);
  } else if (msg.type === 'outside_click') {
    hideSelectionPopup();
  }
}

function startNativeHook() {
  const paths = getHookPaths({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appMainDir: __dirname
  });
  hookController = createHookController({
    paths,
    pid: process.pid,
    onMessage: handleHookMessage
  });
  hookController.start();
}

function updateTrayMenu() {
  if (!tray) return;
  const settings = store.getSettings();
  const hasKeys = store.hasActiveKeys();

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open SYNTAX',
      click: () => openMainWindow('chat')
    },
    {
      label: isMac ? 'New AI Chat (⌃/⌘+⇧+⌥)' : 'New AI Chat (Ctrl+Shift+Alt)',
      enabled: hasKeys,
      click: () => triggerNewChatShortcut()
    },
    {
      label: 'Document Studio',
      click: () => openMainWindow('docs')
    },
    {
      label: 'API Keys & Rotation',
      click: () => openMainWindow('keys')
    },
    { type: 'separator' },
    {
      label: `Selection Assistant: ${settings.selectionAssistantEnabled ? 'ON' : 'OFF'}`,
      type: 'checkbox',
      checked: !!settings.selectionAssistantEnabled,
      click: (item) => {
        store.updateSettings({ selectionAssistantEnabled: item.checked });
        broadcastState();
      }
    },
    {
      label: isMac ? 'Launch on Mac Login' : 'Launch on Windows Startup',
      type: 'checkbox',
      checked: !!settings.launchOnStartup,
      click: (item) => {
        store.updateSettings({ launchOnStartup: item.checked });
        applyStartupSetting(item.checked);
        broadcastState();
      }
    },
    { type: 'separator' },
    {
      label: 'Quit SYNTAX',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray() {
  try {
    const icon = nativeImage.createFromPath(getIconPath());
    const traySize = isMac ? 18 : 16;
    tray = new Tray(icon.resize({ width: traySize, height: traySize }));
    tray.setToolTip('SYNTAX — AI Writing & Multi-Key Assistant');
    if (!isMac) {
      tray.on('click', () => openMainWindow('chat'));
    }
    updateTrayMenu();
  } catch (err) {
    console.error('Tray creation failed:', err);
  }
}

async function runBackgroundSummaryIfNeeded(chatId) {
  if (!chatId || summarizingChats.has(chatId) || !store || !router || !store.hasActiveKeys()) {
    return;
  }
  const chat = store.getChat(chatId);
  if (!chat) return;

  const { archived } = partitionChatHistory(chat.messages || []);
  const summarizedCount = chat.summarizedCount || 0;
  if (!shouldRunSummaryBatch({ archivedCount: archived.length, summarizedCount })) {
    return;
  }

  const batchMessages = archived.slice(summarizedCount);
  summarizingChats.add(chatId);
  try {
    const nextState = await summarizeArchivedBatch({
      router,
      previousSummary: chat.rollingSummary || '',
      previousFacts: Array.isArray(chat.activeFacts) ? chat.activeFacts : [],
      batchMessages,
      startIndex: summarizedCount
    });
    store.updateChatMemoryState(chatId, {
      rollingSummary: nextState.rollingSummary,
      activeFacts: nextState.activeFacts,
      summarizedCount: archived.length
    });
    broadcastState();
  } catch (err) {
    console.error('Background summary update failed:', err.message);
  } finally {
    summarizingChats.delete(chatId);
  }
}

function registerIpc() {
  ipcMain.handle('syntax:getState', () => getPublicState());

  ipcMain.handle('syntax:addApiKey', (_, payload) => {
    const entry = store.addApiKey(payload);
    broadcastState();
    return entry;
  });

  ipcMain.handle('syntax:updateApiKey', (_, { id, patch }) => {
    const updated = store.updateApiKey(id, patch);
    broadcastState();
    return updated;
  });

  ipcMain.handle('syntax:deleteApiKey', (_, id) => {
    store.deleteApiKey(id);
    broadcastState();
    return true;
  });

  ipcMain.handle('syntax:testApiKey', async (_, id) => {
    const keyEntry = store.getRawApiKeys().find((k) => k.id === id);
    if (!keyEntry) throw new Error('Key not found');
    const text = await router._callProvider(keyEntry, {
      systemPrompt: 'Reply with OK.',
      messages: [{ role: 'user', content: 'Say OK' }],
      temperature: 0
    });
    store.updateApiKey(id, { status: 'active', cooldownUntil: 0, lastError: '' });
    broadcastState();
    return { ok: true, reply: text };
  });

  ipcMain.handle('syntax:createChat', () => {
    const chat = store.createChat('New Chat');
    broadcastState();
    return chat;
  });

  ipcMain.handle('syntax:sendChatMessage', async (_, { chatId, message, useRag }) => {
    if (!store.hasActiveKeys()) {
      throw new Error('NO_API_KEYS: Please add at least one API key first.');
    }
    const existing = store.getChat(chatId);
    const fullHistory = existing ? existing.messages : [];
    const { archived, recent } = partitionChatHistory(fullHistory);
    const userChat = store.appendChatMessage(chatId, { role: 'user', content: message });
    broadcastState();

    // Register per-chat AbortController so switching chats stays non-blocking and Stop aborts cleanly
    const prevEntry = activeChatRequests.get(userChat.id);
    if (prevEntry) {
      prevEntry.controller.abort();
    }
    const controller = new AbortController();
    const requestId = crypto.randomUUID();
    activeChatRequests.set(userChat.id, { controller, requestId });

    try {
      if (archived.length > 0 && chatMemory) {
        await chatMemory.syncChatTurns(userChat.id, archived);
      }
      if (controller.signal.aborted) {
        return { cancelled: true, chat: store.getChat(userChat.id) };
      }

      const shouldUseRag = (useRag !== undefined ? useRag : store.getSettings().ragEnabled) && ragEngine?.hasChunks();
      const rollingSummary = existing?.rollingSummary || '';
      const activeFacts = Array.isArray(existing?.activeFacts) ? existing.activeFacts : [];
      const result = shouldUseRag
        ? await router.ragAgentChat({
            history: recent,
            fullHistory,
            message,
            ragEngine,
            chatMemory,
            chatId: userChat.id,
            rollingSummary,
            activeFacts,
            signal: controller.signal
          })
        : await router.chat({
            history: recent,
            fullHistory,
            message,
            chatMemory,
            chatId: userChat.id,
            rollingSummary,
            activeFacts,
            signal: controller.signal
          });

      if (controller.signal.aborted) {
        return { cancelled: true, chat: store.getChat(userChat.id) };
      }

      const updatedChat = store.appendChatMessage(userChat.id, {
        role: 'assistant',
        content: result.text,
        keyLabel: result.usedKey.label,
        provider: result.usedKey.provider,
        model: result.usedKey.model,
        sources: result.sources || [],
        contextMeta: result.contextReport || null
      });
      broadcastState();

      // Update rolling summary & active facts asynchronously in batches after returning reply
      void runBackgroundSummaryIfNeeded(userChat.id);

      return { chat: updatedChat, usedKey: result.usedKey };
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.message === 'REQUEST_ABORTED') {
        return { cancelled: true, chat: store.getChat(userChat.id) };
      }
      throw err;
    } finally {
      const current = activeChatRequests.get(userChat.id);
      if (current && current.requestId === requestId) {
        activeChatRequests.delete(userChat.id);
      }
    }
  });

  ipcMain.handle('syntax:stopChatMessage', (_, targetChatId) => {
    const entry = activeChatRequests.get(targetChatId);
    if (!entry) return false;
    entry.controller.abort();
    activeChatRequests.delete(targetChatId);
    return true;
  });

  ipcMain.handle('syntax:deleteChat', (_, id) => {
    const active = activeChatRequests.get(id);
    if (active) {
      active.controller.abort();
      activeChatRequests.delete(id);
    }
    store.deleteChat(id);
    if (chatMemory) {
      chatMemory.deleteChat(id);
    }
    broadcastState();
    return true;
  });

  ipcMain.handle('syntax:saveDocument', (_, doc) => {
    const saved = store.saveDocument(doc);
    broadcastState();
    return saved;
  });

  ipcMain.handle('syntax:deleteDocument', (_, id) => {
    store.deleteDocument(id);
    broadcastState();
    return true;
  });

  // Local RAG Knowledge Base IPC
  ipcMain.handle('syntax:ragGetStats', () => ragEngine.getStats());

  ipcMain.handle('syntax:ragPickFiles', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Files to Index into SYNTAX Knowledge Base',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'PDFs, Text & Code Files',
          extensions: ['pdf', 'txt', 'md', 'js', 'ts', 'py', 'json', 'html', 'css', 'cs', 'java', 'cpp', 'c', 'csv', 'log', 'yaml', 'yml', 'sql']
        },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePaths?.length) return [];
    const added = await ragEngine.indexFilePaths(res.filePaths);
    broadcastState();
    return added;
  });

  ipcMain.handle('syntax:ragPickFolder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Project or Notes Folder to Index',
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths?.length) return [];
    const added = await ragEngine.indexFolder(res.filePaths[0]);
    broadcastState();
    return added;
  });

  ipcMain.handle('syntax:ragAddText', async (_, { name, content }) => {
    const added = await ragEngine.addTextDocument({ name, content });
    broadcastState();
    return added;
  });

  ipcMain.handle('syntax:ragDeleteDoc', (_, id) => {
    ragEngine.deleteDocument(id);
    broadcastState();
    return true;
  });

  ipcMain.handle('syntax:ragClearAll', () => {
    ragEngine.clearAll();
    broadcastState();
    return true;
  });

  ipcMain.handle('syntax:ragSearch', async (_, query) => {
    return ragEngine.search(query, 5);
  });

  ipcMain.handle('syntax:transformText', async (_, payload) => {
    if (!store.hasActiveKeys()) {
      throw new Error('NO_API_KEYS: Please add at least one API key first.');
    }
    const res = await router.transformText(payload);
    broadcastState();
    return res;
  });

  ipcMain.handle('syntax:updateSettings', (_, patch) => {
    const next = store.updateSettings(patch);
    if ('launchOnStartup' in patch) {
      applyStartupSetting(next.launchOnStartup);
    }
    broadcastState();
    return next;
  });

  ipcMain.handle('syntax:openExternal', (_, url) => {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
    return false;
  });

  ipcMain.on('syntax:popupExpand', () => {
    if (!popupWindow || popupWindow.isDestroyed()) return;
    const w = 380;
    const h = 430;
    const pos = positionPopupNearCursor(lastSelectionAnchor.x, lastSelectionAnchor.y, w, h);
    popupWindow.setBounds({ x: pos.x, y: pos.y, width: w, height: h });
    popupWindow.focus();
  });

  ipcMain.on('syntax:popupResize', (_, { width, height }) => {
    if (!popupWindow || popupWindow.isDestroyed()) return;
    const pos = positionPopupNearCursor(lastSelectionAnchor.x, lastSelectionAnchor.y, width, height);
    popupWindow.setBounds({ x: pos.x, y: pos.y, width: Math.round(width), height: Math.round(height) });
  });

  ipcMain.handle('syntax:popupCopy', (_, text) => {
    clipboard.writeText(text || '');
    return true;
  });

  ipcMain.handle('syntax:popupReplace', (_, { text, hwnd }) => {
    clipboard.writeText(text || '');
    hideSelectionPopup();
    sendHookCmd({ cmd: 'replace', hwnd: hwnd || currentSelectionHwnd });
    return true;
  });

  ipcMain.on('syntax:popupDismiss', () => {
    hideSelectionPopup();
  });

  ipcMain.on('syntax:popupOpenInChat', (_, text) => {
    hideSelectionPopup();
    if (!store.hasActiveKeys()) {
      openMainWindow('keys');
      return;
    }
    const chat = store.createChat('Selection Edit');
    store.appendChatMessage(chat.id, { role: 'user', content: text });
    openMainWindow('chat');
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('syntax:openNewChat', chat);
        broadcastState();
      }
    }, 80);
  });
}

app.whenReady().then(() => {
  const dataPath = path.join(app.getPath('userData'), 'syntax-data.json');
  const ragPath = path.join(app.getPath('userData'), 'syntax-rag-index.json');
  const memoryPath = path.join(app.getPath('userData'), 'syntax-chat-memory.json');
  store = new SyntaxStore(dataPath);
  router = new AiRouter(store);
  ragEngine = new RagEngine(ragPath, store);
  chatMemory = new ChatMemoryEngine(memoryPath, store);

  createMacAppMenu();
  applyStartupSetting(store.getSettings().launchOnStartup);
  registerIpc();
  createTray();
  createMainWindow();
  createPopupWindow();
  startNativeHook();

  // Backup Electron shortcut in addition to native hook
  globalShortcut.register('CommandOrControl+Shift+Alt+Space', () => {
    triggerNewChatShortcut();
  });
});

app.on('activate', () => {
  if (app.isReady()) {
    openMainWindow('chat');
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (hookController) {
    hookController.stop();
  }
});

app.on('window-all-closed', () => {
  // Keep alive in system tray on Windows
});
