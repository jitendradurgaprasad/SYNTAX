const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pdfParse = require('pdf-parse');

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.txt', '.md', '.markdown', '.js', '.jsx', '.ts', '.tsx', '.py', '.json',
  '.html', '.htm', '.css', '.scss', '.cs', '.java', '.c', '.cpp', '.h',
  '.hpp', '.go', '.rs', '.rb', '.php', '.sql', '.yaml', '.yml', '.xml',
  '.csv', '.log', '.env', '.sh', '.ps1', '.bat'
]);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'venv', '__pycache__']);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function buildLexicalStats(text) {
  const tokens = tokenize(text);
  const tfCounts = {};
  for (const t of tokens) {
    tfCounts[t] = (tfCounts[t] || 0) + 1;
  }
  const tokenCount = tokens.length || 1;
  const tf = {};
  for (const k of Object.keys(tfCounts)) {
    tf[k] = tfCounts[k] / tokenCount;
  }
  return { tf, tfCounts, tokenCount };
}

function buildTermFreq(text) {
  return buildLexicalStats(text).tf;
}

function getItemTermCount(item, term) {
  if (item.tfCounts && typeof item.tfCounts[term] === 'number') {
    return item.tfCounts[term];
  }
  const len = item.tokenCount || Math.max(1, Object.keys(item.tf || {}).length * 2);
  return (item.tf?.[term] || 0) * len;
}

function getItemLength(item) {
  if (typeof item.tokenCount === 'number' && item.tokenCount > 0) {
    return item.tokenCount;
  }
  if (item.text) {
    return Math.max(1, tokenize(item.text).length);
  }
  return Math.max(1, Object.keys(item.tf || {}).length * 2);
}

/**
 * Precompute Okapi BM25 corpus statistics (IDF + average document length).
 */
function computeBm25Stats(items) {
  const N = items.length || 1;
  const df = {};
  let totalLen = 0;

  for (const item of items) {
    totalLen += getItemLength(item);
    const terms = Object.keys(item.tfCounts || item.tf || {});
    for (const term of terms) {
      df[term] = (df[term] || 0) + 1;
    }
  }

  const idf = {};
  for (const [term, count] of Object.entries(df)) {
    idf[term] = Math.log(1 + (N - count + 0.5) / (count + 0.5));
  }

  return {
    N,
    avgdl: totalLen / N || 1,
    idf
  };
}

function scoreBm25Item(queryTokens, item, stats, k1 = 1.5, b = 0.75) {
  if (!Array.isArray(queryTokens) || queryTokens.length === 0) return 0;
  const dl = getItemLength(item);
  const seen = new Set();
  let raw = 0;

  for (const term of queryTokens) {
    if (seen.has(term)) continue;
    seen.add(term);

    const idf = stats.idf[term];
    if (!idf) continue;

    const freq = getItemTermCount(item, term);
    if (freq <= 0) continue;

    const denom = freq + k1 * (1 - b + b * (dl / stats.avgdl));
    raw += idf * ((freq * (k1 + 1)) / (denom || 1));
  }

  // Smooth saturation to [0, 1) so strong exact matches rank high without inflating weak coincidences
  return raw > 0 ? raw / (raw + 2.0) : 0;
}

function extractIdentifierTokens(queryText) {
  return tokenize(queryText).filter((t) => /\d/.test(t) && t.length >= 4);
}

/**
 * Rank items using Okapi BM25 + dense Vector cosine similarity + exact ID boost + optional recency boost.
 */
