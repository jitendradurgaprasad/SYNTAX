const DEFAULT_CONTEXT_BUDGET = {
  maxTotalTokens: 9000,
  maxSummaryTokens: 800,
  maxRagTokens: 3800,
  maxMemoryTokens: 900,
  maxRecentTokens: 2200
};

const STATIC_CHAT_SYSTEM_PROMPT =
  'You are SYNTAX AI, a fast, helpful, and concise desktop assistant. Help the user write, edit, code, brainstorm, and optimize prompts clearly. Write equations and explanations in clean, plain readable math (e.g., "80 × 20 = 1,600") rather than raw LaTeX commands like \\text{} or \\( \\).';

const STATIC_RAG_SYSTEM_PROMPT =
  'You are SYNTAX RAG Agent, an intelligent local knowledge assistant. Use any retrieved local document context and recalled chat memory provided with the user turn to answer accurately. When a query spans multiple sections, pages, or subjects in tabular records, include EVERY matching subject/record found in the retrieved context without omitting any. Cite source file names (e.g., [Source: filename]) when referencing retrieved facts. Write equations cleanly in plain readable math rather than raw LaTeX syntax. If the retrieved context does not contain the answer, say so clearly and still try to help.';

/**
 * Fast, deterministic token estimator (~4 chars per token + framing overhead).
 */
function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.ceil(s.length / 4);
}

function estimateMessagesTokens(messages = []) {
  let sum = 0;
  for (const m of messages) {
    sum += estimateTokens(m?.content || '') + 4;
  }
  return sum;
}

function truncateToTokenBudget(text, maxTokens) {
  const clean = String(text || '');
  if (!clean || maxTokens <= 0) return '';
  const maxChars = maxTokens * 4;
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 16) return clean.slice(0, maxChars);
  return clean.slice(0, maxChars - 1).trimEnd() + '…';
}

function selectWithinBudget(items, maxTokens, formatFn) {
  const included = [];
  const dropped = [];
  let usedTokens = 0;

  for (const item of items || []) {
    const formatted = formatFn(item);
    const tok = estimateTokens(formatted) + 2;
    if (usedTokens + tok <= maxTokens) {
      included.push({ item, formatted, tokens: tok });
      usedTokens += tok;
    } else {
      dropped.push(item);
    }
  }

  return { included, dropped, usedTokens };
}

/**
 * Pack prompt blocks in strict static -> semi-static -> dynamic order so
 * unchanged prefixes remain cacheable across turns while respecting a hard
 * token budget.
 */
