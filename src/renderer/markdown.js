function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const LATEX_SYMBOLS = {
  times: '×',
  cdot: '·',
  ast: '∗',
  div: '÷',
  pm: '±',
  mp: '∓',
  approx: '≈',
  simeq: '≃',
  equiv: '≡',
  neq: '≠',
  ne: '≠',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  ll: '≪',
  gg: '≫',
  rightarrow: '→',
  to: '→',
  leftarrow: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  implies: '⇒',
  iff: '⇔',
  sum: '∑',
  prod: '∏',
  int: '∫',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  forall: '∀',
  exists: '∃',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  subseteq: '⊆',
  cup: '∪',
  cap: '∩',
  land: '∧',
  lor: '∨',
  neg: '¬',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Sigma: 'Σ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  dots: '…',
  cdots: '⋯',
  ldots: '…',
  quad: ' ',
  qquad: '  ',
  ',': '',
  ';': ' ',
  ':': ' ',
  '!': ''
};

function readBracedGroup(src, startIdx) {
  if (src[startIdx] !== '{') return null;
  let depth = 0;
  let i = startIdx;
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          content: src.slice(startIdx + 1, i),
          nextIndex: i + 1
        };
      }
    }
    i += 1;
  }
  return null;
}

function replaceBracedCommand(src, commandRegex, formatter) {
  let result = '';
  let i = 0;
  while (i < src.length) {
    const slice = src.slice(i);
    const match = slice.match(commandRegex);
    if (!match || match.index === undefined) {
      result += slice;
      break;
    }
    result += slice.slice(0, match.index);
    const afterCmd = i + match.index + match[0].length;
    const first = readBracedGroup(src, afterCmd);
    if (!first) {
      result += match[0];
      i = afterCmd;
      continue;
    }
    const second = formatter.arity === 2 ? readBracedGroup(src, first.nextIndex) : null;
    if (formatter.arity === 2 && !second) {
      result += match[0] + '{' + first.content + '}';
      i = first.nextIndex;
      continue;
    }
    result += formatter.render(first.content, second ? second.content : '');
    i = second ? second.nextIndex : first.nextIndex;
  }
  return result;
}

/**
 * Convert raw LaTeX expressions into clean, human-readable HTML without raw TeX noise.
 */
function formatMathToHtml(rawLatex) {
  let expr = String(rawLatex || '').trim();
  if (!expr) return '';

  // Normalize comma thousands separator {,} -> , and escaped percent/symbols
  expr = expr.replace(/\{,\}/g, ',').replace(/\\%/g, '%').replace(/\\&/g, '&').replace(/\\#/g, '#').replace(/\\_/g, '_');

  // Remove sizing directives like \left, \right, \displaystyle
  expr = expr.replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)\b\s*/g, '');
  expr = expr.replace(/\\(?:left|right)\s*([()[\]|.])/g, (_, d) => (d === '.' ? '' : d));

  // Replace \frac{a}{b} / \dfrac{a}{b} with visual fractions
  const fracTokens = [];
  expr = replaceBracedCommand(expr, /\\d?frac\s*/, {
    arity: 2,
    render: (num, den) => {
      const idx = fracTokens.length;
      fracTokens.push(
        `<span class="md-frac"><span class="md-frac-num">${formatMathToHtml(num)}</span><span class="md-frac-den">${formatMathToHtml(den)}</span></span>`
      );
      return `%%MFRAC:${idx}%%`;
    }
  });

  // Replace \sqrt{x}
  expr = replaceBracedCommand(expr, /\\sqrt\s*/, {
    arity: 1,
    render: (inner) => `√(${formatMathTextOnly(inner)})`
  });

  // Unwrap \text{...}, \mathrm{...}, \textbf{...}, \mathbf{...}, \operatorname{...}, \textit{...}
  for (let pass = 0; pass < 3; pass++) {
    const next = replaceBracedCommand(
      expr,
      /\\(?:text|mathrm|textbf|mathbf|mathit|textit|operatorname|mbox|mathsf|texttt)\s*/,
      {
        arity: 1,
        render: (inner) => inner
      }
    );
    if (next === expr) break;
    expr = next;
  }

  // Replace standard LaTeX operator & Greek commands
  expr = expr.replace(/\\([A-Za-z]+|[,;!:])/g, (full, cmd) => {
    if (Object.prototype.hasOwnProperty.call(LATEX_SYMBOLS, cmd)) {
      return LATEX_SYMBOLS[cmd];
    }
    return cmd;
  });

  // Remove remaining LaTeX grouping braces
  expr = expr.replace(/[{}]/g, '');

  // Escape HTML before wrapping superscripts/subscripts & restoring fraction tokens
  let safe = escapeHtml(expr);

  // Convert ^{exp} / ^x and _{sub} / _x inside math
  safe = safe
    .replace(/\^\(([^)]+)\)/g, '<sup>$1</sup>')
    .replace(/\^([A-Za-z0-9+-]+)/g, '<sup>$1</sup>')
    .replace(/_\(([^)]+)\)/g, '<sub>$1</sub>')
    .replace(/_([A-Za-z0-9]+)/g, '<sub>$1</sub>');

  // Tidy spaces around operators
  safe = safe
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();

  safe = safe.replace(/%%MFRAC:(\d+)%%/g, (_, idx) => fracTokens[Number(idx)] || '');
  return safe;
}