function rankHybridItems(items, queryText, queryEmbedding = null, { recencyBoost = 0 } = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const queryTokens = tokenize(queryText);
  const idTokens = extractIdentifierTokens(queryText);
  const bm25Stats = computeBm25Stats(items);

  let minTs = Infinity;
  let maxTs = -Infinity;
  if (recencyBoost > 0) {
    for (let i = 0; i < items.length; i++) {
      const marker = typeof items[i].turnIndex === 'number' ? items[i].turnIndex : (items[i].timestamp || i);
      if (marker < minTs) minTs = marker;
      if (marker > maxTs) maxTs = marker;
    }
  }
  const span = maxTs > minTs ? maxTs - minTs : 0;

  const scored = items.map((item, idx) => {
    const bm25Score = scoreBm25Item(queryTokens, item, bm25Stats);
    const vectorScore =
      queryEmbedding && Array.isArray(item.embedding)
        ? Math.max(0, cosineDense(queryEmbedding, item.embedding))
        : 0;

    let idMatchCount = 0;
    let idMatchBonus = 0;
    if (idTokens.length > 0) {
      const lowerText = (item.text || '').toLowerCase();
      for (const idTok of idTokens) {
        if (getItemTermCount(item, idTok) > 0 || lowerText.includes(idTok)) {
          idMatchCount += 1;
        }
      }
      if (idMatchCount > 0) {
        idMatchBonus = 0.65 * (idMatchCount / idTokens.length);
      }
    }

    const hasVec = !!(queryEmbedding && Array.isArray(item.embedding));
    const relevance = (hasVec ? 0.62 * vectorScore + 0.38 * bm25Score : bm25Score) + idMatchBonus;

    let recencyScore = 0;
    if (recencyBoost > 0 && span > 0) {
      const marker = typeof item.turnIndex === 'number' ? item.turnIndex : (item.timestamp || idx);
      recencyScore = (marker - minTs) / span;
    }

    // Apply recency boost only to relevant matches so newer decisions override older ones
    // without surfacing unrelated recent turns.
    const score = relevance > 0.02 ? relevance * (1 + recencyBoost * recencyScore) : 0;

    return {
      item,
      score,
      bm25Score,
      vectorScore,
      recencyScore,
      idMatchCount
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function cosineDense(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function cosineSparse(tfA, tfB, idfMap) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [term, wA] of Object.entries(tfA)) {
    const idf = idfMap[term] || 1;
    const vA = wA * idf;
    na += vA * vA;
    if (tfB[term]) {
      const vB = tfB[term] * idf;
      dot += vA * vB;
    }
  }
  for (const [term, wB] of Object.entries(tfB)) {
    const idf = idfMap[term] || 1;
    const vB = wB * idf;
    nb += vB * vB;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function chunkText(text, maxChars = 850, overlap = 140) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + maxChars, clean.length);
    if (end < clean.length) {
      const nl = clean.lastIndexOf('\n', end);
      const sp = clean.lastIndexOf(' ', end);
      if (nl > start + maxChars * 0.5) end = nl;
      else if (sp > start + maxChars * 0.5) end = sp;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

function computeIdfMap(items) {
  const N = items.length || 1;
  const df = {};
  for (const ch of items) {
    for (const term of Object.keys(ch.tf || {})) {
      df[term] = (df[term] || 0) + 1;
    }
  }
  const idf = {};
  for (const [term, count] of Object.entries(df)) {
    idf[term] = Math.log((N + 1) / (count + 1)) + 1;
  }
  return idf;
}

async function tryGeminiEmbed(store, fetchImpl, text) {
  const geminiKey = (store?.getRawApiKeys() || []).find(
    (k) => k.enabled !== false && k.provider === 'gemini' && k.key
  );
  if (!geminiKey) return null;

  const models = ['gemini-embedding-001', 'text-embedding-004'];
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${encodeURIComponent(geminiKey.key)}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `models/${model}`,
          content: { parts: [{ text: String(text).slice(0, 4000) }] }
        })
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data?.embedding?.values) && data.embedding.values.length > 0) {
        return data.embedding.values;
      }
    } catch {
      // Fall back cleanly to local TF-IDF
    }
  }
  return null;
}

const MAX_EMBED_CHUNKS = 120;

