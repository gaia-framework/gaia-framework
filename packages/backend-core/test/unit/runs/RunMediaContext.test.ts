import assert from 'node:assert/strict';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { RunMediaContext } from '../../../src/core/application/services/runs/RunMediaContext.js';
import { PortableContextAdapter } from '../../../src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { responsesContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { createRunMediaContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/RunMediaContextCodecs.js';
import type { ArchivedRunMedia, RunMediaArchiveRepository } from '../../../src/core/domain/ports/repositories/runs/RunMediaArchiveRepository.js';
import type { ContentMediaService } from '../../../src/core/domain/ports/services/media/ContentMediaService.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import { RunContextManager } from '../../../src/core/application/services/runs/RunContextManager.js';
import { RunContextContentUnsupportedError } from '../../../src/core/domain/errors/RunContextContentUnsupportedError.js';
import { contextWithoutMedia, hasUncountableContent } from '../../../src/core/infrastructure/ai/llm/context/counting/UncountableContextContent.js';

// Deterministic fixture sizing, not a provider token count.
const estimateContextTextBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(contextWithoutMedia(value)) ?? '', 'utf8');

const protection = { protect: (value: RunApprovalJsonValue) => [value], unprotect: (value: RunApprovalJsonValue[]) => value[0] };
const image = (index: number): ResponseInputItem => ({ role: 'user', content: [
  { type: 'input_text', text: `Screenshot ${index}` },
  { type: 'input_image', image_url: `data:image/png;base64,${Buffer.from(`image-${index}`).toString('base64')}`, detail: 'low' },
] });

function fixture() {
  const records = new Map<string, ArchivedRunMedia>();
  const bytes = new Map<string, string>();
  let available = true;
  let uploads = 0;
  let resolutions = 0;
  const archive: RunMediaArchiveRepository = {
    get: async (runId, id) => records.get(`${runId}/${id}`) ?? null,
    put: async value => { records.set(`${value.runId}/${value.id}`, value); },
    list: async (runId, after, limit = 20) => [...records.values()].filter(value => value.runId === runId && (!after || value.id > after))
      .sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit),
  };
  const media = {
    storeContentMedia: async (items: Array<{ url?: string; mediaId?: string }>, context: { userId: string }) => items.map(item => {
      assert.equal(context.userId, 'owner');

      if (!available) throw new Error('Object unavailable');

      if (item.mediaId) return { type: 'image', mediaId: item.mediaId };

      const id = `media-${++uploads}`;

      bytes.set(id, item.url!);

      return { type: 'image', mediaId: id };
    }),
    resolveContentMedia: async (items: Array<{ mediaId: string }>) => items.map(item => {
      resolutions++;
      if (!available) throw new Error('Object unavailable');

      return { type: 'image', mediaId: item.mediaId, url: bytes.get(item.mediaId) };
    }),
  } as unknown as ContentMediaService;
  const signal = new AbortController();
  const create = (runId = 'run') => new RunMediaContext(archive, media, { runId, ownerId: 'lease' }, 'owner', signal.signal);
  const adapter = new PortableContextAdapter(100000, 1000, responsesContextCodec, {
    mediaRetrievalAvailable: true,
    countTokens: async () => 100, summarize: async () => { throw new Error('Unexpected summary'); },
  });

  return { create, adapter, records, bytes, signal, resolutions: () => resolutions, unavailable: () => { available = false; } };
}