function formatMathTextOnly(rawLatex) {
  return formatMathToHtml(rawLatex).replace(/<[^>]+>/g, '');
}

/**
 * Clean up stray un-delimited LaTeX commands in plain text (outside code blocks),
 * e.g. "\text{Samples processed} = ... \times ..." produced without delimiters.
 */
function normalizeInlineLatex(text) {
  let s = String(text || '');
  // Convert inline \( ... \) into placeholders first
  const mathPlaceholders = [];
  const stashMath = (raw) => {
    const idx = mathPlaceholders.length;
    mathPlaceholders.push(`<span class="md-math-inline">${formatMathToHtml(raw)}</span>`);
    return `@@INLINEMATH_${idx}@@`;
  };

  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (_, inner) => stashMath(inner));

  // Single $...$ math (avoid grabbing currency like "$50 and $100")
  s = s.replace(/\$([^\s$][^$\n]*?[^\s$]|[^\s$0-9])\$/g, (full, inner) => {
    const looksLikeMath = /[\\=+\-*/^_×÷<>]|^[A-Za-z][A-Za-z0-9]*$/.test(inner) || /\d\s*[×x*/+-]\s*\d/.test(inner);
    if (!looksLikeMath) return full;
    return stashMath(inner);
  });

  // Un-delimited TeX like \text{...} or \frac{...}{...} or \times left bare in prose/quotes
  if (/\\(?:text|mathrm|textbf|frac|dfrac|times|cdot|div|approx|neq|leq|geq|rightarrow|Rightarrow|sum|sqrt)\b|\{,\}/.test(s)) {
    const hadEqualsOrOp = /[=×+\-*/]|\\(?:times|cdot|frac|dfrac|approx|neq|leq|geq|rightarrow|Rightarrow)\b/.test(s);
    const cleanedHtml = formatMathToHtml(s);
    return {
      text: null,
      rawHtml: hadEqualsOrOp ? `<span class="md-math-inline">${cleanedHtml}</span>` : cleanedHtml,
      mathPlaceholders
    };
  }

  return { text: s, rawHtml: null, mathPlaceholders };
}

