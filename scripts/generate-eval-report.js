const fs = require('fs');
const path = require('path');
const { runHundredTurnEval } = require('../tests/evalHarness');

function buildTokensChartSvg(report) {
  const width = 820;
  const height = 380;
  const padL = 72;
  const padR = 28;
  const padT = 56;
  const padB = 52;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxY = Math.max(...report.perTurn.map((p) => p.naiveTokens), 1000);
  const yTop = Math.ceil(maxY / 5000) * 5000;

  const toX = (turn) => padL + ((turn - 1) / 99) * plotW;
  const toY = (tok) => padT + plotH - (tok / yTop) * plotH;

  const naivePts = report.perTurn.map((p) => `${toX(p.turn).toFixed(1)},${toY(p.naiveTokens).toFixed(1)}`).join(' ');
  const hybridPts = report.perTurn.map((p) => `${toX(p.turn).toFixed(1)},${toY(p.hybridTokens).toFixed(1)}`).join(' ');

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((r) => {
    const val = Math.round(yTop * r);
    const y = toY(val).toFixed(1);
    return `
      <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#334155" stroke-dasharray="3,4" stroke-width="1" />
      <text x="${padL - 10}" y="${Number(y) + 4}" text-anchor="end" fill="#94a3b8" font-size="11" font-family="Segoe UI, sans-serif">${val.toLocaleString()}</text>
    `;
  }).join('');

  const xTicks = [1, 20, 40, 60, 80, 100].map((t) => {
    const x = toX(t).toFixed(1);
    return `
      <text x="${x}" y="${height - padB + 20}" text-anchor="middle" fill="#94a3b8" font-size="11" font-family="Segoe UI, sans-serif">Turn ${t}</text>
    `;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" rx="14" fill="#0b1020" />
  <text x="${padL}" y="28" fill="#f8fafc" font-size="16" font-weight="700" font-family="Segoe UI, sans-serif">100-Turn Input Tokens per Turn: Naive Full-History vs. SYNTAX Hybrid Engine</text>
  <text x="${padL}" y="44" fill="#94a3b8" font-size="12" font-family="Segoe UI, sans-serif">Total Saved: ${report.syntaxEngine.tokensSavedPct}% (${report.syntaxEngine.tokensSavedVsNaive.toLocaleString()} tokens saved across 100 turns)</text>
  ${yTicks}
  ${xTicks}
  <polyline fill="none" stroke="#f97316" stroke-width="2.5" points="${naivePts}" />
  <polyline fill="none" stroke="#38bdf8" stroke-width="2.8" points="${hybridPts}" />
  <rect x="${width - 255}" y="64" width="218" height="52" rx="8" fill="#111827" stroke="#334155" />
  <line x1="${width - 242}" y1="82" x2="${width - 218}" y2="82" stroke="#f97316" stroke-width="3" />
  <text x="${width - 210}" y="86" fill="#e2e8f0" font-size="12" font-family="Segoe UI, sans-serif">Naive Full-History (peak ${report.naiveBaseline.peakTokensPerTurn.toLocaleString()})</text>
  <line x1="${width - 242}" y1="102" x2="${width - 218}" y2="102" stroke="#38bdf8" stroke-width="3" />
  <text x="${width - 210}" y="106" fill="#e2e8f0" font-size="12" font-family="Segoe UI, sans-serif">SYNTAX Hybrid (peak ${report.syntaxEngine.peakTokensPerTurn.toLocaleString()})</text>
</svg>`;
}

function buildSummaryCardSvg(report) {
  const s = report.syntaxEngine;
  const cards = [
    { label: 'TOKENS SAVED', value: `${s.tokensSavedPct}%`, sub: `${s.avgTokensPerTurn} avg vs ${report.naiveBaseline.avgUncappedTokensPerTurn} naive`, color: '#38bdf8' },
    { label: 'RECALL & OVERRIDES', value: `${s.recallAccuracyPct}%`, sub: `${s.probesPassed}/${s.probesTotal} probes • ${s.overrideAccuracyPct}% overrides`, color: '#22c55e' },
    { label: 'CACHEABLE PREFIX', value: `${s.avgCachedPrefixPct}%`, sub: 'Static + batched summary prefix', color: '#a855f7' },
    { label: 'RETRIEVAL GATE SKIP', value: `${s.gateSkipRatePct}%`, sub: `${s.gateSkips} turns skipped (<1ms, p95 ${s.p95ContextMs}ms)`, color: '#f59e0b' }
  ];

  const cardSvgs = cards.map((c, idx) => {
    const x = 20 + idx * 198;
    return `
      <rect x="${x}" y="58" width="184" height="96" rx="10" fill="#111827" stroke="#1e293b" />
      <text x="${x + 14}" y="82" fill="#94a3b8" font-size="10" font-weight="700" letter-spacing="0.8" font-family="Segoe UI, sans-serif">${c.label}</text>
      <text x="${x + 14}" y="114" fill="${c.color}" font-size="26" font-weight="800" font-family="Segoe UI, sans-serif">${c.value}</text>
      <text x="${x + 14}" y="138" fill="#cbd5e1" font-size="11" font-family="Segoe UI, sans-serif">${c.sub}</text>
    `;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="820" height="176" viewBox="0 0 820 176">
  <rect width="820" height="176" rx="14" fill="#0b1020" />
  <text x="20" y="34" fill="#f8fafc" font-size="16" font-weight="700" font-family="Segoe UI, sans-serif">SYNTAX 100-Turn Hybrid Context Engine Benchmark Scorecard</text>
  ${cardSvgs}
</svg>`;
}

async function main() {
  const report = await runHundredTurnEval();
  const outDir = path.join(__dirname, '..', 'docs', 'benchmarks');
  fs.mkdirSync(outDir, { recursive: true });

  fs.writeFileSync(path.join(outDir, 'tokens-per-turn.svg'), buildTokensChartSvg(report), 'utf8');
  fs.writeFileSync(path.join(outDir, 'eval-summary.svg'), buildSummaryCardSvg(report), 'utf8');

  const { perTurn, ...summary } = report;
  fs.writeFileSync(path.join(outDir, 'eval-report.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('Generated benchmark SVGs & JSON in docs/benchmarks/:');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
