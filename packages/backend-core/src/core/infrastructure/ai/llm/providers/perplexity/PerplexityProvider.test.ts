import 'reflect-metadata';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { canUsePerplexityGrounding, perplexityConnection } from '../../../perplexity/PerplexityConnection.js';
import { strict as assert } from 'node:assert';
import type { Responses } from 'openai/resources/responses/responses.js';
import { decodeOpenAIResponsesCheckpointItems } from '../openai/responses/OpenAIResponsesCheckpointCodec.js';
import { estimatePerplexityWindow, parsePerplexityModels, PerplexityCatalog } from './PerplexityCatalog.js';
import {
  perplexityRequest,
  perplexityStream,
  replayPerplexityOutput,
  withPerplexityCitations,
} from './PerplexityResponses.js';
import {
  parsePerplexitySearch,
  PerplexitySearchTool,
} from '../../../tools/implementations/search/PerplexitySearchTool.js';

describe('Perplexity Agent and Search APIs', () => {
  it('keeps the features independent and suppresses hosted search when approval is required', () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('integrations.perplexity.apiKey').returns('test-key');
    config.getOptionalString.withArgs('integrations.perplexity.apiUrl').returns('https://example.org/v1/');

    const tool = new PerplexitySearchTool(config);
    assert.equal(tool.getEnabledOverride(), false);
    assert.equal(canUsePerplexityGrounding(config), false);

    config.getOptionalBoolean.withArgs('tools.capabilities.perplexity.enabled').returns(true);
    assert.equal(tool.getEnabledOverride(), true);
    assert.equal(canUsePerplexityGrounding(config), false);

    config.getOptionalBoolean.withArgs('ai.llm.providers.perplexity.enabled').returns(true);
    assert.equal(canUsePerplexityGrounding(config), true);

    config.getOptional.withArgs('toolApprovals.functions.perplexity_search').returns({ mode: 'always' });
    assert.equal(canUsePerplexityGrounding(config), false);
    assert.equal(perplexityConnection(config)?.searchUrl, 'https://example.org/search');

    config.getOptionalString.withArgs('integrations.perplexity.apiKey').returns('');
    assert.equal(tool.getEnabledOverride(), false);
  });

  it('preserves model routes and keeps unverified capabilities off for new models', () => {
    const ids = ['anthropic/claude-haiku-5-5', 'vendor/new', 'perplexity/glm-5.3', 'vendor/new', '../unsafe'];
    const models = parsePerplexityModels({ data: ids.map(id => ({ id })) });

    assert.deepEqual(
      models.map(model => [model.id, model.providerModel, model.supportsTools, model.supportedHostedTools]),
      [
        ['perplexity/anthropic/claude-haiku-5-5', ids[0], true, ['perplexity_web_search']],
        ['perplexity/vendor/new', ids[1], false, []],
        ['perplexity/perplexity/glm-5.3', ids[2], true, []],
      ],
    );
  });

  it('keeps local estimates separate from discovered limits and verified capabilities', () => {
    const [known, live, future, malformed] = parsePerplexityModels({ data: [
      { id: 'openai/gpt-6.3-astra' },
      { id: 'anthropic/claude-opus-5', context_window: 64_000 },
      { id: 'openai/gpt-future' },
      { id: 'vendor/other', context_window: -1 },
    ] });

    assert.equal(estimatePerplexityWindow(known.id), 128_000);
    assert.equal(known.maxContextLength, undefined);
    assert.equal(known.supportsTools, false);
    assert.equal(live.maxContextLength, 64_000);
    assert.equal(live.supportsTools, true);
    assert.equal(estimatePerplexityWindow(future.id), undefined);
    assert.equal(estimatePerplexityWindow('other/openai/gpt-6.3-astra'), undefined);
    assert.equal(malformed.maxContextLength, undefined);
  });

  it('discards a cached catalog when access is revoked, even if the next request is unavailable', async () => {
    const sandbox = sinon.createSandbox();
    const now = sandbox.stub(Date, 'now').returns(0);
    const fetch = sandbox.stub(globalThis, 'fetch');
    const catalog = new PerplexityCatalog();
    const list = () => catalog.list('https://example.org/v1', 'test-key');

    try {
      fetch.onFirstCall().resolves(Response.json({ data: [{ id: 'vendor/model' }] }));
      fetch.onSecondCall().resolves(new Response(null, { status: 403 }));
      fetch.onThirdCall().resolves(new Response(null, { status: 503 }));

      assert.equal((await list()).length, 1);
      now.returns(300_001);

      await assert.rejects(list, { code: 'provider_access_denied' });
      await assert.rejects(list, { code: 'provider_unavailable' });
    } finally {
      sandbox.restore();
    }
  });

  it('only sends supported, selected tools and requests citations only for hosted search', () => {
    const base = { model: 'vendor/model', input: 'Hello', instructions: 'Be concise' };
    assert.equal(perplexityRequest(base).tools, undefined);
    assert.equal(perplexityRequest(base).instructions, base.instructions);

    const request = perplexityRequest(base, true);
    assert.deepEqual(request.tools, [{ type: 'web_search' }]);
    assert.match(request.instructions ?? '', /bracketed result IDs/);
  });

  it('retains referenced URLs, drops private and unused results, and handles annotations', () => {
    const output = [
      {
        type: 'search_results',
        results: [
          { id: 1, url: 'https://example.org/docs' },
          { id: 2, url: 'https://example.org/unused' },
          { id: 3, url: 'http://127.0.0.1/private' },
        ],
      },
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: 'See [1][3].',
            annotations: [{ type: 'url_citation', url: 'https://other.example.org/doc' }],
          },
        ],
      },
    ] as unknown as Responses.ResponseOutputItem[];

    const [, message] = withPerplexityCitations(output);
    assert.ok(message.type === 'message' && message.content[0].type === 'output_text');

    const text = message.content[0].text;
    assert.match(text, /\[1\]\(<https:\/\/example.org\/docs>\)/);
    assert.match(text, /https:\/\/other.example.org\/doc/);
    assert.doesNotMatch(text, /unused|127\.0\.0\.1/);
  });

  it('preserves sources and the pending function call in a resumable approval', () => {
    const call = { type: 'function_call', call_id: 'call_1', name: 'calculator', arguments: '{}' };
    const items = [
      { type: 'search_results', results: [{ id: 1, url: 'https://example.org/source' }] },
      call,
    ] as unknown as Responses.ResponseOutputItem[];

    const replay = replayPerplexityOutput(items);
    assert.deepEqual(replay, [
      { role: 'assistant', content: 'Web search sources:\n[1] <https://example.org/source>' },
      call,
    ]);
    assert.deepEqual(decodeOpenAIResponsesCheckpointItems(JSON.parse(JSON.stringify(replay))), replay);
  });

  it('emits citation links before stream completion and rejects a truncated stream', async () => {
    const output = [
      { type: 'search_results', results: [{ id: 1, url: 'https://example.org/source' }] },
      { type: 'message', id: 'msg', content: [{ type: 'output_text', text: 'Claim [1].', annotations: [] }] },
    ];

    async function* events() {
      yield {
        type: 'response.completed',
        sequence_number: 3,
        response: { output },
      } as unknown as Responses.ResponseStreamEvent;
    }

    const received = [];
    for await (const event of perplexityStream(events())) received.push(event);

    assert.equal(received.length, 2);
    assert.ok(received[0].type === 'response.output_text.delta');
    assert.match(received[0].delta, /https:\/\/example.org\/source/);
    assert.equal(received[1].type, 'response.completed');

    async function* truncated() {
      yield* [];
    }
    await assert.rejects(perplexityStream(truncated()).next());
  });

  it('forwards optional filters and rejects invalid filters before searching', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('integrations.perplexity.apiKey').returns('test-key');
    const [fn] = new PerplexitySearchTool(config).getFunctions();
    const fetch = sinon.stub(globalThis, 'fetch').callsFake(async () => Response.json({ results: [] }));
    const filters = { search_domain_filter: ['rfc-editor.org', '-example.org/path'], search_recency_filter: 'week' };

    try {
      await fn.handler({ query: 'RFC', ...filters }, 'user');
      await fn.handler({ query: 'RFC' }, 'user');
      const bodies = fetch.getCalls().map(call => JSON.parse(String(call.args[1]?.body)));
      assert.deepEqual(bodies, [{ query: 'RFC', max_results: 5, ...filters }, { query: 'RFC', max_results: 5 }]);

      for (const invalid of [
        { search_recency_filter: 'yesterday' },
        { search_domain_filter: ['https://example.org'] },
        { search_domain_filter: ['-www.example.org'] },
        { search_domain_filter: [] },
        { search_domain_filter: Array(201).fill('example.org') },
      ]) {
        await assert.rejects(async () => fn.handler({ query: 'RFC', ...invalid }, 'user'));
      }

      sinon.assert.calledTwice(fetch);
    } finally {
      fetch.restore();
    }
  });

  it('deduplicates search hits, rejects private URLs and bounds returned excerpts', () => {
    const hit = { title: 'Hit', snippet: 'x'.repeat(2100), url: 'https://example.org/a' };
    const results = parsePerplexitySearch({ results: [hit, hit, { ...hit, url: 'http://localhost' }] }, 5);

    assert.equal(results.length, 1);
    assert.equal(results[0].snippet.length, 2000);
  });
});
