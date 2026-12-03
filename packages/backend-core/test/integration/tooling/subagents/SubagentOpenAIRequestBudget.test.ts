import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { budgetOpenAIAcceptanceFetch, emptyOpenAIAcceptanceLedger } from '../../../acceptance/providers/support/SubagentOpenAIRequestBudget.ts';

describe('Direct OpenAI acceptance physical budget', () => {
  let directory: string;
  let path: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-openai-budget-test-'));
    path = join(directory, 'ledger.json');
    await writeFile(path, JSON.stringify(emptyOpenAIAcceptanceLedger()));
  });
  afterEach(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert(basename(directory).startsWith('gaia-openai-budget-test-'));
    await rm(directory, { recursive: true, force: true });
  });
  const payload = {
    model: 'gpt-6.1-sol',
    store: false,
    max_output_tokens: 4096,
    tools: [{ type: 'function' }],
    input: 'fixture'
  };
  const request = (body: object) => ({ method: 'POST', body: JSON.stringify(body) });

  it('persists reservations before transport and preserves the ceiling across process replacement', async () => {
    await writeFile(path, JSON.stringify({ ...emptyOpenAIAcceptanceLedger(), physicalRequests: 19 }));
    let physicalCalls = 0;
    const transport = (async () => {
      physicalCalls++;
      assert.equal(JSON.parse(await readFile(path, 'utf8')).physicalRequests, 20);

      return new Response('{}');
    }) as typeof fetch;
    const guarded = await budgetOpenAIAcceptanceFetch(path, transport);

    await guarded('https://api.openai.com/v1/responses', request(payload));
    await assert.rejects(guarded('https://api.openai.com/v1/responses', request(payload)), /request ceiling/);
    const replaced = await budgetOpenAIAcceptanceFetch(path, transport);

    await assert.rejects(replaced('https://api.openai.com/v1/responses', request(payload)), /request ceiling/);
    assert.equal(physicalCalls, 1);
  });

  it('shares its conservative monetary ceiling across every physical request', async () => {
    await writeFile(path, JSON.stringify({
      ...emptyOpenAIAcceptanceLedger(),
      physicalRequests: 18,
      reservedInputTokens: 900_000,
      reservedOutputTokens: 73_728
    }));
    let calls = 0;
    const guarded = await budgetOpenAIAcceptanceFetch(path, (async () => {
      calls++;

      return new Response('{}');
    }) as typeof fetch);

    await assert.rejects(guarded('https://api.openai.com/v1/responses', request(payload)), /conservative \$3 ceiling/);
    assert.equal(calls, 0);
  });

  it('bounds the explicit Mini Chat profile across replacement and rejects a Responses substitution', async () => {
    await writeFile(path, JSON.stringify({ ...emptyOpenAIAcceptanceLedger(), physicalRequests: 23 }));
    let calls = 0;
    const guarded = await budgetOpenAIAcceptanceFetch(path, (async () => {
      calls++;

      return new Response('{}');
    }) as typeof fetch, 'gpt41-mini-chat');
    const chat = request({
      model: 'gpt-4.1-mini',
      max_completion_tokens: 4096,
      messages: [{ role: 'user', content: 'fixture' }]
    });

    await assert.rejects(guarded('https://api.openai.com/v1/responses', chat), /protocol/);
    await guarded('https://api.openai.com/v1/chat/completions', chat);
    await assert.rejects(guarded('https://api.openai.com/v1/chat/completions', chat), /request ceiling/);
    assert.equal(calls, 1);
    const replaced = await budgetOpenAIAcceptanceFetch(path, (async () => {
      throw new Error('must not reach transport');
    }) as typeof fetch, 'gpt41-mini-chat');

    await assert.rejects(replaced('https://api.openai.com/v1/chat/completions', chat), /request ceiling/);
  });

  it('rejects unbounded Mini Chat output and oversized input before transport', async () => {
    const guarded = await budgetOpenAIAcceptanceFetch(path, (async () => {
      throw new Error('must not reach transport');
    }) as typeof fetch, 'gpt41-mini-chat');

    for (const body of [
      { model: 'gpt-4.1-mini', max_completion_tokens: 4097 },
      { model: 'gpt-6.1-sol', max_completion_tokens: 4096 },
      { model: 'gpt-4.1-mini', max_completion_tokens: 4096, messages: 'x'.repeat(40_001) },
      { model: 'gpt-4.1-mini', max_completion_tokens: 4096, tools: [{ type: 'web_search' }] },
    ])
      await assert.rejects(guarded('https://api.openai.com/v1/chat/completions', request(body)));

    assert.equal(JSON.parse(await readFile(path, 'utf8')).physicalRequests, 0);
  });

  for (const [name, overrides] of [
    ['uncapped output', { max_output_tokens: 4097 }],
    ['hosted tools', { tools: [{ type: 'web_search' }] }],
    ['retained context', { previous_response_id: 'previous' }],
    ['paid tier', { service_tier: 'priority' }],
    ['stored response', { store: true }],
    ['other model', { model: 'gpt-6-astra' }],
    ['oversized input', { input: 'x'.repeat(40_001) }],
  ] as const) {
    it(`rejects ${name} before transport`, async () => {
      let calls = 0;
      const guarded = await budgetOpenAIAcceptanceFetch(path, (async () => {
        calls++;

        return new Response('{}');
      }) as typeof fetch);

      await assert.rejects(guarded('https://api.openai.com/v1/responses', request({ ...payload, ...overrides })));
      assert.equal(calls, 0);
      assert.equal(JSON.parse(await readFile(path, 'utf8')).physicalRequests, 0);
    });
  }
});
