const { packContext } = require('./contextPacker');
const { evaluateRetrievalGate } = require('./retrievalGate');

const TRANSFORM_PROMPTS = {
  syntax_fix:
    'You are SYNTAX, an expert grammar and syntax editor. Fix all grammatical, spelling, punctuation, and syntax mistakes in the user text while preserving its original meaning and intent. Return ONLY the corrected text with no preamble or quotes.',
  low_token_prompt:
    'You are SYNTAX, a prompt compression and optimization specialist. Rewrite the user text into a highly efficient, low-token AI prompt that keeps every constraint, goal, and instruction crystal clear using minimal tokens. Return ONLY the optimized prompt.',
  coding:
    'You are SYNTAX, an expert software engineer. Analyze the provided code, fix any syntax errors, bugs, or logical mistakes, and rewrite it to be clean, idiomatic, and maximally efficient while preserving behavior. Return ONLY the corrected, efficient code without extra prose.',
  convert_language:
    'You are SYNTAX, an expert polyglot software engineer. Convert the provided code accurately into the requested target programming language while preserving its logic, edge cases, and behavior. Return ONLY the converted code without prose or markdown fences.',
  custom:
    'You are SYNTAX, an intelligent writing and editing assistant. Follow the user instruction precisely on the provided text. Return ONLY the resulting text unless explanation is requested.'
};

function stripOuterCodeFences(text) {
  const trimmed = (text || '').trim();
  const match = trimmed.match(/^```[a-zA-Z0-9_+-]*\r?\n([\s\S]*?)\r?\n```$/);
  return match ? match[1].trim() : trimmed;
}

