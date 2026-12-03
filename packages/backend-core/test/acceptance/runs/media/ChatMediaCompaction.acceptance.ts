import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createChatRetentionDriver } from '../ContextRetentionChatProviders.ts';
import { RunContextContentUnsupportedError } from '../../../../build/src/core/domain/errors/RunContextContentUnsupportedError.js';

const enabled = process.env.GAIA_RUN_CHAT_MEDIA_LIVE === 'true';

(enabled ? describe : describe.skip)('Chat media with partial text counting', function () {
  this.timeout(300000);
  it('reduces old text without counting image bytes and continues with the usable image', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-chat-media-'));
    const receipt: Record<string, unknown> = { result: 'running', startedAt: new Date().toISOString() };
    const originalFetch = globalThis.fetch;
    let calls = 0;

    globalThis.fetch = (input, init) => {
      if ((init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'POST') {
        assert(++calls <= 4, 'Explicit chat qualification call bound');

        if (typeof init?.body === 'string') assert(Buffer.byteLength(init.body) < 131072);
      }

      return originalFetch(input, { ...init, signal: AbortSignal.timeout(120000) });
    };

    try {
      const driver = createChatRetentionDriver('openai-chat');
      const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><rect width="480" height="160" fill="white"/><text x="20" y="90" font-size="44">IRIS-4827</text></svg>')).png().toBuffer();
      const history: unknown[] = [
        { role: 'user', content: 'Later read the retained image. Diagnostic notes below are completed history.' },
        { role: 'assistant', content: 'Historical diagnostic notes, no remaining actions. '.repeat(1400) },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${image.toString('base64')}` } }] },
        { role: 'assistant', content: 'The image is available for inspection; no observation recorded.' },
        { role: 'user', content: 'Keep the task.' },
        { role: 'assistant', content: 'Ready.' },
      ];

      await assert.rejects(driver.adapter.countTokens(history), RunContextContentUnsupportedError);
      assert(driver.adapter.compactUncountableContent);

      const reduced = await driver.adapter.compactUncountableContent(history, { trigger: 1000, target: 3000, window: 128000 });

      assert.equal(reduced.compacted, true);
      assert(JSON.stringify(reduced.items).length < JSON.stringify(history).length);

      const result = await driver.answer([...reduced.items, { role: 'user', content: 'Read the retained image and return its exact code.' }]);

      assert(result.text.includes('IRIS-4827'));
      Object.assign(receipt, { result: 'passed', model: driver.model, answer: result.text,
        counting: 'partial text estimate; image cost unknown', beforeCharacters: JSON.stringify(history).length,
        afterCharacters: JSON.stringify(reduced.items).length });
    } catch (error) {
      Object.assign(receipt, { result: 'failed', failure: error instanceof Error ? error.name : 'unknown',
        assertion: error instanceof assert.AssertionError ? error.message : undefined });
    } finally {
      globalThis.fetch = originalFetch;
      Object.assign(receipt, { calls, finishedAt: new Date().toISOString() });
      await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
      console.info(JSON.stringify({ chatMediaReceipt: directory, result: receipt.result }));
    }

    assert.equal(receipt.result, 'passed', `Chat media qualification: ${directory}`);
  });
});
