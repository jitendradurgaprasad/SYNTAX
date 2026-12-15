const ACK_PHRASE =
  '(?:hi+|hello+|hey+|yo|sup|good\\s+(?:morning|afternoon|evening|night)|thanks?(?:\\s+you)?(?:\\s+(?:so|very)\\s+much)?|ty|thx|ok(?:ay)?|got\\s+it|sounds?\\s+good|cool|nice|great|awesome|perfect|yes(?:\\s+(?:please|do\\s+that|sure|go\\s+ahead))?|no(?:\\s+thanks?)?|nope|sure|alright|bye+|goodbye|see\\s+ya)';

const GREETING_OR_ACK_RE = new RegExp(`^${ACK_PHRASE}(?:[\\s,!.]*${ACK_PHRASE})*[!.,?\\s]*$`, 'i');

const IMMEDIATE_FOLLOWUP_RE =
  /^(?:(?:can\s+you\s+|please\s+)?(?:make\s+(?:that|it|this)\s+(?:shorter|longer|simpler|cleaner|clearer|faster|concise|brief|more\s+\w+)|shorten\s+(?:that|it|this)|simplify\s+(?:that|it|this)|expand\s+(?:on\s+)?(?:that|it|this)|elaborate(?:\s+on\s+(?:that|it|this))?|continue|go\s+on|keep\s+going|next|try\s+again|regenerate|do\s+that|rewrite\s+(?:that|it|this)|rephrase\s+(?:that|it|this)|format\s+(?:that|it|this)(?:\s+as\s+\w+)?|convert\s+(?:that|it|this)\s+to\s+\w+|explain\s+(?:that|this|it|line\s+\d+|step\s+\d+|the\s+(?:first|second|third|last)\s+\w+)|fix\s+(?:that|this|it|the\s+bug\s+in\s+step\s+\d+)|what\s+does\s+that\s+mean))[?!.,\s]*$/i;

const EXPLICIT_RETRIEVAL_CUE_RE =
  /\b(?:remember|earlier|before|previously|last\s+time|earlier\s+in\s+(?:this\s+)?chat|what\s+did\s+i\s+(?:say|tell|mention)|we\s+(?:decided|agreed|chose)|pdf|document|file|folder|doc|notes?|knowledge\s+base|marks|score|result|subject|annexure|source|citation)\b/i;

const CHAT_MEMORY_ONLY_CUE_RE =
  /\b(?:remember|what\s+did\s+i\s+(?:say|tell|mention)|earlier\s+in\s+(?:this\s+)?chat|we\s+(?:decided|agreed|chose)|previous\s+turn)\b/i;

const EXACT_ID_RE =
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{5,}\b/;

const CODE_SYMBOL_RE =
  /\b[a-z]+(?:[A-Z][a-z0-9]+)+\b|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b|\b[a-z0-9]+(?:_[a-z0-9]+)+\b/;

/**
 * Fast local classifier (<1ms) deciding whether a user turn needs document RAG,
 * archived chat memory, query expansion, or can safely skip retrieval altogether.
 */
function evaluateRetrievalGate({
  message = '',
  recentHistory = [],
  hasDocs = false,
  hasMemory = false
} = {}) {
  const t0 = Date.now();
  const clean = String(message || '').trim();
  const finish = (payload) => ({
    ...payload,
    latencyMs: Math.max(0, Date.now() - t0)
  });

  if (!clean || (!hasDocs && !hasMemory)) {
    return finish({
      decision: 'skip',
      shouldSearchDocs: false,
      shouldSearchMemory: false,
      shouldExpandQuery: false,
      reason: !clean ? 'empty_query' : 'no_indexed_sources'
    });
  }

  const hasExactId = EXACT_ID_RE.test(clean);
  const hasCodeSymbol = CODE_SYMBOL_RE.test(clean);
  const hasRetrievalCue = EXPLICIT_RETRIEVAL_CUE_RE.test(clean);
  const wordCount = clean.split(/\s+/).filter(Boolean).length;

  // 1. Skip greetings, acknowledgements, and conversational filler
  if (!hasExactId && !hasCodeSymbol && wordCount <= 6 && GREETING_OR_ACK_RE.test(clean)) {
    return finish({
      decision: 'skip',
      shouldSearchDocs: false,
      shouldSearchMemory: false,
      shouldExpandQuery: false,
      reason: 'greeting_or_acknowledgement'
    });
  }

  // 2. Skip immediate deictic follow-ups referring to the active sliding window
  const hasRecentContext = Array.isArray(recentHistory) && recentHistory.length >= 1;
  if (
    hasRecentContext &&
    !hasExactId &&
    !hasCodeSymbol &&
    !hasRetrievalCue &&
    wordCount <= 12 &&
    IMMEDIATE_FOLLOWUP_RE.test(clean)
  ) {
    return finish({
      decision: 'skip',
      shouldSearchDocs: false,
      shouldSearchMemory: false,
      shouldExpandQuery: false,
      reason: 'immediate_followup_in_window'
    });
  }

  // 3. Explicit chat-memory recall without document cues
  const wantsChatMemoryOnly =
    hasMemory &&
    CHAT_MEMORY_ONLY_CUE_RE.test(clean) &&
    !/\b(?:pdf|document|file|folder|doc|knowledge\s+base|annexure|marks|subject)\b/i.test(clean);

  const shouldSearchDocs = hasDocs && !wantsChatMemoryOnly;
  const shouldSearchMemory = hasMemory;

  // Skip LLM keyword expansion when exact IDs/symbols are present or query is very short
  const shouldExpandQuery = shouldSearchDocs && !hasExactId && !hasCodeSymbol && wordCount >= 4;

  const decision =
    shouldSearchDocs && shouldSearchMemory
      ? 'full_rag'
      : shouldSearchDocs
        ? 'docs_only'
        : 'memory_only';

  const reason = hasExactId
    ? 'exact_identifier_lookup'
    : wantsChatMemoryOnly
      ? 'chat_memory_recall'
      : hasCodeSymbol
        ? 'code_symbol_lookup'
        : 'knowledge_query';

  return finish({
    decision,
    shouldSearchDocs,
    shouldSearchMemory,
    shouldExpandQuery,
    reason
  });
}

module.exports = {
  evaluateRetrievalGate,
  GREETING_OR_ACK_RE,
  IMMEDIATE_FOLLOWUP_RE,
  EXPLICIT_RETRIEVAL_CUE_RE
};
