const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  buildTermFreq,
  cosineDense,
  cosineSparse,
  computeIdfMap,
  tryGeminiEmbed
} = require('./ragEngine');

const DEFAULT_SLIDING_WINDOW = 10;

/**
 * Split a chat's history into the recent verbatim sliding window and older
 * archived messages eligible for incremental long-term indexing.
 */
function partitionChatHistory(messages = [], windowSize = DEFAULT_SLIDING_WINDOW) {
  const list = Array.isArray(messages) ? messages : [];
  if (list.length <= windowSize) {
    return { archived: [], recent: [...list] };
  }
  const splitIdx = list.length - windowSize;
  return {
    archived: list.slice(0, splitIdx),
    recent: list.slice(splitIdx)
  };
}

/**
 * Incrementally indexes older chat turns as they leave the short-term sliding
 * window so long conversations stay bounded in tokens without losing early facts.
 */
class ChatMemoryEngine {
  constructor(memoryFilePath, store, fetchImpl = globalThis.fetch) {
    this.memoryFilePath = memoryFilePath;
    this.store = store;
    this.fetch = fetchImpl;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.memoryFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.memoryFilePath, 'utf8'));
        return {
          turns: Array.isArray(parsed.turns) ? parsed.turns : []
        };
      }
    } catch (err) {
      console.error('Failed to load chat memory:', err);
    }
    return { turns: [] };
  }

  _save() {
    try {
      const dir = path.dirname(this.memoryFilePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = this.memoryFilePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
      fs.renameSync(tmp, this.memoryFilePath);
    } catch (err) {
      console.error('Failed to save chat memory:', err);
    }
  }

  hasTurns(chatId = null) {
    if (!chatId) return this.data.turns.length > 0;
    return this.data.turns.some((t) => t.chatId === chatId);
  }

  getStats() {
    const chatIds = new Set(this.data.turns.map((t) => t.chatId));
    return {
      chatCount: chatIds.size,
      turnCount: this.data.turns.length
    };
  }

  /**
   * Index only archived turns for `chatId` that have not already been indexed.
   */
  async syncChatTurns(chatId, archivedMessages = []) {
    if (!chatId || !Array.isArray(archivedMessages) || archivedMessages.length === 0) {
      return 0;
    }

    const indexedKeys = new Set(
      this.data.turns
        .filter((t) => t.chatId === chatId)
        .map((t) => t.messageId || `idx:${t.turnIndex}`)
    );

    let added = 0;
    for (let i = 0; i < archivedMessages.length; i++) {
      const msg = archivedMessages[i];
      const text = String(msg?.content || '').trim();
      if (!text) continue;

      const key = msg.id || `idx:${i}`;
      if (indexedKeys.has(key)) continue;

      const embedding = await tryGeminiEmbed(this.store, this.fetch, text);
      this.data.turns.push({
        id: crypto.randomUUID(),
        chatId,
        messageId: msg.id || null,
        turnIndex: i,
        role: msg.role || 'user',
        text,
        timestamp: msg.timestamp || Date.now(),
        tf: buildTermFreq(text),
        embedding
      });
      indexedKeys.add(key);
      added += 1;
    }

    if (added > 0) {
      this._save();
    }
    return added;
  }

  deleteChat(chatId) {
    const before = this.data.turns.length;
    this.data.turns = this.data.turns.filter((t) => t.chatId !== chatId);
    if (this.data.turns.length !== before) {
      this._save();
    }
  }

  async search(chatId, queries, topK = 4) {
    const pool = this.data.turns.filter((t) => t.chatId === chatId);
    if (pool.length === 0) return [];

    const queryList = Array.isArray(queries) ? queries : [queries];
    const combinedQuery = queryList.filter(Boolean).join(' ').trim();
    if (!combinedQuery) return [];

    const queryTf = buildTermFreq(combinedQuery);
    const idfMap = computeIdfMap(pool);
    const anyHasEmbedding = pool.some((t) => Array.isArray(t.embedding));
    const queryEmbedding = anyHasEmbedding
      ? await tryGeminiEmbed(this.store, this.fetch, combinedQuery)
      : null;

    const scored = pool.map((turn) => {
      const lexical = cosineSparse(queryTf, turn.tf || {}, idfMap);
      let score = lexical;
      if (queryEmbedding && Array.isArray(turn.embedding)) {
        const semantic = cosineDense(queryEmbedding, turn.embedding);
        score = 0.7 * semantic + 0.3 * lexical;
      }
      return {
        id: turn.id,
        chatId: turn.chatId,
        turnIndex: turn.turnIndex,
        role: turn.role,
        timestamp: turn.timestamp,
        text: turn.text,
        score
      };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).filter((item) => item.score > 0.01);
  }
}

module.exports = {
  ChatMemoryEngine,
  partitionChatHistory,
  DEFAULT_SLIDING_WINDOW
};