function renderPdfPageItems(items = []) {
  const rowsMap = new Map();
  for (const item of items) {
    const str = String(item?.str || '').trim();
    if (!str || !Array.isArray(item.transform)) continue;
    const x = item.transform[4] || 0;
    const y = Math.round((item.transform[5] || 0) / 2) * 2;
    const width = typeof item.width === 'number' ? item.width : 0;
    if (!rowsMap.has(y)) rowsMap.set(y, []);
    rowsMap.get(y).push({ x, width, str });
  }

  const ys = [...rowsMap.keys()].sort((a, b) => b - a);
  const lines = [];
  for (const y of ys) {
    const cells = rowsMap.get(y).sort((a, b) => a.x - b.x);
    let line = '';
    let prevEnd = null;
    let prevX = null;

    for (const c of cells) {
      if (prevX !== null) {
        const gap = prevEnd !== null && prevEnd > prevX ? c.x - prevEnd : c.x - prevX;
        if (gap > 10) {
          line += ' | ';
        } else if (gap > 1.5) {
          line += ' ';
        }
      }
      line += c.str;
      prevX = c.x;
      prevEnd = c.width > 0 ? c.x + c.width : null;
    }
    if (line.trim()) lines.push(line.trim());
  }
  return lines;
}

/**
 * Extract PDF pages ordered visually (top-to-bottom, left-to-right) with clean
 * column delimiters so tabular records are never concatenated together.
 */
async function extractPdfPagesWithLayout(buffer) {
  const pages = [];
  await pdfParse(buffer, {
    pagerender: async (pageData) => {
      const tc = await pageData.getTextContent({ normalizeWhitespace: false });
      const lines = renderPdfPageItems(tc?.items || []);
      pages.push({ pageNumber: pages.length + 1, lines });
      return lines.join('\n');
    }
  });
  return pages;
}

function isPageFooterLine(line) {
  return /^\d+\s*\/\s*\d+$/.test(line) || /^page\s+\d+(?:\s+of\s+\d+)?$/i.test(line);
}

function isSectionHeaderLine(line) {
  return /\b(?:course\s*code|course\s*title|subject\s*(?:code|name|title)?|module|chapter|section)\b/i.test(line);
}

function isTabularDataRow(line) {
  return /^\d+\s*\|/.test(line) || /^\d+\s+[A-Z0-9]{5,}/.test(line);
}

/**
 * Split structured PDF pages into self-contained chunks, propagating section/course
 * headers across continuation pages and repeating column headers in every chunk.
 */
function chunkStructuredPages(pages = [], maxChars = 1150) {
  const chunks = [];
  let activeSectionHeader = '';
  let activeColumnHeader = '';

  for (const page of pages) {
    const cleanLines = (page.lines || []).filter((l) => l && !isPageFooterLine(l));
    if (cleanLines.length === 0) continue;

    // Scan lines before the first tabular data row for section & column headers
    const firstDataIdx = cleanLines.findIndex(isTabularDataRow);
    const topEnd = firstDataIdx === -1 ? Math.min(8, cleanLines.length) : firstDataIdx;
    const headerLines = cleanLines.slice(0, topEnd);
    const bodyLines = firstDataIdx === -1 ? cleanLines : cleanLines.slice(firstDataIdx);

    const sectionParts = headerLines.filter(isSectionHeaderLine);
    if (sectionParts.length > 0) {
      activeSectionHeader = sectionParts.join(' | ');
    }

    const colParts = headerLines.filter((l) => !isSectionHeaderLine(l) && /\|/.test(l));
    if (colParts.length > 0) {
      activeColumnHeader = colParts.join(' | ');
    }

    const prefixLines = [];
    const pageTag = activeSectionHeader
      ? `[Page ${page.pageNumber} | ${activeSectionHeader}]`
      : `[Page ${page.pageNumber}]`;
    prefixLines.push(pageTag);
    if (activeColumnHeader && firstDataIdx !== -1) {
      prefixLines.push(`Columns: ${activeColumnHeader}`);
    }
    const prefix = prefixLines.join('\n');

    // Group body lines into chunks under maxChars, keeping every chunk prefixed
    let currentLines = [];
    let currentLen = prefix.length + 1;

    for (const line of bodyLines) {
      const addLen = line.length + 1;
      if (currentLines.length > 0 && currentLen + addLen > maxChars) {
        chunks.push(`${prefix}\n${currentLines.join('\n')}`);
        currentLines = [];
        currentLen = prefix.length + 1;
      }
      currentLines.push(line);
      currentLen += addLen;
    }

    if (currentLines.length > 0) {
      chunks.push(`${prefix}\n${currentLines.join('\n')}`);
    }
  }

  return chunks;
}

