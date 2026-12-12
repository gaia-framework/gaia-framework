import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import type { Content } from '@google/genai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { RunContextManager } from '../../../src/core/application/services/runs/RunContextManager.js';
import { RunContextContentUnsupportedError } from '../../../src/core/domain/errors/RunContextContentUnsupportedError.js';
import { PortableContextAdapter, type PortableContextCodec } from '../../../src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { anthropicContextCodec, chatContextCodec, googleContextCodec, responsesContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { contextWithoutMedia, hasUncountableContent } from '../../../src/core/infrastructure/ai/llm/context/counting/UncountableContextContent.js';

// Deterministic fixture sizing, not a provider token count.
const estimateContextTextBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(contextWithoutMedia(value)) ?? '', 'utf8');

const summary = JSON.stringify({ objective: 'Continue original task', constraints: [], decisions: [], completedWork: [], remainingWork: ['Inspect retained attachment'], resources: [] });
const settings = { mode: 'auto' as const, unsupportedContent: 'compact_text' as const };

function fixture<T>(codec: PortableContextCodec<T>) {
  const summaries: T[][] = [];
  const adapter = new PortableContextAdapter(20_000, 1000, codec, {
    countTokens: async items => {
      if (hasUncountableContent(items)) throw new RunContextContentUnsupportedError();

      return estimateContextTextBytes(items) + 100;
    },
    countSummaryTokens: async history => {
      assert.equal(hasUncountableContent(history), false);

      return estimateContextTextBytes(history) + 100;
    },
    summarize: async (history, maxTokens) => {
      assert.ok(maxTokens >= 128 && maxTokens <= 1000);
      summaries.push([...history]);

      return summary;
    },
  });

  return { adapter, summaries };
}

async function verify<T>(codec: PortableContextCodec<T>, input: T[], retained: T[]) {
  const original = structuredClone(input);
  const f = fixture(codec);
  const prepared = await new RunContextManager().prepare(input, settings, f.adapter);

  assert.equal(prepared.compacted, true);
  assert.equal(prepared.countingSkipped, 'unsupported_content');
  assert.equal(prepared.inputTokens, undefined);
  assert.equal(f.summaries.length, 1);
  assert.equal(hasUncountableContent(f.summaries[0]), false);
  assert.deepEqual(prepared.items.slice(-retained.length), retained);
  assert.deepEqual(input, original);
  assert.ok(estimateContextTextBytes(prepared.items) < estimateContextTextBytes(input));
}

