const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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

const DEFAULT_DATA = {
  apiKeys: [],
  chats: [],
  documents: [],
  settings: {
    launchOnStartup: true,
    selectionAssistantEnabled: true,
    ragEnabled: true,
    theme: 'light',
    floatingTabs: DEFAULT_FLOATING_TABS
  }
};

function detectProviderFromKey(rawKey) {
  const k = (rawKey || '').trim();
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('AIza')) return 'gemini';
  return 'gemini';
}

function defaultModelForProvider(provider) {
  switch (provider) {
    case 'groq':
      return 'llama-3.3-70b-versatile';
    case 'gemini':
    default:
      return 'gemini-flash-latest';
  }
}

class SyntaxStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
          chats: Array.isArray(parsed.chats) ? parsed.chats : [],
          documents: Array.isArray(parsed.documents) ? parsed.documents : [],
          settings: {
            ...DEFAULT_DATA.settings,
            ...(parsed.settings || {}),
            floatingTabs:
              Array.isArray(parsed.settings?.floatingTabs) && parsed.settings.floatingTabs.length > 0
                ? parsed.settings.floatingTabs
                : JSON.parse(JSON.stringify(DEFAULT_FLOATING_TABS))
          }
        };
      }
    } catch (err) {
      console.error('Failed to load store:', err);
    }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }

  _save() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = this.filePath + '.tmp';
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('Failed to save store:', err);
    }
  }

  hasActiveKeys() {
    return this.data.apiKeys.some((k) => k.enabled !== false && k.key && k.key.trim().length > 0);
  }

  getApiKeys() {
    return this.data.apiKeys.map((k) => ({
      ...k,
      maskedKey: k.key.length > 10 ? `${k.key.slice(0, 6)}••••${k.key.slice(-4)}` : '••••••'
    }));
  }

  getRawApiKeys() {
    return this.data.apiKeys;
  }

  addApiKey({ label, key, provider, model }) {
    const cleanKey = (key || '').trim();
    if (!cleanKey) {
      throw new Error('API key cannot be empty.');
    }
    const resolvedProvider = provider && provider !== 'auto' ? provider : detectProviderFromKey(cleanKey);
    if (resolvedProvider !== 'gemini' && resolvedProvider !== 'groq') {
      throw new Error('Only Groq or Gemini API keys are currently supported.');
    }
    const entry = {
      id: crypto.randomUUID(),
      label: (label || '').trim() || `${resolvedProvider.toUpperCase()} Key ${this.data.apiKeys.length + 1}`,
      provider: resolvedProvider,
      key: cleanKey,
      model: (model || '').trim() || defaultModelForProvider(resolvedProvider),
      enabled: true,
      status: 'ready',
      cooldownUntil: 0,
      requestsCount: 0,
      errorCount: 0,
      lastError: '',
      createdAt: Date.now()
    };
    this.data.apiKeys.push(entry);
    this._save();
    return entry;
  }

  updateApiKey(id, patch) {
    const idx = this.data.apiKeys.findIndex((k) => k.id === id);
    if (idx === -1) return null;
    this.data.apiKeys[idx] = { ...this.data.apiKeys[idx], ...patch };
    this._save();
    return this.data.apiKeys[idx];
  }

  deleteApiKey(id) {
    this.data.apiKeys = this.data.apiKeys.filter((k) => k.id !== id);
    this._save();
  }

  // Chats
  getChats() {
    return [...this.data.chats].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getChat(id) {
    return this.data.chats.find((c) => c.id === id) || null;
  }

  createChat(title = 'New Chat') {
    const now = Date.now();
    const chat = {
      id: crypto.randomUUID(),
      title,
      createdAt: now,
      updatedAt: now,
      rollingSummary: '',
      activeFacts: [],
      summarizedCount: 0,
      messages: []
    };
    this.data.chats.unshift(chat);
    this._save();
    return chat;
  }

  updateChatMemoryState(chatId, { rollingSummary, activeFacts, summarizedCount }) {
    const chat = this.data.chats.find((c) => c.id === chatId);
    if (!chat) return null;
    if (typeof rollingSummary === 'string') {
      chat.rollingSummary = rollingSummary;
    }
    if (Array.isArray(activeFacts)) {
      chat.activeFacts = activeFacts;
    }
    if (typeof summarizedCount === 'number') {
      chat.summarizedCount = summarizedCount;
    }
    this._save();
    return chat;
  }

  appendChatMessage(chatId, message) {
    let chat = this.data.chats.find((c) => c.id === chatId);
    if (!chat) {
      chat = this.createChat('New Chat');
    }
    chat.messages.push({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      ...message
    });
    if (chat.title === 'New Chat' && message.role === 'user' && message.content) {
      chat.title = message.content.trim().slice(0, 44) + (message.content.trim().length > 44 ? '…' : '');
    }
    chat.updatedAt = Date.now();
    this._save();
    return chat;
  }

  deleteChat(id) {
    this.data.chats = this.data.chats.filter((c) => c.id !== id);
    this._save();
  }

  // Documents
  getDocuments() {
    return [...this.data.documents].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  saveDocument(doc) {
    const now = Date.now();
    if (doc.id) {
      const idx = this.data.documents.findIndex((d) => d.id === doc.id);
      if (idx !== -1) {
        this.data.documents[idx] = {
          ...this.data.documents[idx],
          title: doc.title ?? this.data.documents[idx].title,
          content: doc.content ?? this.data.documents[idx].content,
          updatedAt: now
        };
        this._save();
        return this.data.documents[idx];
      }
    }
    const created = {
      id: doc.id || crypto.randomUUID(),
      title: (doc.title || '').trim() || 'Untitled Document',
      content: doc.content || '',
      createdAt: now,
      updatedAt: now
    };
    this.data.documents.unshift(created);
    this._save();
    return created;
  }

  deleteDocument(id) {
    this.data.documents = this.data.documents.filter((d) => d.id !== id);
    this._save();
  }

  // Settings
  getSettings() {
    return this.data.settings;
  }

  updateSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this._save();
    return this.data.settings;
  }
}

module.exports = {
  SyntaxStore,
  detectProviderFromKey,
  defaultModelForProvider,
  DEFAULT_FLOATING_TABS
};
