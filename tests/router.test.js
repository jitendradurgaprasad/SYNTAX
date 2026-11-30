const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SyntaxStore, detectProviderFromKey } = require('../src/main/store');
const { AiRouter } = require('../src/main/aiRouter');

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

    console.log('All SYNTAX store & multi-key router tests passed!');
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
