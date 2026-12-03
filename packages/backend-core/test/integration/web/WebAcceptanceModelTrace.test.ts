import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { WebAcceptanceModelTrace } from '../../acceptance/web/support/tracing/WebAcceptanceModelTrace.ts';
import type { AnthropicSseTraceResult } from '../../acceptance/web/support/tracing/AnthropicSseTraceObserver.ts';

function completed(text = 'Exact visible decision.'): Extract<AnthropicSseTraceResult, { kind: 'completed' }> {
  return { kind: 'completed', response: { id: 'message', model: 'claude-haiku-4-5-20251001',
      content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { output_tokens: 9 },
      _diagnostic: { transport: 'anthropic_sse', transportComplete: true, thinkingAndSignaturesOmitted: true } } };
}

async function ownedDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(join(parent, 'gaia-web-model-trace-'));

  try { await run(directory); }
  finally {
    assert.equal(dirname(directory), parent);
    assert(basename(directory).startsWith('gaia-web-model-trace-'));
    await rm(directory, { recursive: true, force: true });
  }
}

describe('Web acceptance model trace writer (offline)', () => {
  it('writes completed and incomplete diagnostics exclusively without overwriting an existing trace', async () => {
    await ownedDirectory(async directory => {
      const writer = new WebAcceptanceModelTrace();
      const existing = join(directory, 'existing.json');

      await writeFile(`${existing}.response.json`, 'Existing immutable trace.');
      writer.record(existing, completed('Do not replace the old trace.'));
      writer.record(join(directory, 'complete.json'), completed());
      writer.record(join(directory, 'interrupted.json'), { kind: 'incomplete', diagnostic: {
          transport: 'anthropic_sse', transportComplete: false, thinkingAndSignaturesOmitted: true, reason: 'stream_error',
        } });

      assert.deepEqual(await writer.flush(), { complete: false, pending: 0, failed: 1 });
      assert.equal(await readFile(`${existing}.response.json`, 'utf8'), 'Existing immutable trace.');
      assert.equal(JSON.parse(await readFile(join(directory, 'complete.json.response.json'), 'utf8')).content[0].text,
        'Exact visible decision.');
      assert.deepEqual(JSON.parse(await readFile(join(directory, 'interrupted.json.trace.json'), 'utf8')), {
        transport: 'anthropic_sse', transportComplete: false, thinkingAndSignaturesOmitted: true, reason: 'stream_error',
      });
      await assert.rejects(readFile(join(directory, 'interrupted.json.response.json')), { code: 'ENOENT' });
    });
  });

  it('uses the serialized UTF-8 byte bound and never dispatches an oversized diagnostic write', async () => {
    let writes = 0;
    const writer = new WebAcceptanceModelTrace(async () => { writes += 1; });

    assert.doesNotThrow(() => writer.record('unused', completed('界'.repeat(70_000))));

    assert.deepEqual(await writer.flush(), { complete: false, pending: 0, failed: 1 });
    assert.equal(writes, 0);
  });

  it('bounds pending writes and flush wait, then drains every admitted write without leaking pending work', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let writes = 0;
    const writer = new WebAcceptanceModelTrace(async () => {
      writes += 1;
      await blocked;
    });

    for (let index = 0; index < 33; index += 1) writer.record(`trace-${index}`, completed());

    assert.deepEqual(await writer.flush(1), { complete: false, pending: 32, failed: 1 });
    assert.equal(writes, 32);
    release();

    assert.deepEqual(await writer.flush(), { complete: false, pending: 0, failed: 1 });
    assert.deepEqual(await writer.flush(1), { complete: false, pending: 0, failed: 1 });
  });

  it('contains delayed write rejection after a bounded flush and releases the pending entry', async () => {
    let reject!: (error: Error) => void;
    const blocked = new Promise<void>((_resolve, fail) => { reject = fail; });
    const writer = new WebAcceptanceModelTrace(() => blocked);

    writer.record('unused', completed());

    assert.deepEqual(await writer.flush(1), { complete: false, pending: 1, failed: 0 });
    reject(new Error('Diagnostic disk failure.'));

    assert.deepEqual(await writer.flush(), { complete: false, pending: 0, failed: 1 });
  });

  it('contains synchronous write and serialization failures without creating a successful trace', async () => {
    const writeFailure = new WebAcceptanceModelTrace(() => { throw new Error('Diagnostic write failure.'); });

    assert.doesNotThrow(() => writeFailure.record('unused', completed()));
    assert.deepEqual(await writeFailure.flush(), { complete: false, pending: 0, failed: 1 });

    const input: Record<string, unknown> = {};

    input.circular = input;

    const result = completed();

    result.response.content.push({ type: 'tool_use', id: 'tool', name: 'web_find', input });

    let writes = 0;
    const serializationFailure = new WebAcceptanceModelTrace(async () => { writes += 1; });

    assert.doesNotThrow(() => serializationFailure.record('unused', result));
    assert.deepEqual(await serializationFailure.flush(), { complete: false, pending: 0, failed: 1 });
    assert.equal(writes, 0);
  });
});
