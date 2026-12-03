import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { runLiveBudgetFetch } from '../../../acceptance/runs/RunLiveRequestBudget.ts';

describe('Run live physical request budget persistence', () => {
  it('requires explicit 8192 output qualification and retains the call ceiling', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-media-output-budget-'));
    const path = join(directory, 'budget.json');
    let calls = 0;
    const transport: typeof fetch = async () => { calls++; return new Response('{}'); };
    const hosts = new Set(['provider.example']);
    const request = (tokens: number) => ({ method: 'POST', body: JSON.stringify({ max_output_tokens: tokens }) });
    try {
      await writeFile(path, JSON.stringify({ limit: 1, physicalRequests: 0, reservedOutputTokens: 0 }));
      const ordinary = await runLiveBudgetFetch(path, transport, hosts);
      await assert.rejects(ordinary('https://provider.example/responses', request(8192)), /bounded physical output/);
      const media = await runLiveBudgetFetch(path, transport, hosts, { maximumOutputTokens: 8192 });
      await assert.rejects(media('https://provider.example/responses', request(8193)), /bounded physical output/);
      await media('https://provider.example/responses', request(8192));
      await assert.rejects(media('https://provider.example/responses', request(128)), /request count exhausted/);
      assert.equal(calls, 1);
      assert.equal(JSON.parse(await readFile(path, 'utf8')).reservedOutputTokens, 8192);
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-media-output-budget-'));
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('separately persists bounded non-generating token counts without increasing generation allowance', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-count-budget-test-'));
    const path = join(directory, 'budget.json');
    try {
      await writeFile(path, JSON.stringify({ limit: 1, physicalRequests: 0, reservedOutputTokens: 0 }));
      let calls = 0;
      const transport: typeof fetch = async () => { calls++; return new Response('{}'); };
      const hosts = new Set(['provider.example']);
      const guarded = await runLiveBudgetFetch(path, transport, hosts);
      const request = { method: 'POST', body: JSON.stringify({ model: 'explicit', input: 'synthetic' }) };
      for (let i = 0; i < 32; i++) await guarded('https://provider.example/responses/input_tokens', request);
      const replaced = await runLiveBudgetFetch(path, transport, hosts);
      await assert.rejects(replaced('https://provider.example/responses/input_tokens', request), /Token-count request allowance exhausted/);
      await assert.rejects(replaced('https://provider.example/responses', request), /Explicit bounded physical output/);
      await replaced('https://provider.example/responses', { method: 'POST', body: JSON.stringify({ max_output_tokens: 128 }) });
      await assert.rejects(replaced('https://provider.example/responses', { method: 'POST', body: JSON.stringify({ max_output_tokens: 128 }) }), /request count exhausted/);
      assert.equal(calls, 33);
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')),
        { limit: 1, physicalRequests: 1, reservedOutputTokens: 128, tokenCountRequests: 32 });
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-count-budget-test-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('requires an explicit larger input bound without increasing the physical-call or output allowance', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-result-input-budget-'));
    const path = join(directory, 'budget.json');
    let calls = 0;
    const transport: typeof fetch = async () => { calls++; return new Response('{}'); };
    const hosts = new Set(['provider.example']);
    const request = { method: 'POST', body: JSON.stringify({ max_output_tokens: 4096, input: 'x'.repeat(70_000) }) };

    try {
      await writeFile(path, JSON.stringify({ limit: 1, physicalRequests: 0, reservedOutputTokens: 0 }));
      const ordinary = await runLiveBudgetFetch(path, transport, hosts);
      await assert.rejects(ordinary('https://provider.example/responses', request), /input is bounded/);
      assert.equal(calls, 0);
      const larger = await runLiveBudgetFetch(path, transport, hosts, { maximumInputBytes: 262144 });
      await larger('https://provider.example/responses', request);
      await assert.rejects(larger('https://provider.example/responses', request), /request count exhausted/);
      assert.equal(calls, 1);
      assert.equal(JSON.parse(await readFile(path, 'utf8')).reservedOutputTokens, 4096);
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-result-input-budget-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reserves every live transport attempt before dispatch and preserves its count across ambiguous failures and replacement', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-budget-test-'));
    const path = join(directory, 'budget.json');

    try {
      await writeFile(path, JSON.stringify({ limit: 2, physicalRequests: 0, reservedOutputTokens: 0 }));
      let calls = 0;
      const transport = (async () => {
        calls++;
        assert.equal(JSON.parse(await readFile(path, 'utf8')).physicalRequests, calls);

        throw new Error('Ambiguous connection failure');
      }) as typeof fetch;
      const request = {
        method: 'POST',
        body: JSON.stringify({ model: 'explicit-model', max_output_tokens: 1024, input: 'owned fixture' })
      };
      const hosts = new Set(['provider.example']);
      const first = await runLiveBudgetFetch(path, transport, hosts);

      await assert.rejects(first('https://provider.example/responses', request), /Ambiguous/);
      const replaced = await runLiveBudgetFetch(path, transport, hosts);

      await assert.rejects(replaced('https://provider.example/responses', request), /Ambiguous/);
      await assert.rejects(replaced('https://provider.example/responses', request), /request count exhausted/);
      assert.equal(calls, 2);
      assert.equal(JSON.parse(await readFile(path, 'utf8')).reservedOutputTokens, 2048);
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-unified-budget-test-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('requires an explicit 64 maximum and reserves exactly 64 concurrent physical attempts before transport', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-explicit-budget-'));
    const path = join(directory, 'budget.json');

    try {
      await writeFile(path, JSON.stringify({ limit: 64, physicalRequests: 0, reservedOutputTokens: 0 }));
      let calls = 0;
      const transport: typeof fetch = async () => {
        calls++;
        // Close this test observation before the next queued Windows rename.
        const persisted = JSON.parse(readFileSync(path, 'utf8'));

        assert(persisted.physicalRequests >= calls && persisted.physicalRequests <= 64);
        assert.equal(persisted.reservedOutputTokens, persisted.physicalRequests * 4096);

        return new Response('{}');
      };
      const hosts = new Set(['provider.example']);

      await assert.rejects(runLiveBudgetFetch(path, transport, hosts));
      const guarded = await runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests: 64 });
      const outcomes = await Promise.allSettled(Array.from({ length: 65 }, () => guarded('https://provider.example/responses', {
        method: 'POST', body: JSON.stringify({ max_output_tokens: 4096 })
      })));
      const firstFailure = outcomes.find(value => value.status === 'rejected');

      assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 64,
        firstFailure?.status === 'rejected' ? String(firstFailure.reason) : undefined);
      assert.equal(outcomes.filter(value => value.status === 'rejected').length, 1);
      assert.equal(calls, 64);
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { limit: 64, physicalRequests: 64, reservedOutputTokens: 262144 });
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-unified-explicit-budget-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps default 32 and persisted smaller ledgers authoritative without resetting ambiguous or resumed attempts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-boundaries-'));
    const path = join(directory, 'budget.json'), hosts = new Set(['provider.example']);
    const request = { method: 'POST', body: JSON.stringify({ max_output_tokens: 1024 }) };
    let calls = 0;
    const transport: typeof fetch = async () => {
      calls++;

      throw new Error('Ambiguous transport result');
    };

    try {
      for (const limit of [33, 64]) {
        const bytes = JSON.stringify({ limit, physicalRequests: 0, reservedOutputTokens: 0 });

        await writeFile(path, bytes);
        await assert.rejects(runLiveBudgetFetch(path, transport, hosts));
        await assert.rejects(runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests: 32 }));
        assert.equal(await readFile(path, 'utf8'), bytes);
      }

      await writeFile(path, JSON.stringify({ limit: 32, physicalRequests: 31, reservedOutputTokens: 31744 }));
      const original = await runLiveBudgetFetch(path, transport, hosts);

      await assert.rejects(original('https://provider.example/responses', request), /Ambiguous/);
      await assert.rejects(original('https://provider.example/responses', request), /request count exhausted/);
      const stillOriginal = await runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests: 64 });

      await assert.rejects(stillOriginal('https://provider.example/responses', request), /request count exhausted/);
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { limit: 32, physicalRequests: 32, reservedOutputTokens: 32768 });
      assert.equal(calls, 1);
      await writeFile(path, JSON.stringify({ limit: 64, physicalRequests: 63, reservedOutputTokens: 64512 }));
      const extended = await runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests: 64 });

      await assert.rejects(extended('https://provider.example/responses', request), /Ambiguous/);
      const resumed = await runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests: 64 });

      await assert.rejects(resumed('https://provider.example/responses', request), /request count exhausted/);
      assert.equal(calls, 2);
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { limit: 64, physicalRequests: 64, reservedOutputTokens: 65536 });
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-unified-boundaries-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects malformed explicit maxima, over-limit ledgers and invalid counters without dispatch or ledger changes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-invalid-budget-'));
    const path = join(directory, 'budget.json'), hosts = new Set(['provider.example']);
    let calls = 0;
    const transport: typeof fetch = async () => {
      calls++;

      return new Response('{}');
    };

    try {
      const valid = JSON.stringify({ limit: 32, physicalRequests: 0, reservedOutputTokens: 0 });

      await writeFile(path, valid);

      for (const maximumPhysicalRequests of [0, 31, 33, 63, 65, -1, 64.5, NaN, Infinity, '64', null])
        await assert.rejects(runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests } as never));

      assert.equal(await readFile(path, 'utf8'), valid);

      for (const ledger of [
        { limit: 65, physicalRequests: 0 }, { limit: 0, physicalRequests: 0 }, { limit: 64, physicalRequests: -1 },
        { limit: 64, physicalRequests: 65 }, { limit: 64, physicalRequests: 0.5 }, { limit: '64', physicalRequests: 0 }
      ]) {
        const bytes = JSON.stringify({ ...ledger, reservedOutputTokens: 0 });

        await writeFile(path, bytes);
        await assert.rejects(runLiveBudgetFetch(path, transport, hosts, { maximumPhysicalRequests: 64 }));
        assert.equal(await readFile(path, 'utf8'), bytes);
      }

      assert.equal(calls, 0);
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-unified-invalid-budget-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('retains output4096 and selected-host POST fences while unrelated requests pass unchanged', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-host-budget-'));
    const path = join(directory, 'budget.json'), hosts = new Set(['provider.example']);
    const seen: Array<{ input: Parameters<typeof fetch>[0]; init: Parameters<typeof fetch>[1] }> = [];

    try {
      await writeFile(path, JSON.stringify({ limit: 64, physicalRequests: 0, reservedOutputTokens: 0 }));
      const guarded = await runLiveBudgetFetch(path, async (input, init) => {
        seen.push({ input, init });

        return new Response('{}');
      }, hosts,
        { maximumPhysicalRequests: 64 });
      const init = { method: 'POST', body: 'unrelated body' };

      await guarded('http://127.0.0.1:1234/local', init);
      await guarded('https://provider.example/models', { method: 'GET' });
      assert.equal(seen[0].input, 'http://127.0.0.1:1234/local');
      assert.equal(seen[0].init, init);
      assert.equal(JSON.parse(await readFile(path, 'utf8')).physicalRequests, 0);
      await assert.rejects(guarded('https://provider.example/responses', { method: 'POST', body: JSON.stringify({ max_output_tokens: 4097 }) }), /bounded physical output/);
      await guarded('https://provider.example/responses', { method: 'POST', body: JSON.stringify({ max_output_tokens: 4096 }) });
      assert.equal(seen.length, 3);
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { limit: 64, physicalRequests: 1, reservedOutputTokens: 4096 });
    } finally {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-unified-host-budget-'));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
