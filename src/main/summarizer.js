const DEFAULT_SUMMARY_BATCH_SIZE = 6;

const SUMMARIZER_SYSTEM_PROMPT =
  'You maintain compact, accurate long-term conversation memory for an AI assistant. ' +
  'Merge the previous summary and active facts with the newly archived messages. ' +
  'CRITICAL: If a newer message corrects, updates, or overrides an earlier decision, preference, or configuration (such as database, language, port, library, or requirement), REPLACE the outdated fact with the latest active decision—never keep conflicting old decisions. ' +
  'Return ONLY valid JSON with this exact shape: {"rollingSummary":"...","activeFacts":["fact 1","fact 2"]}. ' +
  'Keep rollingSummary under 140 words and activeFacts to at most 12 concise items.';

/**
 * Return true only when enough newly archived messages have accumulated to
 * trigger a batch summary update (preserving prompt cache between batches).
 */
function shouldRunSummaryBatch({ archivedCount = 0, summarizedCount = 0, batchSize = DEFAULT_SUMMARY_BATCH_SIZE }) {
  return archivedCount - summarizedCount >= batchSize;
}

function parseSummaryResponse(rawText, fallbackSummary = '', fallbackFacts = []) {
  const clean = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/i, '$1')
    .trim();

  const jsonMatch = clean.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const rollingSummary =
        typeof parsed.rollingSummary === 'string' && parsed.rollingSummary.trim()
          ? parsed.rollingSummary.trim()
          : fallbackSummary;
      const activeFacts = Array.isArray(parsed.activeFacts)
        ? parsed.activeFacts
            .map((f) => String(f || '').trim())
            .filter(Boolean)
            .slice(0, 12)
        : fallbackFacts;
      return { rollingSummary, activeFacts };
    } catch {
      // Fall through to plain-text fallback
    }
  }

  if (clean) {
    return {
      rollingSummary: clean.slice(0, 900),
      activeFacts: Array.isArray(fallbackFacts) ? fallbackFacts : []
    };
  }

  return {
    rollingSummary: fallbackSummary,
    activeFacts: Array.isArray(fallbackFacts) ? fallbackFacts : []
  };
}

/**
 * Summarize a newly archived batch of messages into a compact rolling summary
 * and state-override-aware list of active facts.
 */
async function summarizeArchivedBatch({
  router,
  previousSummary = '',
  previousFacts = [],
  batchMessages = [],
  startIndex = 0
}) {
  if (!router || !Array.isArray(batchMessages) || batchMessages.length === 0) {
    return { rollingSummary: previousSummary, activeFacts: previousFacts };
  }

  const formattedBatch = batchMessages
    .map((m, i) => `[Turn ${startIndex + i + 1} | ${m.role === 'assistant' ? 'assistant' : 'user'}]: ${String(m.content || '').trim()}`)
    .join('\n');

  const previousFactsBlock =
    Array.isArray(previousFacts) && previousFacts.length > 0
      ? previousFacts.map((f) => `- ${f}`).join('\n')
      : '(none)';

  const userPrompt =
    `PREVIOUS ROLLING SUMMARY:\n${previousSummary || '(none)'}\n\n` +
    `PREVIOUS ACTIVE FACTS:\n${previousFactsBlock}\n\n` +
    `NEWLY ARCHIVED MESSAGES (chronological, newer overrides older):\n${formattedBatch}`;

  const res = await router.complete({
    systemPrompt: SUMMARIZER_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt }],
    temperature: 0.1,
    preferProviders: ['groq']
  });

  return parseSummaryResponse(res?.text, previousSummary, previousFacts);
}

module.exports = {
  DEFAULT_SUMMARY_BATCH_SIZE,
  SUMMARIZER_SYSTEM_PROMPT,
  shouldRunSummaryBatch,
  parseSummaryResponse,
  summarizeArchivedBatch
};