function packContext({
  mode = 'chat',
  userMessage = '',
  recentHistory = [],
  fullHistory = null,
  ragHits = [],
  memoryHits = [],
  rollingSummary = '',
  activeFacts = [],
  gate = null,
  budget = {}
}) {
  const cfg = { ...DEFAULT_CONTEXT_BUDGET, ...budget };
  const staticSystemPrompt = mode === 'rag' ? STATIC_RAG_SYSTEM_PROMPT : STATIC_CHAT_SYSTEM_PROMPT;
  const staticSystemTokens = estimateTokens(staticSystemPrompt) + 4;

  const cleanUser = String(userMessage || '').trim();
  const userBaseTokens = estimateTokens(cleanUser) + 4;

  // 1. Semi-static summary / extracted state (changes only on batch updates)
  const factLines = Array.isArray(activeFacts) && activeFacts.length > 0
    ? activeFacts.map((f) => `- ${f}`).join('\n')
    : '';
  const rawSummary = [rollingSummary ? `Conversation summary:\n${rollingSummary}` : '', factLines ? `Active facts/decisions:\n${factLines}` : '']
    .filter(Boolean)
    .join('\n\n');
  const summaryBudget = Math.min(cfg.maxSummaryTokens, Math.max(0, cfg.maxTotalTokens - staticSystemTokens - userBaseTokens));
  const packedSummary = truncateToTokenBudget(rawSummary, summaryBudget);
  const summaryTokens = packedSummary ? estimateTokens(packedSummary) + 4 : 0;

  let remaining = Math.max(0, cfg.maxTotalTokens - staticSystemTokens - summaryTokens - userBaseTokens);

  // 2. Dynamic RAG document chunks (bounded and placed in dynamic tail)
  const ragCap = Math.min(cfg.maxRagTokens, remaining);
  const ragSelection = selectWithinBudget(ragHits, ragCap, (h, idx = 0) => {
    const label = `[Source: ${h.docName} (chunk ${(h.chunkIndex ?? idx) + 1})]`;
    return `${label}\n${h.text}`;
  });
  remaining = Math.max(0, remaining - ragSelection.usedTokens);

  // 3. Dynamic recalled chat memory turns (bounded and placed in dynamic tail)
  const memCap = Math.min(cfg.maxMemoryTokens, remaining);
  const memSelection = selectWithinBudget(memoryHits, memCap, (m) => {
    return `[Memory: Turn ${(m.turnIndex ?? 0) + 1} (${m.role || 'user'})]\n${m.text}`;
  });
  remaining = Math.max(0, remaining - memSelection.usedTokens);

  // 4. Recent sliding-window history (newest messages prioritized within budget)
  const recentCap = Math.min(cfg.maxRecentTokens, remaining);
  const recentList = Array.isArray(recentHistory) ? recentHistory : [];
  const keptRecentReversed = [];
  let recentHistoryTokens = 0;
  let droppedRecentCount = 0;

  for (let i = recentList.length - 1; i >= 0; i--) {
    const m = recentList[i];
    const content = String(m?.content || '');
    const tok = estimateTokens(content) + 4;
    if (recentHistoryTokens + tok <= recentCap) {
      keptRecentReversed.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content });
      recentHistoryTokens += tok;
    } else {
      droppedRecentCount += recentList.length - (i + 1) + 1;
      // All remaining older messages in the window are also dropped to preserve order
      droppedRecentCount = i + 1;
      break;
    }
  }
  const keptRecent = keptRecentReversed.reverse();

  // Assemble messages: [optional semi-static summary] -> [recent window] -> [dynamic context + user query]
  const messages = [];
  if (packedSummary) {
    messages.push({
      role: 'user',
      content: `[SESSION MEMORY STATE]\n${packedSummary}`
    });
  }
  for (const m of keptRecent) {
    messages.push(m);
  }

  const dynamicSections = [];
  if (ragSelection.included.length > 0) {
    dynamicSections.push(
      'RETRIEVED LOCAL CONTEXT:\n' + ragSelection.included.map((x) => x.formatted).join('\n\n---\n\n')
    );
  }
  if (memSelection.included.length > 0) {
    dynamicSections.push(
      'RECALLED EARLIER CHAT MEMORY:\n' + memSelection.included.map((x) => x.formatted).join('\n\n---\n\n')
    );
  }

  const finalUserContent =
    dynamicSections.length > 0
      ? `${dynamicSections.join('\n\n')}\n\nUSER QUERY:\n${cleanUser}`
      : cleanUser;
  messages.push({ role: 'user', content: finalUserContent });

  const finalUserTokens = estimateTokens(finalUserContent) + 4;
  const totalTokens = staticSystemTokens + summaryTokens + recentHistoryTokens + finalUserTokens;

  // Baseline naive tokens (full unpruned history + raw retrieved context + system + user)
  const rawHistoryForNaive = Array.isArray(fullHistory) ? fullHistory : recentList;
  const rawRagTokens = (ragHits || []).reduce((acc, h) => acc + estimateTokens(h.text) + 12, 0);
  const rawMemTokens = (memoryHits || []).reduce((acc, m) => acc + estimateTokens(m.text) + 12, 0);
  const naiveTokens = Math.max(
    totalTokens,
    staticSystemTokens + estimateMessagesTokens(rawHistoryForNaive) + rawRagTokens + rawMemTokens + userBaseTokens
  );
  const tokensSaved = Math.max(0, naiveTokens - totalTokens);
  const savingsPct = naiveTokens > 0 ? Math.round((tokensSaved / naiveTokens) * 100) : 0;

  const cachedPrefixTokens = staticSystemTokens + summaryTokens;
  const cachedPrefixRatio = totalTokens > 0 ? Math.round((cachedPrefixTokens / totalTokens) * 100) : 100;

  const ragTraces = [
    ...ragSelection.included.map((x) => ({
      docName: x.item.docName || 'Document',
      chunkIndex: x.item.chunkIndex ?? 0,
      score: Math.round(Math.min(1, x.item.score || 0) * 100),
      tokens: x.tokens,
      status: 'included'
    })),
    ...ragSelection.dropped.map((item) => ({
      docName: item.docName || 'Document',
      chunkIndex: item.chunkIndex ?? 0,
      score: Math.round(Math.min(1, item.score || 0) * 100),
      tokens: estimateTokens(item.text) + 12,
      status: 'dropped'
    }))
  ].slice(0, 12);

  const memoryTraces = [
    ...memSelection.included.map((x) => ({
      turnIndex: x.item.turnIndex ?? 0,
      role: x.item.role || 'user',
      score: Math.round(Math.min(1, x.item.score || 0) * 100),
      tokens: x.tokens,
      status: 'included'
    })),
    ...memSelection.dropped.map((item) => ({
      turnIndex: item.turnIndex ?? 0,
      role: item.role || 'user',
      score: Math.round(Math.min(1, item.score || 0) * 100),
      tokens: estimateTokens(item.text) + 12,
      status: 'dropped'
    }))
  ].slice(0, 8);

  return {
    systemPrompt: staticSystemPrompt,
    messages,
    includedRagHits: ragSelection.included.map((x) => x.item),
    includedMemoryHits: memSelection.included.map((x) => x.item),
    contextReport: {
      totalTokens,
      naiveTokens,
      tokensSaved,
      savingsPct,
      cachedPrefixTokens,
      cachedPrefixRatio,
      summaryActive: !!packedSummary,
      factsCount: Array.isArray(activeFacts) ? activeFacts.length : 0,
      blocks: {
        staticSystemTokens,
        summaryTokens,
        ragTokens: ragSelection.usedTokens,
        memoryTokens: memSelection.usedTokens,
        recentHistoryTokens,
        userMessageTokens: userBaseTokens
      },
      includedRagCount: ragSelection.included.length,
      droppedRagCount: ragSelection.dropped.length,
      includedMemoryCount: memSelection.included.length,
      droppedMemoryCount: memSelection.dropped.length,
      includedRecentCount: keptRecent.length,
      droppedRecentCount,
      ragTraces,
      memoryTraces,
      gate: gate || null
    }
  };
}

module.exports = {
  DEFAULT_CONTEXT_BUDGET,
  STATIC_CHAT_SYSTEM_PROMPT,
  STATIC_RAG_SYSTEM_PROMPT,
  estimateTokens,
  packContext
};