describe('Run media archive and bounded working context', () => {
  it('preserves all native attachments when retrieval is unavailable for this request', async () => {
    const f = fixture();
    const adapter = new PortableContextAdapter(100000, 1000, responsesContextCodec, {
      mediaRetrievalAvailable: false, countTokens: async () => 100,
      summarize: async () => { throw new Error('Unexpected summary'); },
    });
    const input = Array.from({ length: 10 }, (_, i) => image(i));
    const prepared = await f.create().prepare(input, adapter, protection, [], []);

    assert.deepEqual(prepared.items, input);
    assert.equal(prepared.retired, 0);
  });

  it('resolves each attachment once per preparation without caching authorization across preparations', async () => {
    const f = fixture();
    const input = Array.from({ length: 10 }, (_, i) => image(i));

    await f.create().prepare(input, f.adapter, protection, [], []);
    assert.equal(f.resolutions(), 10);
    await f.create().prepare(input, f.adapter, protection, [], []);
    assert.equal(f.resolutions(), 20);
    f.unavailable();
    const denied = await f.create().prepare(input, f.adapter, protection, [], []);
    assert.deepEqual(denied.items, input);
  });

  it('bounds repeated screenshot accumulation across compactions and rediscovers an early original', async () => {
    const f = fixture();
    const adapter = new PortableContextAdapter(12000, 1000, responsesContextCodec, {
      mediaRetrievalAvailable: true,
      countTokens: async items => {
        if (hasUncountableContent(items)) throw new RunContextContentUnsupportedError();

        return estimateContextTextBytes(items);
      },
      summarize: async () => JSON.stringify({ objective: 'Review screenshots; original media remains in the Run archive',
        constraints: [], decisions: [], completedWork: [], remainingWork: ['Inspect screenshot zero when requested'], resources: ['run_media_list'] }),
    });
    const manager = new RunContextManager();
    let items: ResponseInputItem[] = [];
    let compactions = 0;

    for (let batch = 0; batch < 10; batch++) {
      const next = [...items, ...Array.from({ length: 10 }, (_, index) => image(batch * 10 + index))];
      const prepared = await f.create().prepare(next, adapter, protection, [], []);
      const compacted = await manager.prepare(prepared.items, { mode: 'auto', unsupportedContent: 'compact_text' }, adapter);

      compactions += Number(compacted.compacted);
      items = compacted.items;
      assert.equal(responsesContextCodec.media!.inspect(items).length, 4);
      assert(estimateContextTextBytes(items) < 12000);
    }

    assert(compactions >= 2);
    assert.equal(f.records.size, 100);

    const first = [...f.records.values()].find(entry => f.bytes.get(entry.media.mediaId) === (image(0) as { content: { image_url?: string }[] }).content[1].image_url)!;
    const value = await f.create().read(first.id);
    const reopened = await f.create().prepare(items, adapter, protection, [{ reference: { runId: 'run', checkpointId: 'last', providerCallId: 'read-old' }, toolName: 'run_media_read', value }], []);

    assert.equal(responsesContextCodec.media!.inspect(reopened.items).at(-1)?.content.url, f.bytes.get(first.media.mediaId));
    assert.equal(f.records.size, 100);
  });

  it('retires 96 of 100 screenshots only after persistence and native reopen, without changing history', async () => {
    const f = fixture();
    const original = Array.from({ length: 100 }, (_, index) => image(index));
    const before = structuredClone(original);
    const prepared = await f.create().prepare(original, f.adapter, protection, [], []);

    assert.equal(prepared.retired, 96);
    assert.equal(f.records.size, 100);
    assert.equal(responsesContextCodec.media!.inspect(prepared.items).length, 4);
    assert.deepEqual(original, before);
    assert.deepEqual(prepared.items.slice(-4), original.slice(-4));
    assert.ok(JSON.stringify(prepared.items).includes('No description is inferred'));
    assert.ok(!JSON.stringify([...f.records.values()]).includes('aW1hZ2Ut'));
  });

  it('reopens exact native media after service restart, deduplicates recovery, and rejects another Run', async () => {
    const f = fixture();
    const prepared = await f.create().prepare(Array.from({ length: 10 }, (_, i) => image(i)), f.adapter, protection, [], []);
    const first = [...f.records.values()].find(entry => f.bytes.get(entry.media.mediaId) === (image(0) as { content: { image_url?: string }[] }).content[1].image_url)!;
    const restarted = f.create();
    const value = await restarted.read(first.id);

    assert.equal((value as { status: string }).status, 'reopen_media');

    const result = { reference: { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'read' }, toolName: 'run_media_read', value };
    const reopened = await restarted.prepare(prepared.items, f.adapter, protection, [result], []);
    const blocks = responsesContextCodec.media!.inspect(reopened.items);

    assert.equal(blocks.at(-1)?.content.url, (image(0) as { content: { image_url?: string }[] }).content[1].image_url);
    assert.equal((blocks.at(-1)?.template as { detail: string }).detail, 'low');

    const again = await f.create().prepare(reopened.items, f.adapter, protection, [result], reopened.appliedReads);

    assert.equal(responsesContextCodec.media!.inspect(again.items).length, blocks.length);
    assert.deepEqual(await f.create('other-run').read(first.id), { error: 'media_unavailable' });
  });

  it('does not evict when persistence or retrieval fails, and propagates cancellation', async () => {
    const f = fixture();
    const input = Array.from({ length: 10 }, (_, i) => image(i));

    f.unavailable();

    const preserved = await f.create().prepare(input, f.adapter, protection, [], []);

    assert.deepEqual(preserved.items, input);
    assert.equal(preserved.retired, 0);
    f.signal.abort(new Error('cancelled'));
    await assert.rejects(f.create().prepare(input, f.adapter, protection, [], []), /cancelled/);
  });

  it('paginates archived references without loading original bytes', async () => {
    const f = fixture();

    await f.create().prepare(Array.from({ length: 50 }, (_, i) => image(i)), f.adapter, protection, [], []);

    const seen: string[] = [];
    let cursor: string | undefined;

    do {
      const page = await f.create().list(cursor);

      seen.push(...page.items.map(item => item.reference));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    assert.equal(seen.length, 50);
    assert.equal(new Set(seen).size, 50);
  });
});

describe('Native media context codecs', () => {
  it('preserves document format when an unnamed URL becomes retained bytes', () => {
    const codec = createRunMediaContextCodec<Record<string, unknown>>('responses');
    const [part] = codec.inspect([{ role: 'user', content: [{ type: 'input_file', file_url: 'https://example.test/original' }] }]);

    for (const [mime, extension] of [['application/pdf', 'pdf'], ['text/plain', 'txt'], ['text/markdown', 'md']]) {
      const reopened = codec.reopen(part.template, { type: 'document', url: `data:${mime};base64,YQ==` }, 'reference');
      const content = reopened.content as Array<{ filename?: string }>;

      assert.equal(content[1].filename, `retained-document.${extension}`);
    }

    assert.throws(() => codec.reopen(part.template, { type: 'document', url: 'data:application/unknown;base64,YQ==' }, 'reference'), /format cannot be reopened/);
  });

  it('produces Responses media and summaries that survive the actual checkpoint decoder', async () => {
    const { decodeOpenAIResponsesCheckpointItems } = await import('../../../src/core/infrastructure/ai/llm/providers/openai/responses/OpenAIResponsesCheckpointCodec.js');
    const codec = createRunMediaContextCodec('responses');
    const [part] = codec.inspect([image(0)]);
    const reopened = codec.reopen(part.template, part.content, 'reference');
    const summary = responsesContextCodec.summaryMessage('Recorded findings');

    for (const item of [reopened, summary]) {
      assert.deepEqual(decodeOpenAIResponsesCheckpointItems([JSON.parse(JSON.stringify(item))]), [item]);
    }
  });

  for (const [format, block] of [
    ['responses', { type: 'input_file', filename: 'original.pdf', file_data: 'data:application/pdf;base64,YQ==' }],
    ['chat', { type: 'input_audio', input_audio: { data: 'YQ==', format: 'wav' } }],
    ['anthropic', { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'YQ==' } }],
    ['google', { inlineData: { mimeType: 'video/mp4', data: 'YQ==' } }],
  ] as const) {
    it(`restores ${format} media as native content and excludes data from archived templates`, () => {
      const codec = createRunMediaContextCodec(format);
      const input = format === 'google' ? [{ role: 'user', parts: [block] }] : [{ role: 'user', content: [block] }];
      const [part] = codec.inspect(input);

      assert.ok(part);
      assert.ok(!JSON.stringify(part.template).includes('YQ=='));

      const reopened = codec.reopen(part.template, part.content, 'reference');

      assert.equal(codec.inspect([reopened])[0].content.url, part.content.url);
    });
  }

  it('leaves malformed media metadata intact instead of coercing objects into native inputs', () => {
    const google = createRunMediaContextCodec('google');
    const googleInput = [{ parts: [{ inlineData: { mimeType: { unexpected: true }, data: 'YQ==' } }] }];
    assert.deepEqual(google.inspect(googleInput), []);
    assert.deepEqual(google.replace(googleInput, new Map()), googleInput);

    const anthropic = createRunMediaContextCodec('anthropic');
    for (const source of [
      { type: 'base64', media_type: { unexpected: true }, data: 'YQ==' },
      { type: 'base64', media_type: 'image/png', data: { unexpected: true } },
    ]) {
      const input = [{ role: 'user', content: [{ type: 'image', source }] }];
      assert.deepEqual(anthropic.inspect(input), []);
      assert.deepEqual(anthropic.replace(input, new Map()), input);
    }
  });

  it('does not interpret tool arguments, provider file IDs, or signed Gemini parts as evictable media', () => {
    const input = [{ type: 'function_call', arguments: { type: 'input_image', image_url: 'https://example.test/a.png' } },
      { role: 'user', content: [{ type: 'input_file', file_id: 'provider-file' }] }];

    assert.deepEqual(createRunMediaContextCodec('responses').inspect(input), []);
    assert.deepEqual(createRunMediaContextCodec('google').inspect([{ parts: [{ thoughtSignature: 'keep', inlineData: { mimeType: 'image/png', data: 'YQ==' } }] }]), []);
  });
});
