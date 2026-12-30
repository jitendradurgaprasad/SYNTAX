const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SyntaxStore, detectProviderFromKey } = require('../src/main/store');
const { AiRouter } = require('../src/main/aiRouter');
const {
  RagEngine,
  chunkText,
  chunkStructuredPages,
  renderPdfPageItems,
  buildLexicalStats,
  rankHybridItems
} = require('../src/main/ragEngine');
const { ChatMemoryEngine, partitionChatHistory } = require('../src/main/chatMemory');
const { packContext, STATIC_CHAT_SYSTEM_PROMPT, STATIC_RAG_SYSTEM_PROMPT } = require('../src/main/contextPacker');
const { summarizeArchivedBatch, shouldRunSummaryBatch, parseSummaryResponse } = require('../src/main/summarizer');
const { evaluateRetrievalGate } = require('../src/main/retrievalGate');
const { getHookPaths, resolveHookLaunchTarget, createHookController } = require('../src/main/hookRunner');
const { isLikelyCode, CODING_LANGUAGES } = require('../src/main/codeUtils');
const { renderMarkdown, formatMathToHtml } = require('../src/renderer/markdown');
const { runHundredTurnEval } = require('./evalHarness');

async function runTests() {
  const tmpFile = path.join(os.tmpdir(), `syntax-test-${Date.now()}.json`);
  try {
    // 1. Provider detection (only Groq and Gemini supported)
    assert.strictEqual(detectProviderFromKey('AIzaSyTest123'), 'gemini');
    assert.strictEqual(detectProviderFromKey('gsk_test123'), 'groq');

    // 2. Store gating, provider restriction & key persistence
    const store = new SyntaxStore(tmpFile);
    assert.strictEqual(store.hasActiveKeys(), false);
    assert.throws(() => store.addApiKey({ label: 'Bad', key: 'sk-test', provider: 'openai' }), /Only Groq or Gemini/);

    const k1 = store.addApiKey({ label: 'Gem 1', key: 'AIzaTestKeyOne' });
    const k2 = store.addApiKey({ label: 'Groq 1', key: 'gsk_TestKeyTwo' });
    assert.strictEqual(store.hasActiveKeys(), true);
    assert.strictEqual(store.getApiKeys().length, 2);

    // 3. Round-robin + automatic failover test
    const calls = [];
    const mockFetch = async (url) => {
      calls.push(url);
      if (url.includes('AIzaTestKeyOne')) {
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: { message: 'Quota exceeded' } })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: 'Fixed syntax output.' } }]
        })
      };
    };

    const router = new AiRouter(store, mockFetch);
    const res = await router.transformText({
      text: 'helo wrld',
      mode: 'low_token_prompt'
    });

    assert.strictEqual(res.text, 'Fixed syntax output.');
    assert.strictEqual(res.usedKey.id, k2.id);
    assert.strictEqual(calls.length, 2);

    // Verify k1 was placed in cooldown and k2 recorded a request
    const updatedK1 = store.getRawApiKeys().find((k) => k.id === k1.id);
    const updatedK2 = store.getRawApiKeys().find((k) => k.id === k2.id);
    assert.strictEqual(updatedK1.status, 'cooldown');
    assert.strictEqual(updatedK2.requestsCount, 1);

    // 4. Chat and Document persistence
    const chat = store.createChat();
    store.appendChatMessage(chat.id, { role: 'user', content: 'Hello SYNTAX' });
    assert.strictEqual(store.getChats()[0].title, 'Hello SYNTAX');

    const doc = store.saveDocument({ title: 'Essay', content: 'Draft text' });
    assert.strictEqual(store.getDocuments()[0].id, doc.id);

    // 5. Coding mode & Groq priority for syntax_fix/coding
    assert.strictEqual(store.getSettings().floatingTabs.length, 3);
    // Reset k1 cooldown so both Gemini (k1) and Groq (k2) are ready
    store.updateApiKey(k1.id, { status: 'active', cooldownUntil: 0 });
    for (let i = 0; i < 3; i++) {
      const codingRes = await router.transformText({
        text: 'for(var i=0;i<arr.length;i++){}',
        mode: 'coding'
      });
      assert.strictEqual(codingRes.usedKey.provider, 'groq');
      const syntaxRes = await router.transformText({
        text: 'helo wrld',
        mode: 'syntax_fix'
      });
      assert.strictEqual(syntaxRes.usedKey.provider, 'groq');
    }

    const customTabs = [{ id: 't1', label: 'My Tab', subtitle: 'Sub', prompt: 'Be concise.' }];
    store.updateSettings({ floatingTabs: customTabs });
    assert.strictEqual(store.getSettings().floatingTabs[0].label, 'My Tab');

    // 6. Local RAG Engine & RAG Agent Chat
    const ragIndexFile = path.join(os.tmpdir(), `syntax-rag-test-${Date.now()}.json`);
    try {
      assert.ok(chunkText('word '.repeat(300), 200, 40).length > 1);
      const rag = new RagEngine(ragIndexFile, store, mockFetch);
      await rag.addTextDocument({
        name: 'architecture.md',
        content: 'SYNTAX uses a native C# Windows hook (syntax-hook.exe) and Electron main process for global selection.'
      });
      assert.strictEqual(rag.getStats().docCount, 1);

      const hits = await rag.search('Windows hook syntax-hook.exe', 3);
      assert.ok(hits.length >= 1);
      assert.strictEqual(hits[0].docName, 'architecture.md');

      const ragReply = await router.ragAgentChat({
        history: [],
        message: 'How does SYNTAX detect selections on Windows?',
        ragEngine: rag
      });
      assert.strictEqual(ragReply.sources.length, 1);
      assert.strictEqual(ragReply.sources[0].docName, 'architecture.md');

      // 7. Real PDF extraction & indexing via pdf-parse
      const samplePdf = path.join(__dirname, '..', 'node_modules', 'pdf-parse', 'test', 'data', '01-valid.pdf');
      const pdfDocs = await rag.indexFilePaths([samplePdf]);
      assert.strictEqual(pdfDocs.length, 1);
      assert.ok(pdfDocs[0].chunkCount >= 1);
      const pdfChunk = rag.index.chunks.find((c) => c.docName === '01-valid.pdf');
      const sampleWords = Object.keys(pdfChunk.tf).slice(0, 3).join(' ');
      const pdfHits = await rag.search(sampleWords, 5);
      assert.ok(pdfHits.some((h) => h.docName === '01-valid.pdf'));
    } finally {
      if (fs.existsSync(ragIndexFile)) fs.unlinkSync(ragIndexFile);
    }

    // 8. Native hook fallback & ENOENT crash resilience
    const { EventEmitter } = require('events');
    const packedPaths = getHookPaths({
      isPackaged: true,
      resourcesPath: 'C:\\Program Files\\SYNTAX\\resources',
      appMainDir: 'C:\\Program Files\\SYNTAX\\resources\\app.asar\\src\\main',
      platform: 'win32'
    });
    assert.strictEqual(
      packedPaths.exePath,
      path.join('C:\\Program Files\\SYNTAX\\resources', 'syntax-hook.exe')
    );
    assert.strictEqual(
      packedPaths.fallbackScriptPath,
      path.join('C:\\Program Files\\SYNTAX\\resources', 'native', 'run-hook.ps1')
    );

    const macPaths = getHookPaths({
      isPackaged: true,
      resourcesPath: '/Applications/SYNTAX.app/Contents/Resources',
      appMainDir: '/Applications/SYNTAX.app/Contents/Resources/app.asar/src/main',
      platform: 'darwin'
    });
    assert.strictEqual(
      macPaths.exePath,
      path.join('/Applications/SYNTAX.app/Contents/Resources', 'syntax-hook-mac')
    );
    assert.strictEqual(
      resolveHookLaunchTarget(macPaths, 4242, { existsSync: () => true }).mode,
      'exe'
    );
    assert.strictEqual(
      resolveHookLaunchTarget(macPaths, 4242, { existsSync: () => false }),
      null
    );

    const exeTarget = resolveHookLaunchTarget(packedPaths, 4242, {
      existsSync: () => true
    });
    assert.strictEqual(exeTarget.mode, 'exe');
    assert.strictEqual(exeTarget.command, packedPaths.exePath);

    // When syntax-hook.exe is missing (e.g. deleted/quarantined by AV), fall back to PowerShell
    const psTarget = resolveHookLaunchTarget(packedPaths, 4242, {
      existsSync: (p) => p !== packedPaths.exePath
    });
    assert.strictEqual(psTarget.mode, 'powershell');
    assert.strictEqual(psTarget.command, 'powershell.exe');
    assert.ok(psTarget.args.includes(packedPaths.fallbackScriptPath));
    assert.ok(psTarget.args.includes(packedPaths.fallbackCsPath));

    // When neither exists, return null cleanly instead of throwing
    assert.strictEqual(
      resolveHookLaunchTarget(packedPaths, 4242, { existsSync: () => false }),
      null
    );

    // When spawning exe emits ENOENT asynchronously, controller catches it and switches to fallback
    const spawnedCommands = [];
    const statusEvents = [];
    const controller = createHookController({
      paths: packedPaths,
      pid: 9999,
      existsSync: () => true,
      spawnFn: (cmd) => {
        spawnedCommands.push(cmd);
        const proc = new EventEmitter();
        proc.stdin = new EventEmitter();
        proc.stdin.write = () => true;
        proc.stdout = new EventEmitter();
        proc.stderr = new EventEmitter();
        proc.kill = () => { proc.killed = true; };
        if (cmd === packedPaths.exePath) {
          process.nextTick(() => {
            const err = new Error(`spawn ${cmd} ENOENT`);
            err.code = 'ENOENT';
            proc.emit('error', err);
          });
        } else {
          process.nextTick(() => {
            proc.stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
          });
        }
        return proc;
      },
      onStatusChange: (s) => statusEvents.push(s)
    });

    assert.strictEqual(controller.start(), true);
    await new Promise((r) => setTimeout(r, 40));
    controller.stop();
    assert.deepStrictEqual(spawnedCommands, [packedPaths.exePath, 'powershell.exe']);
    assert.ok(statusEvents.some((s) => s.active === true && s.mode === 'powershell'));

    // 9. Code detection & convert_language transformation
    assert.strictEqual(isLikelyCode('const sum = (a, b) => a + b;'), true);
    assert.strictEqual(isLikelyCode('def greet(name):\n    print(f"Hello {name}")'), true);
    assert.strictEqual(isLikelyCode('public static void Main(string[] args) { Console.WriteLine("hi"); }'), true);
    assert.strictEqual(isLikelyCode('SELECT id, name FROM users WHERE active = 1;'), true);
    assert.strictEqual(isLikelyCode('<button onClick={() => save()}>Save</button>'), true);
    assert.strictEqual(isLikelyCode('#include <iostream>'), true);

    assert.strictEqual(isLikelyCode('Please fix the grammar in this sentence.'), false);
    assert.strictEqual(isLikelyCode('Write a short essay about the class return policy.'), false);
    assert.strictEqual(isLikelyCode('Summarize the quarterly report in 3 bullet points.'), false);
    assert.strictEqual(isLikelyCode(''), false);

    assert.ok(CODING_LANGUAGES.length >= 15);
    assert.ok(CODING_LANGUAGES.includes('Python') && CODING_LANGUAGES.includes('Rust'));

    // Verify convert_language strips fences, prioritizes Groq, and rejects empty targetLanguage
    let capturedBody = null;
    const fenceRouter = new AiRouter(store, async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '```python\ndef add(a, b):\n    return a + b\n```' } }]
        })
      };
    });
    const converted = await fenceRouter.transformText({
      text: 'function add(a, b) { return a + b; }',
      mode: 'convert_language',
      targetLanguage: 'Python'
    });
    assert.strictEqual(converted.usedKey.provider, 'groq');
    assert.strictEqual(converted.text, 'def add(a, b):\n    return a + b');
    assert.ok(capturedBody.messages[0].content.includes('Python'));

    await assert.rejects(
      () => fenceRouter.transformText({ text: 'x = 1', mode: 'convert_language', targetLanguage: '' }),
      /Target programming language is required/
    );

    // 10. Stage 1 Hybrid Chat Memory (sliding window + incremental turn indexing)
    const memFile = path.join(os.tmpdir(), `syntax-chat-mem-test-${Date.now()}.json`);
    try {
      const longMsgs = [];
      longMsgs.push({
        id: 'm-0',
        role: 'user',
        content: 'My production database is PostgreSQL 16 running on port 5432.',
        timestamp: 1000
      });
      longMsgs.push({
        id: 'm-1',
        role: 'assistant',
        content: 'Got it, I will remember PostgreSQL 16 on port 5432.',
        timestamp: 2000
      });
      for (let i = 2; i < 14; i++) {
        longMsgs.push({
          id: `m-${i}`,
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `Unrelated CSS styling message number ${i} about padding and border radius.`,
          timestamp: (i + 1) * 1000
        });
      }

      const { archived, recent } = partitionChatHistory(longMsgs, 10);
      assert.strictEqual(archived.length, 4);
      assert.strictEqual(recent.length, 10);
      assert.ok(!recent.some((m) => m.id === 'm-0'));

      let embedCalls = 0;
      const memFetch = async (url) => {
        if (url.includes('embedContent')) {
          embedCalls += 1;
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: 'Port 5432.' } }] })
        };
      };

      const chatMem = new ChatMemoryEngine(memFile, store, memFetch);
      const addedFirst = await chatMem.syncChatTurns('chat-long', archived);
      assert.strictEqual(addedFirst, 4);
      const callsAfterFirst = embedCalls;

      // Adding one more message only indexes the newly rolled-out turn (incremental)
      const nextMsgs = [
        ...longMsgs,
        { id: 'm-14', role: 'user', content: 'Another CSS question.', timestamp: 15000 }
      ];
      const nextPart = partitionChatHistory(nextMsgs, 10);
      const addedSecond = await chatMem.syncChatTurns('chat-long', nextPart.archived);
      assert.strictEqual(addedSecond, 1);
      assert.ok(embedCalls > callsAfterFirst);
      assert.strictEqual(chatMem.getStats().turnCount, 5);

      // Re-syncing identical archived turns does zero extra work
      const addedDup = await chatMem.syncChatTurns('chat-long', nextPart.archived);
      assert.strictEqual(addedDup, 0);

      // Router chat recalls archived turn m-0 even though recent window dropped it
      let chatPayload = null;
      const memRouter = new AiRouter(store, async (url, init) => {
        if (url.includes('embedContent')) {
          return { ok: false, status: 404, json: async () => ({}) };
        }
        chatPayload = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: 'PostgreSQL 16 on port 5432.' } }]
          })
        };
      });

      const memReply = await memRouter.chat({
        history: nextPart.recent,
        fullHistory: nextMsgs,
        message: 'Which PostgreSQL port are we using?',
        chatMemory: chatMem,
        chatId: 'chat-long'
      });
      assert.ok(memReply.sources.some((s) => s.kind === 'memory' && s.docName.includes('Turn 1')));
      const sysMsg = chatPayload.messages.find((m) => m.role === 'system')?.content || '';
      const lastUserMsg = chatPayload.messages[chatPayload.messages.length - 1]?.content || '';
      assert.strictEqual(sysMsg, STATIC_CHAT_SYSTEM_PROMPT);
      assert.ok(lastUserMsg.includes('port 5432'));
      assert.ok(memReply.contextReport && memReply.contextReport.tokensSaved > 0);

      // Deleting chat removes its archived turns
      chatMem.deleteChat('chat-long');
      assert.strictEqual(chatMem.hasTurns('chat-long'), false);
    } finally {
      if (fs.existsSync(memFile)) fs.unlinkSync(memFile);
    }

    // 11. Stage 2 Prompt-Cache-Friendly Token-Budget Packer
    const turnA = packContext({
      mode: 'rag',
      userMessage: 'Explain auth middleware',
      rollingSummary: 'Project uses Express and PostgreSQL 16.',
      activeFacts: ['DB: PostgreSQL 16', 'Auth: JWT'],
      recentHistory: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' }
      ],
      ragHits: [{ docName: 'auth.js', chunkIndex: 0, text: 'function verifyJwt() {}' }],
      memoryHits: [{ turnIndex: 1, role: 'user', text: 'Use HS256 tokens.' }]
    });
    const turnB = packContext({
      mode: 'rag',
      userMessage: 'Explain rate limiter',
      rollingSummary: 'Project uses Express and PostgreSQL 16.',
      activeFacts: ['DB: PostgreSQL 16', 'Auth: JWT'],
      recentHistory: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' }
      ],
      ragHits: [{ docName: 'limiter.js', chunkIndex: 2, text: 'const maxReq = 100;' }],
      memoryHits: [{ turnIndex: 4, role: 'user', text: 'Limit to 100 req/min.' }]
    });
    // Static system prompt & semi-static summary stay byte-for-byte identical across dynamic RAG changes
    assert.strictEqual(turnA.systemPrompt, STATIC_RAG_SYSTEM_PROMPT);
    assert.strictEqual(turnA.systemPrompt, turnB.systemPrompt);
    assert.strictEqual(turnA.messages[0].content, turnB.messages[0].content);
    assert.ok(turnA.messages[0].content.includes('[SESSION MEMORY STATE]'));
    assert.ok(turnA.messages[turnA.messages.length - 1].content.includes('RETRIEVED LOCAL CONTEXT:'));
    assert.ok(turnA.messages[turnA.messages.length - 1].content.includes('USER QUERY:\nExplain auth middleware'));

    // Hard token budget trims oversized RAG & old recent history without dropping user query
    const bigText = 'word '.repeat(600);
    const budgeted = packContext({
      mode: 'rag',
      userMessage: 'Final important question',
      recentHistory: [
        { role: 'user', content: bigText },
        { role: 'assistant', content: bigText },
        { role: 'user', content: 'Keep this latest turn' }
      ],
      ragHits: [
        { docName: 'a.md', chunkIndex: 0, text: bigText },
        { docName: 'b.md', chunkIndex: 1, text: bigText }
      ],
      budget: {
        maxTotalTokens: 1200,
        maxRagTokens: 400,
        maxMemoryTokens: 200,
        maxRecentTokens: 300
      }
    });
    assert.ok(budgeted.contextReport.totalTokens <= 1200);
    assert.ok(budgeted.contextReport.droppedRagCount >= 1);
    assert.ok(budgeted.contextReport.droppedRecentCount >= 1);
    assert.ok(budgeted.messages[budgeted.messages.length - 1].content.includes('Final important question'));
    assert.ok(budgeted.contextReport.cachedPrefixRatio > 0);

    // 12. Stage 3 Batched Summarization & State-Override Tracking
    assert.strictEqual(shouldRunSummaryBatch({ archivedCount: 5, summarizedCount: 0, batchSize: 6 }), false);
    assert.strictEqual(shouldRunSummaryBatch({ archivedCount: 6, summarizedCount: 0, batchSize: 6 }), true);
    assert.strictEqual(shouldRunSummaryBatch({ archivedCount: 11, summarizedCount: 6, batchSize: 6 }), false);
    assert.strictEqual(shouldRunSummaryBatch({ archivedCount: 12, summarizedCount: 6, batchSize: 6 }), true);

    const parsedFenced = parseSummaryResponse(
      '```json\n{"rollingSummary":"Switched DB to SQLite.","activeFacts":["DB: SQLite","Port: 3000"]}\n```'
    );
    assert.strictEqual(parsedFenced.rollingSummary, 'Switched DB to SQLite.');
    assert.deepStrictEqual(parsedFenced.activeFacts, ['DB: SQLite', 'Port: 3000']);

    const parsedFallback = parseSummaryResponse('Plain fallback summary', '', ['Existing Fact']);
    assert.strictEqual(parsedFallback.rollingSummary, 'Plain fallback summary');
    assert.deepStrictEqual(parsedFallback.activeFacts, ['Existing Fact']);

    let capturedSumPrompt = '';
    const sumRouter = new AiRouter(store, async (url, init) => {
      capturedSumPrompt = JSON.parse(init.body).messages.map((m) => m.content).join('\n');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                rollingSummary: 'User switched backend database from PostgreSQL to SQLite.',
                activeFacts: ['DB: SQLite', 'Framework: Express']
              })
            }
          }]
        })
      };
    });

    const sumChat = store.createChat('Summary Test');
    const sumRes = await summarizeArchivedBatch({
      router: sumRouter,
      previousSummary: 'User set up Express with PostgreSQL.',
      previousFacts: ['DB: PostgreSQL', 'Framework: Express'],
      batchMessages: [
        { role: 'user', content: 'Actually switch the database to SQLite instead of PostgreSQL.' },
        { role: 'assistant', content: 'Updated plan to use SQLite.' }
      ],
      startIndex: 4
    });
    assert.ok(capturedSumPrompt.includes('DB: PostgreSQL'));
    assert.ok(capturedSumPrompt.includes('Turn 5'));
    assert.deepStrictEqual(sumRes.activeFacts, ['DB: SQLite', 'Framework: Express']);

    const updatedSumChat = store.updateChatMemoryState(sumChat.id, {
      rollingSummary: sumRes.rollingSummary,
      activeFacts: sumRes.activeFacts,
      summarizedCount: 6
    });
    assert.strictEqual(updatedSumChat.summarizedCount, 6);
    assert.strictEqual(store.getChat(sumChat.id).rollingSummary, sumRes.rollingSummary);

    // 13. Stage 4 True Hybrid Search (BM25 + Vector + Recency Weighting)
    const noisyFiller = 'configuration setup details system overview '.repeat(25);
    const bm25Items = [
      {
        id: 'noisy',
        text: `${noisyFiller} database connection error`,
        ...buildLexicalStats(`${noisyFiller} database connection error`),
        embedding: [0.2, 0.8]
      },
      {
        id: 'exact',
        text: 'Fix ERR_CONNECTION_REFUSED in getHookPaths handler',
        ...buildLexicalStats('Fix ERR_CONNECTION_REFUSED in getHookPaths handler'),
        embedding: [0.9, 0.1]
      }
    ];
    const bm25Only = rankHybridItems(bm25Items, 'ERR_CONNECTION_REFUSED getHookPaths');
    assert.strictEqual(bm25Only[0].item.id, 'exact');
    assert.ok(bm25Only[0].bm25Score > 0.3);
    assert.strictEqual(bm25Only[1].bm25Score, 0);

    const hybridBoth = rankHybridItems(bm25Items, 'connection error', [0.95, 0.05]);
    assert.ok(hybridBoth[0].vectorScore > 0);
    assert.strictEqual(hybridBoth[0].item.id, 'exact');

    // Recency weighting in ChatMemoryEngine: newer conflicting decision outranks older one,
    // while unrelated recent turn is not falsely boosted.
    const recencyMemFile = path.join(os.tmpdir(), `syntax-recency-test-${Date.now()}.json`);
    try {
      const recencyMem = new ChatMemoryEngine(recencyMemFile, store, async () => ({
        ok: false,
        status: 404,
        json: async () => ({})
      }));
      await recencyMem.syncChatTurns('chat-recency', [
        { id: 'r-0', role: 'user', content: 'Our backend database engine is PostgreSQL 16.', timestamp: 1000 },
        { id: 'r-1', role: 'assistant', content: 'Noted, backend database engine PostgreSQL 16.', timestamp: 2000 },
        { id: 'r-2', role: 'user', content: 'Center the navbar logo using flexbox.', timestamp: 3000 },
        { id: 'r-3', role: 'user', content: 'Our backend database engine is SQLite now.', timestamp: 9000 },
        { id: 'r-4', role: 'user', content: 'What is the weather forecast for tomorrow?', timestamp: 10000 }
      ]);

      const recencyHits = await recencyMem.search('chat-recency', 'Which backend database engine are we using?', 3);
      assert.ok(recencyHits.length >= 2);
      assert.strictEqual(recencyHits[0].turnIndex, 3);
      assert.ok(recencyHits[0].text.includes('SQLite'));
      assert.ok(recencyHits[0].recencyScore > 0);
      assert.ok(!recencyHits.some((h) => h.turnIndex === 4));
    } finally {
      if (fs.existsSync(recencyMemFile)) fs.unlinkSync(recencyMemFile);
    }

    // 14. Layout-aware PDF page chunking & exact-ID RAG filtering
    const page1Lines = renderPdfPageItems([
      { str: 'Course Code: 25CSE201', width: 100, transform: [1, 0, 0, 1, 50, 740] },
      { str: 'Course Title: Database Management System', width: 180, transform: [1, 0, 0, 1, 200, 740] },
      { str: 'S.No.', width: 25, transform: [1, 0, 0, 1, 50, 710] },
      { str: 'Reg. No.', width: 45, transform: [1, 0, 0, 1, 95, 710] },
      { str: 'Student Name', width: 80, transform: [1, 0, 0, 1, 185, 710] },
      { str: 'SEE-Theory', width: 60, transform: [1, 0, 0, 1, 350, 710] },
      { str: '6', width: 10, transform: [1, 0, 0, 1, 50, 680] },
      { str: '25RBAIM0007', width: 70, transform: [1, 0, 0, 1, 95, 680] },
      { str: 'Medisetti Jitendra', width: 90, transform: [1, 0, 0, 1, 185, 680] },
      { str: '65', width: 15, transform: [1, 0, 0, 1, 350, 680] },
      { str: '54', width: 15, transform: [1, 0, 0, 1, 420, 680] }
    ]);
    assert.ok(page1Lines.some((l) => l.includes('6 | 25RBAIM0007 | Medisetti Jitendra | 65 | 54')));

    const structuredChunks = chunkStructuredPages([
      { pageNumber: 1, lines: page1Lines },
      {
        pageNumber: 2,
        lines: [
          'S.No. | Reg. No. | Student Name | SEE-Theory',
          '54 | 25RBAIM0054 | Daptharband Manasa | 52 | 44',
          '2/12'
        ]
      }
    ]);
    assert.strictEqual(structuredChunks.length, 2);
    // Continuation page inherits Course Code & Course Title from page 1
    assert.ok(structuredChunks[1].includes('[Page 2 | Course Code: 25CSE201 | Course Title: Database Management System]'));
    assert.ok(structuredChunks[1].includes('54 | 25RBAIM0054 | Daptharband Manasa | 52 | 44'));

    const idRagFile = path.join(os.tmpdir(), `syntax-id-rag-${Date.now()}.json`);
    try {
      const idRag = new RagEngine(idRagFile, store, mockFetch);
      await idRag.addStructuredChunks({
        name: 'marks.pdf',
        rawChunks: [
          '[Page 1 | Course Title: Applied Statistics]\n6 | 25RBAIM0007 | Jitendra | 39',
          '[Page 3 | Course Title: DBMS]\n6 | 25RBAIM0007 | Jitendra | 65 | 54',
          '[Page 4 | Course Title: DBMS]\n54 | 25RBAIM0054 | Manasa | 52 | 44'
        ]
      });
      const idHits = await idRag.search(['marks of 25RBAIM0007 across all subjects'], 10);
      assert.strictEqual(idHits.length, 2);
      assert.ok(idHits.every((h) => h.text.includes('25RBAIM0007')));
    } finally {
      if (fs.existsSync(idRagFile)) fs.unlinkSync(idRagFile);
    }

    // 15. Stage 5 Retrieval Gating
    const gGreeting = evaluateRetrievalGate({
      message: 'Thanks, got it!',
      recentHistory: [{ role: 'assistant', content: 'Done.' }],
      hasDocs: true,
      hasMemory: true
    });
    assert.strictEqual(gGreeting.decision, 'skip');
    assert.strictEqual(gGreeting.reason, 'greeting_or_acknowledgement');
    assert.strictEqual(gGreeting.shouldSearchDocs, false);
    assert.strictEqual(gGreeting.shouldExpandQuery, false);

    const gFollowUp = evaluateRetrievalGate({
      message: 'make that shorter',
      recentHistory: [{ role: 'assistant', content: 'Long explanation...' }],
      hasDocs: true,
      hasMemory: true
    });
    assert.strictEqual(gFollowUp.decision, 'skip');
    assert.strictEqual(gFollowUp.reason, 'immediate_followup_in_window');

    const gMemOnly = evaluateRetrievalGate({
      message: 'remember what we decided earlier?',
      recentHistory: [{ role: 'user', content: 'ok' }],
      hasDocs: true,
      hasMemory: true
    });
    assert.strictEqual(gMemOnly.decision, 'memory_only');
    assert.strictEqual(gMemOnly.shouldSearchMemory, true);
    assert.strictEqual(gMemOnly.shouldSearchDocs, false);

    const gExactId = evaluateRetrievalGate({
      message: 'Show marks of 25RBAIM0007',
      recentHistory: [],
      hasDocs: true,
      hasMemory: false
    });
    assert.strictEqual(gExactId.decision, 'docs_only');
    assert.strictEqual(gExactId.shouldSearchDocs, true);
    assert.strictEqual(gExactId.shouldExpandQuery, false);

    const gFullRag = evaluateRetrievalGate({
      message: 'Explain how the authentication middleware handles token expiration',
      recentHistory: [],
      hasDocs: true,
      hasMemory: true
    });
    assert.strictEqual(gFullRag.decision, 'full_rag');
    assert.strictEqual(gFullRag.shouldSearchDocs, true);
    assert.strictEqual(gFullRag.shouldSearchMemory, true);
    assert.strictEqual(gFullRag.shouldExpandQuery, true);

    // End-to-end ragAgentChat skips search & query expansion on immediate follow-up
    let gateLlmCalls = 0;
    let searchCalled = false;
    const gateRouter = new AiRouter(store, async () => {
      gateLlmCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'Shortened reply.' } }] })
      };
    });
    const spyRag = {
      hasChunks: () => true,
      search: async () => {
        searchCalled = true;
        return [];
      }
    };
    const gatedReply = await gateRouter.ragAgentChat({
      history: [{ role: 'assistant', content: 'Previous detailed answer.' }],
      message: 'make that shorter',
      ragEngine: spyRag
    });
    assert.strictEqual(searchCalled, false);
    assert.strictEqual(gateLlmCalls, 1);
    assert.strictEqual(gatedReply.contextReport.gate.decision, 'skip');
    assert.strictEqual(gatedReply.text, 'Shortened reply.');

    // 16. Stage 6 Context Inspector Trace Telemetry (included vs dropped chunks & summary state)
    const tracePacked = packContext({
      mode: 'rag',
      userMessage: 'Check trace report',
      rollingSummary: 'Summary present.',
      activeFacts: ['Fact A', 'Fact B'],
      ragHits: [
        { docName: 'keep.md', chunkIndex: 0, text: 'short text', score: 0.92 },
        { docName: 'drop.md', chunkIndex: 4, text: 'word '.repeat(500), score: 0.45 }
      ],
      memoryHits: [
        { turnIndex: 2, role: 'user', text: 'Remember this detail', score: 0.81 }
      ],
      budget: {
        maxTotalTokens: 1500,
        maxRagTokens: 120,
        maxMemoryTokens: 200
      }
    });
    assert.strictEqual(tracePacked.contextReport.summaryActive, true);
    assert.strictEqual(tracePacked.contextReport.factsCount, 2);
    assert.ok(tracePacked.contextReport.ragTraces.some((t) => t.docName === 'keep.md' && t.status === 'included'));
    assert.ok(tracePacked.contextReport.ragTraces.some((t) => t.docName === 'drop.md' && t.status === 'dropped'));
    assert.ok(tracePacked.contextReport.memoryTraces.some((t) => t.turnIndex === 2 && t.status === 'included'));

    // 17. Stage 7 Automated 100-Turn Eval Harness
    const evalSummary = await runHundredTurnEval();
    assert.strictEqual(evalSummary.turnsEvaluated, 100);
    assert.strictEqual(evalSummary.totalMessages, 200);
    assert.strictEqual(evalSummary.syntaxEngine.recallAccuracyPct, 100);
    assert.strictEqual(evalSummary.syntaxEngine.overrideAccuracyPct, 100);
    assert.strictEqual(evalSummary.syntaxEngine.probesPassed, evalSummary.syntaxEngine.probesTotal);
    assert.ok(evalSummary.syntaxEngine.tokensSavedPct >= 50);
    assert.ok(evalSummary.syntaxEngine.gateSkipRatePct > 0);
    assert.ok(evalSummary.syntaxEngine.avgCachedPrefixPct > 0);

    // 18. Request cancellation via AbortController does not burn key cooldowns or fail over
    const cancelStore = new SyntaxStore(tmpFile + '.cancel.json');
    try {
      const kA = cancelStore.addApiKey({ label: 'Cancel Key A', key: 'gsk_cancel_a' });
      cancelStore.addApiKey({ label: 'Cancel Key B', key: 'gsk_cancel_b' });
      let fetchCalls = 0;
      const cancelRouter = new AiRouter(cancelStore, (_, opts) => {
        fetchCalls += 1;
        return new Promise((__, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 15);
      let caughtAbort = null;
      try {
        await cancelRouter.complete({
          messages: [{ role: 'user', content: 'hello' }],
          signal: ac.signal
        });
      } catch (err) {
        caughtAbort = err;
      }
      assert.ok(caughtAbort && caughtAbort.name === 'AbortError');
      assert.strictEqual(fetchCalls, 1);
      const refreshedA = cancelStore.getRawApiKeys().find((x) => x.id === kA.id);
      assert.strictEqual(refreshedA.status, 'ready');
      assert.strictEqual(refreshedA.cooldownUntil, 0);
    } finally {
      if (fs.existsSync(tmpFile + '.cancel.json')) fs.unlinkSync(tmpFile + '.cancel.json');
    }

    // 19. Clean Markdown & LaTeX-to-readable-HTML formatting (no raw \text{} or \( \) leaks)
    const sampleOutput = [
      '1. Samples processed (total training examples seen)',
      '> \\text{Samples processed} = \\text{(# training rows per epoch)} \\times \\text{(# epochs)} >',
      'Item | Value',
      '---|---',
      'Samples processed | \\(80 \\times 20 = 1{,}600\\) rows',
      'Ratio | \\(\\frac{TP}{TP + FP}\\)',
      'Cost note | Save $50 on $100 plan with `$PATH` or `\\text{code}`',
      '```python',
      'x = "\\\\text{keep_in_code}"',
      '```'
    ].join('\n');
    const rendered = renderMarkdown(sampleOutput);
    const nonCodeRendered = rendered
      .replace(/<div class="md-code-wrap">[\s\S]*?<\/pre><\/div>/g, '')
      .replace(/<code[\s\S]*?<\/code>/g, '');
    assert.ok(!nonCodeRendered.includes('\\text{'), 'Should not leak raw \\text{} commands outside code');
    assert.ok(!nonCodeRendered.includes('\\times'), 'Should not leak raw \\times outside code');
    assert.ok(!nonCodeRendered.includes('1{,}600'), 'Should normalize {,} thousands separator');
    assert.ok(rendered.includes('Samples processed = (# training rows per epoch) × (# epochs)'), rendered);
    assert.ok(rendered.includes('80 × 20 = 1,600'), rendered);
    assert.ok(rendered.includes('md-frac') && rendered.includes('TP + FP'), rendered);
    assert.ok(rendered.includes('$50 on $100 plan'), 'Should preserve normal currency prose');
    assert.ok(rendered.includes('<code class="md-inline">\\text{code}</code>'), 'Should preserve LaTeX inside inline code');
    assert.ok(rendered.includes('md-code-line') && rendered.includes('keep_in_code'), 'Should preserve code block content');
    assert.strictEqual(formatMathToHtml('x^{2} + w_{i}'), 'x<sup>2</sup> + w<sub>i</sub>');

    console.log('All SYNTAX store, RAG, & multi-key router tests passed!');
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