describe('Automatic text compaction with uncountable media', () => {
  it('retains old Responses images and files while reducing text across both sides', async () => {
    const media: ResponseInputItem = { role: 'user', content: [
      { type: 'input_text', text: 'Keep this original attachment' },
      { type: 'input_image', image_url: 'https://example.test/image.png', detail: 'auto' },
      { type: 'input_file', file_id: 'file-retained' },
    ] };
    const recent: ResponseInputItem[] = Array.from({ length: 4 }, () => ({ role: 'user', content: 'Recent task' }));
    const old: ResponseInputItem = { role: 'assistant', content: 'Earlier text '.repeat(700) };

    await verify(responsesContextCodec, [old, media, old, ...recent], [media, ...recent]);
  });

  it('keeps video references, metadata and frame reads out of the tool-free Responses summary', async () => {
    const source: ResponseInputItem = { type: 'message', role: 'user', content: [
      { type: 'input_video_reference', execution: 'client', video_id: 'clip' },
    ] };
    const metadata: ResponseInputItem[] = [
      { type: 'video_metadata_call', id: 'v1', call_id: 'meta', execution: 'client', video_id: 'clip' },
      {
        type: 'video_metadata_call_output', call_id: 'meta', execution: 'client',
        output: { width: 1280, height: 720, source_fps: 24, duration_seconds: 10, has_audio: true },
      },
    ];
    const read: ResponseInputItem[] = [
      {
        type: 'video_read_call', id: 'v2', call_id: 'read', execution: 'client', video_id: 'clip',
        status: 'completed', start_seconds: 1, end_seconds: 2, modalities: ['frames', 'audio'], frames: { fps: 1 },
      },
      {
        type: 'video_read_call_output', call_id: 'read', execution: 'client', status: 'completed',
        output: {
          frames: [{ timestamp_seconds: 1, image_url: 'data:image/jpeg;base64,' + 'a'.repeat(100_000) }],
          audio: { start_seconds: 1, audio_url: 'data:audio/wav;base64,' + 'b'.repeat(100_000) },
        },
      },
    ];
    const recent: ResponseInputItem[] = Array.from({ length: 4 }, () => ({ role: 'user', content: 'Recent task' }));
    const old: ResponseInputItem = { role: 'assistant', content: 'Earlier text '.repeat(700) };
    const video = [source, ...metadata, ...read];

    assert.ok(estimateContextTextBytes(video) < 1_000);
    const history = [old, ...video, old, ...recent];
    await verify(responsesContextCodec, history, [...video, ...recent]);

    const adapter = new PortableContextAdapter(20_000, 1_000, responsesContextCodec, {
      countTokens: async items => estimateContextTextBytes(items),
      summarize: async items => {
        assert.deepEqual(items, [old, old]);
        return summary;
      },
    });
    const compacted = await adapter.compact(history, 12_000);
    assert.deepEqual(compacted.slice(1), [...video, ...recent]);

    // With only three following messages, the nominal four-item cut falls inside the exchange.
    for (const exchange of [metadata, read]) {
      const latest = [...exchange, ...recent.slice(1)];
      assert.deepEqual(responsesContextCodec.partition([old, ...latest]).recent, latest);
      assert.throws(() => responsesContextCodec.partition([exchange[1]]), { reason: 'invalid_compaction' });
    }
  });

  it('retains chat image and audio messages without counting encoded payloads as text', async () => {
    const media: ChatCompletionMessageParam = { role: 'user', content: [
      { type: 'image_url', image_url: { url: 'https://example.test/image.png' } },
      { type: 'input_audio', input_audio: { data: 'a'.repeat(100_000), format: 'wav' } },
    ] };
    const recent: ChatCompletionMessageParam[] = Array.from({ length: 4 }, () => ({ role: 'user', content: 'Recent' }));
    const old: ChatCompletionMessageParam = { role: 'assistant', content: 'Earlier text '.repeat(1400) };

    await verify(chatContextCodec, [old, media, ...recent], [media, ...recent]);
    assert.ok(estimateContextTextBytes(media) < 200);
  });

  it('retains an entire parallel tool exchange with signed Anthropic thinking and media', async () => {
    const tool: Anthropic.Messages.MessageParam = { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Reasoning', signature: 'signature' },
      { type: 'tool_use', id: 'a', name: 'read', input: {} },
      { type: 'tool_use', id: 'b', name: 'read', input: {} },
    ] };
    const output: Anthropic.Messages.MessageParam = { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'a', content: [{ type: 'image', source: { type: 'url', url: 'https://example.test/image.png' } }] },
      { type: 'tool_result', tool_use_id: 'b', content: 'Retain paired result' },
    ] };
    const recent: Anthropic.Messages.MessageParam[] = Array.from({ length: 4 }, () => ({ role: 'user', content: 'Recent' }));
    const old: Anthropic.Messages.MessageParam = { role: 'assistant', content: 'Earlier text '.repeat(1400) };

    await verify(anthropicContextCodec, [old, tool, output, ...recent], [tool, output, ...recent]);
  });

  it('retains native Google media and thought signatures', async () => {
    const media: Content = { role: 'user', parts: [{ fileData: { fileUri: 'gs://fixture/file', mimeType: 'application/pdf' } }] };
    const signed: Content = { role: 'model', parts: [{ text: 'Recent thought', thought: true, thoughtSignature: 'signed' }] };
    const recent: Content[] = [signed, ...Array.from({ length: 3 }, () => ({ role: 'user', parts: [{ text: 'Recent' }] }))];
    const old: Content = { role: 'model', parts: [{ text: 'Earlier text '.repeat(1400) }] };

    await verify(googleContextCodec, [old, media, ...recent], [media, ...recent]);
  });

  it('does not repeatedly summarize an irreducible media-only or recent-only window', async () => {
    const f = fixture(responsesContextCodec);
    const input: ResponseInputItem[] = [{ role: 'user', content: [
      { type: 'input_text', text: 'Recent '.repeat(3000) },
      { type: 'input_image', image_url: 'https://example.test/image.png', detail: 'auto' },
    ] }];
    const prepared = await new RunContextManager().prepare(input, settings, f.adapter);

    assert.equal(prepared.compacted, false);
    assert.deepEqual(prepared.items, input);
    assert.equal(f.summaries.length, 0);
  });
});
