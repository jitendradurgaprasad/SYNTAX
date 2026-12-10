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

  async complete({ messages, systemPrompt = '', temperature = 0.4, preferProviders = null }) {
    const candidates = this._getOrderedCandidateKeys(preferProviders);
    if (candidates.length === 0) {
      throw new Error('NO_API_KEYS: Please add at least one API key in SYNTAX to continue.');
    }

    const errors = [];
    for (const keyEntry of candidates) {
      try {
        const text = await this._callProvider(keyEntry, { messages, systemPrompt, temperature });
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

  async chat({ history, message }) {
    const systemPrompt =
      'You are SYNTAX AI, a fast, helpful, and concise desktop assistant. Help the user write, edit, code, brainstorm, and optimize prompts clearly.';
    const messages = [
      ...(history || []).map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: message }
    ];
    return this.complete({ systemPrompt, messages, temperature: 0.6 });
  }

  async ragAgentChat({ history, message, ragEngine }) {
    if (!ragEngine || !ragEngine.hasChunks()) {
      const res = await this.chat({ history, message });
      return { ...res, sources: [] };
    }

    // Step 1: Agentic query expansion (fast via Groq)
    let searchQueries = [message];
    try {
      const planRes = await this.complete({
        systemPrompt:
          'Extract 3 to 6 concise search keywords or short phrases from the user query to search a local document/code knowledge base. Return ONLY the keywords separated by spaces.',
        messages: [{ role: 'user', content: message }],
        temperature: 0.1,
        preferProviders: ['groq']
      });
      if (planRes?.text) {
        searchQueries.push(planRes.text.trim());
      }
    } catch {
      // Proceed with original message query if planning step fails
    }

    // Step 2: Retrieve top matching chunks from local vector/TF-IDF index
    const hits = await ragEngine.search(searchQueries, 5);
    if (!hits || hits.length === 0) {
      const res = await this.chat({ history, message });
      return { ...res, sources: [] };
    }

    // Step 3: Grounded synthesis with source citations
    const contextBlock = hits
      .map((h, i) => `[Source ${i + 1}: ${h.docName} (chunk ${h.chunkIndex + 1})]\n${h.text}`)
      .join('\n\n---\n\n');

    const systemPrompt =
      'You are SYNTAX RAG Agent, an intelligent local knowledge assistant. Use the retrieved local document context below to answer the user accurately. Cite source file names (e.g., [Source: filename]) when referencing retrieved facts. If the context does not contain the answer, say so clearly and still try to help.\n\n' +
      `RETRIEVED LOCAL CONTEXT:\n${contextBlock}`;

    const messages = [
      ...(history || []).map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: message }
    ];

    const res = await this.complete({ systemPrompt, messages, temperature: 0.35 });
    const seen = new Set();
    const sources = [];
    for (const h of hits) {
      if (!seen.has(h.docName)) {
        seen.add(h.docName);
        sources.push({
          docName: h.docName,
          score: Math.round(Math.min(1, h.score) * 100),
          preview: h.text.slice(0, 120)
        });
      }
    }
    return { ...res, sources };
  }

  async _callProvider(keyEntry, { messages, systemPrompt, temperature }) {
    const { provider, key, model } = keyEntry;

    if (provider === 'gemini') {
      return this._callGemini({ key, model: model || 'gemini-flash-latest', messages, systemPrompt, temperature });
    }
    if (provider === 'groq') {
      return this._callOpenAICompat({
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        key,
        model: model || 'llama-3.3-70b-versatile',
        messages,
        systemPrompt,
        temperature
      });
    }

    throw new Error(`Unsupported provider "${provider}". Only Groq or Gemini API keys are supported.`);
  }

  async _callGemini({ key, model, messages, systemPrompt, temperature }) {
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

    const res = await this.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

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

  async _callOpenAICompat({ endpoint, key, model, messages, systemPrompt, temperature }) {
    const apiMessages = [];
    if (systemPrompt) {
      apiMessages.push({ role: 'system', content: systemPrompt });
    }
    for (const m of messages) {
      apiMessages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
    }

    const res = await this.fetch(endpoint, {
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
    });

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
