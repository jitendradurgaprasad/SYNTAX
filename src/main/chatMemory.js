const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  buildLexicalStats,
  rankHybridItems,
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
      const lexical = buildLexicalStats(text);
      this.data.turns.push({
        id: crypto.randomUUID(),
        chatId,
        messageId: msg.id || null,
        turnIndex: i,
        role: msg.role || 'user',
        text,
        timestamp: msg.timestamp || Date.now(),
        tf: lexical.tf,
        tfCounts: lexical.tfCounts,
        tokenCount: lexical.tokenCount,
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

    const anyHasEmbedding = pool.some((t) => Array.isArray(t.embedding));
    const queryEmbedding = anyHasEmbedding
      ? await tryGeminiEmbed(this.store, this.fetch, combinedQuery)
      : null;

    const ranked = rankHybridItems(pool, combinedQuery, queryEmbedding, { recencyBoost: 0.35 });
    return ranked
      .slice(0, topK)
      .filter((r) => r.score > 0.02)
      .map((r) => ({
        id: r.item.id,
        chatId: r.item.chatId,
        turnIndex: r.item.turnIndex,
        role: r.item.role,
        timestamp: r.item.timestamp,
        text: r.item.text,
        score: r.score,
        bm25Score: r.bm25Score,
        vectorScore: r.vectorScore,
        recencyScore: r.recencyScore
      }));
  }
}

module.exports = {
  ChatMemoryEngine,
  partitionChatHistory,
  DEFAULT_SLIDING_WINDOW
};