function formatInlineMd(rawLine) {
  const inlineCodeTokens = [];
  let work = String(rawLine || '').replace(/`([^`]+)`/g, (_, code) => {
    const idx = inlineCodeTokens.length;
    inlineCodeTokens.push(`<code class="md-inline">${escapeHtml(code)}</code>`);
    return `@@INLINECODE_${idx}@@`;
  });

  const norm = normalizeInlineLatex(work);
  if (norm.rawHtml !== null) {
    let out = norm.rawHtml.replace(/@@INLINEMATH_(\d+)@@/g, (_, i) => norm.mathPlaceholders[Number(i)] || '');
    out = out.replace(/@@INLINECODE_(\d+)@@/g, (_, i) => inlineCodeTokens[Number(i)] || '');
    return out;
  }

  let escaped = escapeHtml(norm.text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');

  escaped = escaped.replace(/@@INLINEMATH_(\d+)@@/g, (_, i) => norm.mathPlaceholders[Number(i)] || '');
  escaped = escaped.replace(/@@INLINECODE_(\d+)@@/g, (_, i) => inlineCodeTokens[Number(i)] || '');
  return escaped;
}

function renderMarkdown(rawText) {
  const codeBlocks = [];
  let text = String(rawText || '').replace(/```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: lang || 'code', code: code.replace(/\r?\n$/, '') });
    return `\n@@CODEBLOCK_${idx}@@\n`;
  });

  // Extract \[ ... \] or $$ ... $$ display formulas
  const mathBlocks = [];
  text = text.replace(/\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g, (_, a, b) => {
    const idx = mathBlocks.length;
    mathBlocks.push((a || b || '').trim());
    return `\n@@MATHBLOCK_${idx}@@\n`;
  });

  const lines = text.split(/\r?\n/);
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const codeMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (codeMatch) {
      const blk = codeBlocks[Number(codeMatch[1])];
      const codeLinesHtml = blk.code
        .split(/\r?\n/)
        .map((ln) => `<span class="md-code-line">${escapeHtml(ln) || ' '}</span>`)
        .join('');
      out.push(
        `<div class="md-code-wrap"><div class="md-code-header"><span>${escapeHtml(blk.lang)}</span><button class="md-copy-btn" data-code="${escapeHtml(blk.code)}">Copy</button></div><pre><code>${codeLinesHtml}</code></pre></div>`
      );
      i++;
      continue;
    }

    const mathMatch = trimmed.match(/^@@MATHBLOCK_(\d+)@@$/);
    if (mathMatch) {
      out.push(`<div class="md-math">${formatMathToHtml(mathBlocks[Number(mathMatch[1])])}</div>`);
      i++;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      out.push('<hr />');
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const lvl = headingMatch[1].length;
      out.push(`<h${lvl}>${formatInlineMd(headingMatch[2])}</h${lvl}>`);
      i++;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const cleanedQuote = lines[i]
          .trim()
          .replace(/^>\s?/, '')
          .replace(/\s+>$/, '');
        quoteLines.push(formatInlineMd(cleanedQuote));
        i++;
      }
      out.push(`<blockquote>${quoteLines.join('<br />')}</blockquote>`);
      continue;
    }

    // Markdown table (supports both `| A | B |` and `A | B`)
    const nextTrimmed = i + 1 < lines.length ? lines[i + 1].trim() : '';
    const isTableSep =
      Boolean(nextTrimmed) &&
      nextTrimmed.includes('|') &&
      nextTrimmed.includes('-') &&
      /^[\s|:-]+$/.test(nextTrimmed);
    if (trimmed.includes('|') && isTableSep) {
      const parseRow = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => formatInlineMd(c.trim()));
      const headers = parseRow(trimmed);
      i += 2; // skip header + separator
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      const thHtml = headers.map((h) => `<th>${h}</th>`).join('');
      const trHtml = rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
      out.push(`<table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table>`);
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMd(lines[i].trim().replace(/^[-*•]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMd(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    out.push(`<p>${formatInlineMd(trimmed)}</p>`);
    i++;
  }

  return out.join('');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    escapeHtml,
    formatMathToHtml,
    formatInlineMd,
    renderMarkdown
  };
} else if (typeof window !== 'undefined') {
  window.SyntaxMarkdown = {
    escapeHtml,
    formatMathToHtml,
    formatInlineMd,
    renderMarkdown
  };
}
