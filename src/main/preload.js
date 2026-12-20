const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('syntaxAPI', {
  // App State
  getState: () => ipcRenderer.invoke('syntax:getState'),

  // API Keys
  addApiKey: (payload) => ipcRenderer.invoke('syntax:addApiKey', payload),
  updateApiKey: (id, patch) => ipcRenderer.invoke('syntax:updateApiKey', { id, patch }),
  deleteApiKey: (id) => ipcRenderer.invoke('syntax:deleteApiKey', id),
  testApiKey: (id) => ipcRenderer.invoke('syntax:testApiKey', id),

  // Chats
  createChat: () => ipcRenderer.invoke('syntax:createChat'),
  sendChatMessage: (payload) => ipcRenderer.invoke('syntax:sendChatMessage', payload),
  stopChatMessage: (chatId) => ipcRenderer.invoke('syntax:stopChatMessage', chatId),
  deleteChat: (id) => ipcRenderer.invoke('syntax:deleteChat', id),

  // Documents
  saveDocument: (doc) => ipcRenderer.invoke('syntax:saveDocument', doc),
  deleteDocument: (id) => ipcRenderer.invoke('syntax:deleteDocument', id),

  // Local RAG Knowledge Base
  ragGetStats: () => ipcRenderer.invoke('syntax:ragGetStats'),
  ragPickFiles: () => ipcRenderer.invoke('syntax:ragPickFiles'),
  ragPickFolder: () => ipcRenderer.invoke('syntax:ragPickFolder'),
  ragAddText: (payload) => ipcRenderer.invoke('syntax:ragAddText', payload),
  ragDeleteDoc: (id) => ipcRenderer.invoke('syntax:ragDeleteDoc', id),
  ragClearAll: () => ipcRenderer.invoke('syntax:ragClearAll'),
  ragSearch: (query) => ipcRenderer.invoke('syntax:ragSearch', query),

  // Text Transform
  transformText: (payload) => ipcRenderer.invoke('syntax:transformText', payload),

  // Settings
  updateSettings: (patch) => ipcRenderer.invoke('syntax:updateSettings', patch),
  openExternal: (url) => ipcRenderer.invoke('syntax:openExternal', url),

  // Selection Popup Actions
  popupExpand: () => ipcRenderer.send('syntax:popupExpand'),
  popupResize: (width, height) => ipcRenderer.send('syntax:popupResize', { width, height }),
  popupCopy: (text) => ipcRenderer.invoke('syntax:popupCopy', text),
  popupReplace: (text, hwnd) => ipcRenderer.invoke('syntax:popupReplace', { text, hwnd }),
  popupDismiss: () => ipcRenderer.send('syntax:popupDismiss'),
  popupOpenInChat: (text) => ipcRenderer.send('syntax:popupOpenInChat', text),

  // Events from Main -> Renderer
  onStateChanged: (cb) => {
    const handler = (_, data) => cb(data);
    ipcRenderer.on('syntax:stateChanged', handler);
    return () => ipcRenderer.removeListener('syntax:stateChanged', handler);
  },
  onOpenNewChat: (cb) => {
    const handler = (_, chat) => cb(chat);
    ipcRenderer.on('syntax:openNewChat', handler);
    return () => ipcRenderer.removeListener('syntax:openNewChat', handler);
  },
  onNavigate: (cb) => {
    const handler = (_, view) => cb(view);
    ipcRenderer.on('syntax:navigate', handler);
    return () => ipcRenderer.removeListener('syntax:navigate', handler);
  },
  onSelectionPayload: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('syntax:selectionPayload', handler);
    return () => ipcRenderer.removeListener('syntax:selectionPayload', handler);
  },
  onTriggerReplace: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('syntax:triggerReplace', handler);
    return () => ipcRenderer.removeListener('syntax:triggerReplace', handler);
  }
});
