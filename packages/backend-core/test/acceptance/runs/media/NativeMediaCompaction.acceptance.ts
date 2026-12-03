import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRetentionDriver, type RetentionProvider } from '../ContextRetentionProviders.ts';
import { createNativeMediaFixture, nativeText } from './NativeMediaFixture.ts';

const selected = process.env.GAIA_RUN_NATIVE_MEDIA_LIVE;
const enabled = selected === 'openai' || selected === 'google' || selected === 'anthropic';

(enabled ? describe : describe.skip)('Native media counting and compaction compatibility', function () {
  this.timeout(300000);
  it('counts media, reduces history and answers from the retained image without rewriting native compact output', async () => {
    assert(enabled);

    const provider = selected as RetentionProvider;
    const directory = await mkdtemp(join(tmpdir(), 'gaia-native-media-'));
    const receipt: Record<string, unknown> = { provider, result: 'running', startedAt: new Date().toISOString() };
    const originalFetch = globalThis.fetch;
    let requests = 0;

    globalThis.fetch = (input, init) => {
      if ((init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'POST') {
        assert(++requests <= 12, 'Native-media campaign request bound');

        if (typeof init?.body === 'string') assert(Buffer.byteLength(init.body) < 262144, 'Bounded synthetic input');
      }

      return originalFetch(input, { ...init, signal: AbortSignal.timeout(120000) });
    };

    try {
      const driver = createRetentionDriver(provider);
      const { mediaMessage, videoPath } = await createNativeMediaFixture(provider);
      const text = (role: string, content: string) => nativeText(provider, role, content);
      let input: unknown[] = [text('user', 'Remember the task: later report the code visible in the image. No tools are needed.'),
        text('assistant', 'Historical diagnostic notes, all completed: '.repeat(1400)),
        mediaMessage, text('assistant', 'The original image remains available; no observations have been recorded.'),
        text('user', 'Keep the current task.'), text('assistant', 'Ready to continue.')];

      if (provider === 'openai') {
        // Native compaction can preserve imported assistant prose. Exercise an actual
        // provider-issued tool exchange, the form produced by long-running work.
        const turn = await driver.requestTool([...driver.initialItems, mediaMessage],
          'Call continue_workspace_task once for checkpoint 1 using the retained facts. This disposable test performs no external action.');

        input = driver.appendResult(turn.items, turn.callId, {
          receipt: 'Synthetic completed diagnostic read; no remaining action.',
          diagnostics: 'Historical diagnostic notes, all completed: '.repeat(4000),
        });
      }

      const before = await driver.adapter.countTokens(input);

      assert(Number.isSafeInteger(before) && before > 1000);

      const compacted = await driver.adapter.compact(input, Math.floor(before * 0.7), undefined, 128000);

      driver.assertCompaction(compacted);

      const after = await driver.adapter.countTokens(compacted);

      Object.assign(receipt, { before, after, selectedPages: [2], compactedItems: compacted.length });
      assert(after < before, 'Native media context must actually shrink');

      const answer = await driver.answer([...compacted, text('user', 'Read the retained image and PDF and return both exact codes. '
        + (provider === 'google' ? 'Also listen to the audio and return its code with spoken digits written as numerals. ' : '')
        + (videoPath ? 'Also watch the video and return its visible code.' : ''))]);

      assert(answer.text.includes('IRIS-4827'), 'The provider must receive usable media after compaction');
      assert(answer.text.includes('CEDAR-6842'), 'The provider must receive the PDF after compaction');

      if (provider === 'google') assert(/amber[\s-]*719/i.test(answer.text), 'The provider must receive usable audio after compaction');

      if (videoPath) assert(answer.text.includes('VIOLET-2604'), 'The provider must receive usable video after compaction');

      Object.assign(receipt, { result: 'passed', model: driver.model, before, after, video: !!videoPath, answer: answer.text });
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;

      Object.assign(receipt, { result: 'failed', status, failure: error instanceof Error ? error.name : 'unknown' });

      if (error instanceof assert.AssertionError) receipt.assertion = error.message;
    } finally {
      globalThis.fetch = originalFetch;
      Object.assign(receipt, { requests, finishedAt: new Date().toISOString() });
      await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
      console.info(JSON.stringify({ nativeMediaReceipt: directory, result: receipt.result, requests }));
    }

    assert.equal(receipt.result, 'passed', `Native-media qualification for ${provider}; status=${String(receipt.status)}; evidence=${directory}`);
  });
});