function createAbortError() {
  const err = new Error('REQUEST_ABORTED');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function isAbortError(err, signal = null) {
  return Boolean(signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.message === 'REQUEST_ABORTED');
}

class AiRouter {
  constructor(store, fetchImpl = globalThis.fetch) {
    this.store = store;
    this.fetch = fetchImpl;
    this.rrIndex = 0;
  }

  _getOrderedCandidateKeys(preferProviders = null) {
    const now = Date.now();
    const all = this.store.getRawApiKeys().filter((k) => k.enabled !== false && k.key && k.key.trim().length > 0);
    if (all.length === 0) return [];

    // Rotate starting offset across all keys so all keys are used together evenly
    const start = this.rrIndex % all.length;
    this.rrIndex = (this.rrIndex + 1) % all.length;

    const rotated = [];
    for (let i = 0; i < all.length; i++) {
      rotated.push(all[(start + i) % all.length]);
    }

    const ready = rotated.filter((k) => !k.cooldownUntil || k.cooldownUntil <= now);
    const cooling = rotated.filter((k) => k.cooldownUntil && k.cooldownUntil > now);

    if (Array.isArray(preferProviders) && preferProviders.length > 0) {
      const prefReady = ready.filter((k) => preferProviders.includes(k.provider));
      const otherReady = ready.filter((k) => !preferProviders.includes(k.provider));
      const prefCooling = cooling.filter((k) => preferProviders.includes(k.provider));
      const otherCooling = cooling.filter((k) => !preferProviders.includes(k.provider));
      return [...prefReady, ...otherReady, ...prefCooling, ...otherCooling];
    }

    // Prioritize keys not currently in cooldown; keep cooled-down keys as last resort
    return [...ready, ...cooling];
  }

  async complete({ messages, systemPrompt = '', temperature = 0.4, preferProviders = null, signal = null }) {
    if (signal?.aborted) throw createAbortError();
    const candidates = this._getOrderedCandidateKeys(preferProviders);
    if (candidates.length === 0) {
      throw new Error('NO_API_KEYS: Please add at least one API key in SYNTAX to continue.');
    }

    const errors = [];
    for (const keyEntry of candidates) {
      if (signal?.aborted) throw createAbortError();
      try {
        const text = await this._callProvider(keyEntry, { messages, systemPrompt, temperature, signal });
        this.store.updateApiKey(keyEntry.id, {
          status: 'active',
          cooldownUntil: 0,
          requestsCount: (keyEntry.requestsCount || 0) + 1,
          lastError: ''
        });
        return {
          text,
          usedKey: {
            id: keyEntry.id,
            label: keyEntry.label,
            provider: keyEntry.provider,
            model: keyEntry.model
          }
        };
      } catch (err) {
        if (isAbortError(err, signal)) {
          throw createAbortError();
        }
        const msg = err.message || 'Unknown API error';
        const isRateLimit = err.status === 429 || /rate|quota|limit|429|resource_exhausted/i.test(msg);
        const isAuthError = err.status === 401 || err.status === 403 || /invalid.*key|api key|unauthorized/i.test(msg);

        const cooldownMs = isRateLimit ? 60_000 : isAuthError ? 300_000 : 15_000;
        this.store.updateApiKey(keyEntry.id, {
          status: isRateLimit ? 'cooldown' : isAuthError ? 'invalid' : 'error',
          cooldownUntil: Date.now() + cooldownMs,
          errorCount: (keyEntry.errorCount || 0) + 1,
          lastError: msg.slice(0, 180)
        });
        errors.push(`${keyEntry.label} (${keyEntry.provider}): ${msg}`);
      }
    }

    throw new Error(`All ${candidates.length} configured API key(s) failed:\n• ${errors.join('\n• ')}`);
  }

  async transformText({ text, mode, customInstruction, customPrompt, targetLanguage }) {
    let systemPrompt = customPrompt || TRANSFORM_PROMPTS[mode] || TRANSFORM_PROMPTS.custom;
    let userPrompt = text;
    if (mode === 'convert_language') {
      const lang = (targetLanguage || '').trim();
      if (!lang) {
        throw new Error('Target programming language is required for code conversion.');
      }
      systemPrompt = `You are SYNTAX, an expert polyglot software engineer. Convert the provided code into clean, idiomatic ${lang} while preserving its exact logic, edge cases, and behavior. Use standard ${lang} syntax and conventions. Return ONLY the converted ${lang} code with no explanation, preamble, or markdown code fences.`;
      userPrompt = `Convert the following code to ${lang}:\n\n${text}`;
    } else if (mode === 'custom' && customInstruction) {
      userPrompt = `Instruction: ${customInstruction.trim()}\n\nText:\n${text}`;
    }
    // Use Groq first for instant syntax/grammar correction and coding tasks
    const isCodeMode = mode === 'coding' || mode === 'convert_language';
    const preferProviders = mode === 'syntax_fix' || isCodeMode ? ['groq'] : null;
    const res = await this.complete({
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      temperature: mode === 'syntax_fix' || mode === 'low_token_prompt' || isCodeMode ? 0.2 : 0.45,
      preferProviders
    });
    if (isCodeMode || mode === 'syntax_fix') {
      res.text = stripOuterCodeFences(res.text);
    }
    return res;
  }

  _formatMemorySources(memoryHits) {
    if (!Array.isArray(memoryHits) || memoryHits.length === 0) return [];
    return memoryHits.map((m) => ({
      kind: 'memory',
      docName: `Turn ${m.turnIndex + 1} (Memory)`,
      score: Math.round(Math.min(1, m.score) * 100),
      preview: m.text.slice(0, 120)
    }));
  }

  async chat({
    history,
    fullHistory = null,
    message,
    chatMemory = null,
    chatId = null,
    rollingSummary = '',
    activeFacts = [],
    gateOverride = null,
    budget = {},
    signal = null
  }) {
    if (signal?.aborted) throw createAbortError();
    const hasMemory = !!(chatMemory && chatId && chatMemory.hasTurns(chatId));
    const gate =
      gateOverride ||
      evaluateRetrievalGate({
        message,
        recentHistory: history,
        hasDocs: false,
        hasMemory
      });

    let memoryHits = [];
    if (gate.shouldSearchMemory && hasMemory) {
      try {
        memoryHits = await chatMemory.search(chatId, message, 4);
      } catch {
        memoryHits = [];
      }
    }
    if (signal?.aborted) throw createAbortError();

    const packed = packContext({
      mode: 'chat',
      userMessage: message,
      recentHistory: history,
      fullHistory,
      memoryHits,
      rollingSummary,
      activeFacts,
      gate,
      budget
    });

    const res = await this.complete({
      systemPrompt: packed.systemPrompt,
      messages: packed.messages,
      temperature: 0.6,
      signal
    });
    return {
      ...res,
      sources: this._formatMemorySources(packed.includedMemoryHits),
      contextReport: packed.contextReport
    };
  }

  async ragAgentChat({
    history,
    fullHistory = null,
    message,
    ragEngine,
    chatMemory = null,
    chatId = null,
    rollingSummary = '',
    activeFacts = [],
    budget = {},
    signal = null
  }) {
    if (signal?.aborted) throw createAbortError();
    const hasDocs = !!(ragEngine && ragEngine.hasChunks());
    const hasMemory = !!(chatMemory && chatId && chatMemory.hasTurns(chatId));
    const gate = evaluateRetrievalGate({
      message,
      recentHistory: history,
      hasDocs,
      hasMemory
    });

    if (gate.decision === 'skip' || (!gate.shouldSearchDocs && !gate.shouldSearchMemory)) {
      return this.chat({
        history,
        fullHistory,
        message,
        chatMemory: null,
        chatId: null,
        rollingSummary,
        activeFacts,
        gateOverride: gate,
        budget,
        signal
      });
    }

    // Step 1: Agentic query expansion (gated to skip redundant call on exact IDs/symbols/short queries)
    let searchQueries = [message];
    if (gate.shouldExpandQuery) {
      try {
        const planRes = await this.complete({
          systemPrompt:
            'Extract 3 to 6 concise search keywords or short phrases from the user query to search a local document/code knowledge base. Return ONLY the keywords separated by spaces.',
          messages: [{ role: 'user', content: message }],
          temperature: 0.1,
          preferProviders: ['groq'],
          signal
        });
        if (planRes?.text) {
          searchQueries.push(planRes.text.trim());
        }
      } catch (err) {
        if (isAbortError(err, signal)) throw createAbortError();
        // Proceed with original message query if planning step fails
      }
    }
    if (signal?.aborted) throw createAbortError();

    // Step 2: Retrieve top matching chunks from gated sources
    const hits = gate.shouldSearchDocs ? await ragEngine.search(searchQueries, 12) : [];
    let memoryHits = [];
    if (gate.shouldSearchMemory && hasMemory) {
      try {
        memoryHits = await chatMemory.search(chatId, searchQueries, 3);
      } catch {
        memoryHits = [];
      }
    }
    if (signal?.aborted) throw createAbortError();

    if ((!hits || hits.length === 0) && memoryHits.length === 0) {
      return this.chat({
        history,
        fullHistory,
        message,
        chatMemory: null,
        chatId: null,
        rollingSummary,
        activeFacts,
        gateOverride: gate,
        budget,
        signal
      });
    }

    // Step 3: Pack context in static -> semi-static -> dynamic order for prompt caching
    const packed = packContext({
      mode: hits && hits.length > 0 ? 'rag' : 'chat',
      userMessage: message,
      recentHistory: history,
      fullHistory,
      ragHits: hits || [],
      memoryHits,
      rollingSummary,
      activeFacts,
      gate,
      budget
    });

    const res = await this.complete({
      systemPrompt: packed.systemPrompt,
      messages: packed.messages,
      temperature: 0.35,
      signal
    });
    const seen = new Set();
    const sources = [];
    for (const h of packed.includedRagHits) {
      if (!seen.has(h.docName)) {
        seen.add(h.docName);
        sources.push({
          kind: 'doc',
          docName: h.docName,
          score: Math.round(Math.min(1, h.score) * 100),
          preview: h.text.slice(0, 120)
        });
      }
    }
    sources.push(...this._formatMemorySources(packed.includedMemoryHits));
    return { ...res, sources, contextReport: packed.contextReport };
  }

  async _callProvider(keyEntry, { messages, systemPrompt, temperature, signal = null }) {
    const { provider, key, model } = keyEntry;

    if (provider === 'gemini') {
      return this._callGemini({ key, model: model || 'gemini-flash-latest', messages, systemPrompt, temperature, signal });
    }
    if (provider === 'groq') {
      return this._callOpenAICompat({
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        key,
        model: model || 'qwen/qwen3.8-27b',
        messages,
        systemPrompt,
        temperature,
        signal
      });
    }

    throw new Error(`Unsupported provider "${provider}". Only Groq or Gemini API keys are supported.`);
  }

  async _callGemini({ key, model, messages, systemPrompt, temperature, signal = null }) {
    if (signal?.aborted) throw createAbortError();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const contents = messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));

    const body = {
      contents,
      generationConfig: { temperature }
    };
    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] };
    }

    const fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    };
    if (signal) fetchOpts.signal = signal;

    const res = await this.fetch(url, fetchOpts);

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    if (!text.trim()) {
      throw new Error('Empty response from Gemini API');
    }
    return text.trim();
  }

  async _callOpenAICompat({ endpoint, key, model, messages, systemPrompt, temperature, signal = null }) {
    if (signal?.aborted) throw createAbortError();
    const apiMessages = [];
    if (systemPrompt) {
      apiMessages.push({ role: 'system', content: systemPrompt });
    }
    for (const m of messages) {
      apiMessages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
    }

    const fetchOpts = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model,
        messages: apiMessages,
        temperature
      })
    };
    if (signal) fetchOpts.signal = signal;

    const res = await this.fetch(endpoint, fetchOpts);

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const text = data?.choices?.[0]?.message?.content || '';
    if (!text.trim()) {
      throw new Error('Empty response from provider API');
    }
    return text.trim();
  }
}

module.exports = {
  AiRouter,
  TRANSFORM_PROMPTS
};