class RagEngine {
  constructor(indexFilePath, store, fetchImpl = globalThis.fetch) {
    this.indexFilePath = indexFilePath;
    this.store = store;
    this.fetch = fetchImpl;
    this.index = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.indexFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexFilePath, 'utf8'));
        return {
          docs: Array.isArray(parsed.docs) ? parsed.docs : [],
          chunks: Array.isArray(parsed.chunks) ? parsed.chunks : []
        };
      }
    } catch (err) {
      console.error('Failed to load RAG index:', err);
    }
    return { docs: [], chunks: [] };
  }

  _save() {
    try {
      const dir = path.dirname(this.indexFilePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = this.indexFilePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.index), 'utf8');
      fs.renameSync(tmp, this.indexFilePath);
    } catch (err) {
      console.error('Failed to save RAG index:', err);
    }
  }

  getStats() {
    return {
      docCount: this.index.docs.length,
      chunkCount: this.index.chunks.length,
      docs: this.index.docs.map((d) => ({ ...d }))
    };
  }

  hasChunks() {
    return this.index.chunks.length > 0;
  }

  async _tryGeminiEmbed(text) {
    return tryGeminiEmbed(this.store, this.fetch, text);
  }

  async _buildChunkRecords(docId, name, rawChunks) {
    let usedEmbeddings = false;
    const newChunks = [];
    for (let i = 0; i < rawChunks.length; i++) {
      const text = rawChunks[i];
      const embedding = i < MAX_EMBED_CHUNKS ? await this._tryGeminiEmbed(text) : null;
      if (embedding) usedEmbeddings = true;
      const lexical = buildLexicalStats(text);
      newChunks.push({
        id: crypto.randomUUID(),
        docId,
        docName: name,
        chunkIndex: i,
        text,
        tf: lexical.tf,
        tfCounts: lexical.tfCounts,
        tokenCount: lexical.tokenCount,
        embedding
      });
    }
    return { newChunks, usedEmbeddings };
  }

  async addStructuredChunks({ name, sourcePath = '', rawChunks = [], charCount = 0 }) {
    if (!Array.isArray(rawChunks) || rawChunks.length === 0) {
      throw new Error('Document content is empty.');
    }
    if (sourcePath) {
      const existing = this.index.docs.find((d) => d.sourcePath === sourcePath);
      if (existing) this.deleteDocument(existing.id);
    }

    const docId = crypto.randomUUID();
    const { newChunks, usedEmbeddings } = await this._buildChunkRecords(docId, name, rawChunks);
    const totalChars = charCount || rawChunks.reduce((sum, c) => sum + c.length, 0);

    const docEntry = {
      id: docId,
      name,
      sourcePath,
      chunkCount: newChunks.length,
      charCount: totalChars,
      mode: usedEmbeddings ? 'hybrid-embedding' : 'local-tfidf',
      ragVersion: 2,
      createdAt: Date.now()
    };

    this.index.docs.unshift(docEntry);
    this.index.chunks.push(...newChunks);
    this._save();
    return docEntry;
  }

  async addTextDocument({ name, sourcePath = '', content }) {
    const clean = String(content || '').trim();
    if (!clean) throw new Error('Document content is empty.');
    const rawChunks = chunkText(clean);
    return this.addStructuredChunks({
      name,
      sourcePath,
      rawChunks,
      charCount: clean.length
    });
  }

  async indexFilePaths(filePaths) {
    const added = [];
    for (const fp of filePaths) {
      try {
        const stat = fs.statSync(fp);
        if (stat.isFile() && stat.size <= 20 * 1024 * 1024) {
          const ext = path.extname(fp).toLowerCase();
          if (ext === '.pdf') {
            const buffer = fs.readFileSync(fp);
            const pages = await extractPdfPagesWithLayout(buffer);
            const structuredChunks = chunkStructuredPages(pages);
            if (structuredChunks.length > 0) {
              const totalChars = pages.reduce((s, p) => s + p.lines.join('\n').length, 0);
              const doc = await this.addStructuredChunks({
                name: path.basename(fp),
                sourcePath: fp,
                rawChunks: structuredChunks,
                charCount: totalChars
              });
              added.push(doc);
              continue;
            }
            const parsed = await pdfParse(buffer);
            const fallbackText = parsed?.text || '';
            if (!fallbackText.trim()) continue;
            const doc = await this.addTextDocument({
              name: path.basename(fp),
              sourcePath: fp,
              content: fallbackText
            });
            added.push(doc);
          } else {
            const content = fs.readFileSync(fp, 'utf8');
            if (!content.trim()) continue;
            const doc = await this.addTextDocument({
              name: path.basename(fp),
              sourcePath: fp,
              content
            });
            added.push(doc);
          }
        }
      } catch (err) {
        console.error('Failed to index file:', fp, err);
      }
    }
    return added;
  }

  async indexFolder(folderPath, maxFiles = 60) {
    const collected = [];
    const walk = (dir) => {
      if (collected.length >= maxFiles) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (collected.length >= maxFiles) break;
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) {
            walk(path.join(dir, entry.name));
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (ALLOWED_EXTENSIONS.has(ext)) {
            collected.push(path.join(dir, entry.name));
          }
        }
      }
    };
    walk(folderPath);
    return this.indexFilePaths(collected);
  }

  deleteDocument(docId) {
    this.index.docs = this.index.docs.filter((d) => d.id !== docId);
    this.index.chunks = this.index.chunks.filter((c) => c.docId !== docId);
    this._save();
  }

  clearAll() {
    this.index = { docs: [], chunks: [] };
    this._save();
  }

  _computeIdfMap() {
    return computeIdfMap(this.index.chunks);
  }

  async search(queries, topK = 5) {
    if (this.index.chunks.length === 0) return [];
    const queryList = Array.isArray(queries) ? queries : [queries];
    const combinedQuery = queryList.filter(Boolean).join(' ');
    const anyHasEmbedding = this.index.chunks.some((c) => Array.isArray(c.embedding));
    const queryEmbedding = anyHasEmbedding ? await this._tryGeminiEmbed(combinedQuery) : null;

    const ranked = rankHybridItems(this.index.chunks, combinedQuery, queryEmbedding, { recencyBoost: 0 });
    const hasExactIdHits = ranked.some((r) => r.idMatchCount > 0);
    const filtered = hasExactIdHits
      ? ranked.filter((r) => r.idMatchCount > 0)
      : ranked.filter((r) => r.score > 0.02);

    return filtered
      .slice(0, topK)
      .map((r) => ({
        id: r.item.id,
        docId: r.item.docId,
        docName: r.item.docName,
        chunkIndex: r.item.chunkIndex,
        text: r.item.text,
        score: r.score,
        bm25Score: r.bm25Score,
        vectorScore: r.vectorScore
      }));
  }
}

module.exports = {
  RagEngine,
  chunkText,
  chunkStructuredPages,
  extractPdfPagesWithLayout,
  renderPdfPageItems,
  tokenize,
  buildLexicalStats,
  buildTermFreq,
  cosineDense,
  cosineSparse,
  computeIdfMap,
  computeBm25Stats,
  scoreBm25Item,
  rankHybridItems,
  tryGeminiEmbed
};
