import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { openLongevitySqlite } from '../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';
import type { RunLiveRequestBudget } from './RunLiveRequestBudget.ts';

const enabled = process.env.GAIA_RUN_UNIFIED_LIVE_QUALIFICATION === 'true';
const execute = promisify(execFile);
type Row = Record<string, unknown>;

(enabled ? describe : describe.skip)('Run default Run API qualification (authenticated live provider)', function() {
  this.timeout(600000);
  it('completes a default short task and delegated worker continuation within one authorized physical request budget', async () => {
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const expected = process.env.GAIA_UNIFIED_FROZEN_HEAD;

    assert(expected && /^[a-f0-9]{40}$/.test(expected));
    assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), expected);
    assert.equal((await execute('git', ['status', '--porcelain'], { cwd: root, windowsHide: true })).stdout.trim(), '');
    const provider = process.env.GAIA_UNIFIED_LIVE_PROVIDER;
    const model = process.env.GAIA_UNIFIED_LIVE_MODEL;
    const limit = Number(process.env.GAIA_UNIFIED_LIVE_AUTHORIZED_REQUESTS);

    assert(provider === 'openai' || provider === 'azure', 'Select one configured provider explicitly');
    assert(model?.startsWith(`${provider}/`), 'Select the explicit model');
    assert(Number.isSafeInteger(limit) && limit >= 6 && limit <= 32, 'Authorize a bounded physical request count');
    const keys = provider === 'openai' ? ['OPENAI_API_KEY'] : ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'];

    assert(keys.every(key => process.env[key]), 'Selected configured provider credentials are required');
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-live-'));
    const budgetPath = process.env.GAIA_UNIFIED_LIVE_BUDGET_PATH ?? join(directory, 'physical-requests.json');

    if (!process.env.GAIA_UNIFIED_LIVE_BUDGET_PATH)
      await writeFile(budgetPath, JSON.stringify({ limit, physicalRequests: 0, reservedOutputTokens: 0 } satisfies RunLiveRequestBudget));
    else {
      const existing = JSON.parse(await readFile(budgetPath, 'utf8')) as RunLiveRequestBudget;

      assert.equal(existing.limit, limit, 'A retry must preserve the original campaign authorization');
      assert(existing.physicalRequests < limit, 'No authorized physical attempts remain');
    }

    const compactionOnly = process.env.GAIA_UNIFIED_LIVE_COMPACTION_ONLY === 'true';

    assert(!compactionOnly || provider === 'azure', 'The failed compaction retry requires the original Azure provider');
    const priorReceiptPath = process.env.GAIA_UNIFIED_LIVE_PRIOR_RECEIPT;

    if (compactionOnly) {
      assert(process.env.GAIA_UNIFIED_LIVE_BUDGET_PATH && priorReceiptPath, 'A retry requires the preserved campaign ledger and prior receipt');
      const prior = JSON.parse(await readFile(priorReceiptPath, 'utf8')) as Row;
      const ledger = JSON.parse(await readFile(budgetPath, 'utf8')) as RunLiveRequestBudget;

      assert.equal(prior.provider, provider);
      assert.equal(prior.model, model);
      assert.equal(resolve(String(prior.physicalBudgetPath)), resolve(budgetPath));
      const receiptBudget = prior.transportBudget as RunLiveRequestBudget;

      assert.equal(receiptBudget.limit, limit);
      assert(Number.isSafeInteger(ledger.physicalRequests) && ledger.physicalRequests >= 0 && ledger.physicalRequests < limit);
      assert.equal(ledger.physicalRequests, receiptBudget.physicalRequests, 'A retry cannot replenish or drop prior physical attempts');
      assert.equal(ledger.reservedOutputTokens, receiptBudget.reservedOutputTokens);
    }

    const fixture = await startSubagentBackendFixture({
      profile: 'standalone',
      liveProvider: provider,
      model,
      providerEnvironment: {
        ...Object.fromEntries(keys.map(key => [key, process.env[key]!])),
        [`${provider.toUpperCase()}_UNIFIED_QUALIFICATION_BUDGET_PATH`]: budgetPath
      },
      startupTimeoutMs: 300000,
      modelRequestLimit: Math.min(32, limit),
      preserveFailureArtifacts: true,
      liveCompactionQualification: provider === 'azure'
    });
    const tracked: string[] = [];
    const evidence: Row = {
      candidateHead: expected,
      provider,
      model,
      result: 'running',
      physicalBudgetPath: budgetPath,
      fixtureDirectory: fixture.diagnosticsDirectory,
      billingVerified: false,
      compactionOnly,
      globalContextMode: 'disabled',
      explicitCompactionTaskContextMode: 'auto',
      priorReceiptPath,
      startedAt: new Date().toISOString()
    };

    console.info('Run live qualification started:', JSON.stringify({
      directory,
      fixtureDirectory: fixture.diagnosticsDirectory,
      provider,
      model,
      authorizedPhysicalRequests: limit
    }));

    try {
      if (!compactionOnly) {
        const short = await start('Reply exactly UNIFIED-SHORT-OK.', false);

        assert.equal((await terminal(short)).status, 'completed');
        const shortExecution = await request(`/runs/${short}/execution`);

        assert.equal((shortExecution.settings as Row).version, 1);
        assert.equal((shortExecution.settings as Row).maxToolCallRounds, null);
        assert(JSON.stringify((await request(`/runs/${short}/result`)).message).includes('UNIFIED-SHORT-OK'));
        const marker = `unified-${randomUUID()}`;
        const parent = await start(`Spawn exactly one worker. Ask it to remember ${marker} and calculate 17 times 23. Wait for its result. `
          + 'Then send the same retained worker this follow-up without repeating the marker: What marker did I ask you to remember, and what is 19 times 11? '
          + 'Wait for that result and answer with the marker and both products. Use the delegation tools; do not solve the assignment yourself.', true);

        assert.equal((await terminal(parent)).status, 'completed');
        const workers = (await request(`/runs/${parent}/subagents`)).subagents as Row[];

        assert.equal(workers.length, 1);
        const history = (await request(`/subagents/${workers[0].id}/runs`)).runs as Row[];

        assert.equal(history.length, 2);
        assert(history.every(run => run.status === 'completed' && run.parentRunId === parent));
        const result = JSON.stringify((await request(`/runs/${parent}/result`)).message);

        for (const expectedText of [marker, '391', '209'])
          assert(result.includes(expectedText));

        const execution = await request(`/runs/${parent}/execution`);

        assert.equal((execution.settings as Row).version, 1);
        assert(Number((execution.sharedBudget as Row).modelRequestCount) >= 3);
        evidence.journeys = { short, parent, worker: workers[0].id, children: history.map(run => run.id), execution };
      }

      if (provider === 'azure') {
        const compactConversation = await request('/conversations', { title: 'Disposable calibrated text compaction', model });
        const marker = `compact-${randomUUID()}`;
        const login = await fetch(`${fixture.base}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
          body: JSON.stringify(fixture.credentials),
          signal: AbortSignal.timeout(15000)
        });

        assert.equal(login.status, 200);
        const auth = await login.json() as { csrfToken: string };
        const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
        const messages = [`Critical retained resource identifier: ${marker}. Preserve it exactly when summarizing. `
          + 'Historical completed task note: the blue archive is verified. '.repeat(230),
        ...Array.from({ length: 7 }, (_, index) => `Recent note ${index}: no new work; retain the original resource identifier.`)];

        for (const text of messages) {
          const response = await fetch(`${fixture.base}/api/v1/conversations/${compactConversation.id}/messages`, {
            method: 'POST',
            headers: {
              cookie,
              origin: fixture.base,
              'content-type': 'application/json',
              'x-gaia-client': 'gaia-web',
              'x-gaia-csrf': auth.csrfToken
            },
            body: JSON.stringify({ content: [{ type: 'text', text }] }),
            signal: AbortSignal.timeout(15000)
          });

          assert.equal(response.status, 200);
          await response.arrayBuffer();
        }

        const compact = await request('/runs', {
          conversationId: compactConversation.id,
          model,
          tools: [],
          settings: { maxTokens: 4096 },
          content: [{
            type: 'text',
            text: 'Reply with only the exact original resource identifier from the oldest retained history.'
          }],
          execution: { context: { mode: 'auto', contextWindowTokens: 65536, triggerRatio: 0.5, targetRatio: 0.35 } }
        }, 202);
        const compactId = String(compact.runId);

        tracked.push(compactId);
        assert.equal((await terminal(compactId)).status, 'completed');
        const compactExecution = await request(`/runs/${compactId}/execution`);

        assert(Number(compactExecution.compactions) >= 1, 'Actual persisted compaction is required');
        const compactResult = await request(`/runs/${compactId}/result`);

        assert(JSON.stringify(compactResult.message).includes(marker));
        const calibration = (await readFile(join(fixture.diagnosticsDirectory, 'unified-compaction-calibration.jsonl'), 'utf8'))
          .trim().split('\n').map(line => JSON.parse(line) as Row).find(row => row.runId === compactId);

        assert(calibration && calibration.countedWithProductionAdapter === true);
        assert(Number(calibration.counted) >= Number(calibration.trigger) && Number(calibration.counted) <= Number(calibration.usable));
        const db = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });
        let reservations: Row[];

        try {
          reservations = db.prepare(`SELECT id, "actualUsage" FROM subagent_usage_reservations WHERE "runId" = '${compactId}'`).all() as Row[];
        }
        finally {
          db.close();
        }

        assert(reservations.length >= 2, 'Both summary and final generation are charged');
        assert(reservations.every(row => {
          const usage = typeof row.actualUsage === 'string' ? JSON.parse(row.actualUsage) : row.actualUsage;

          return usage && Number.isSafeInteger(usage.inputTokens) && Number.isSafeInteger(usage.outputTokens);
        }), 'Both summary and generation usage must settle');
        evidence.compaction = { compactId, marker, calibration, reservations, execution: compactExecution, result: compactResult };
      }

      evidence.result = 'passed';
    } catch (error) {
      evidence.result = 'failed';
      evidence.failure = error instanceof Error ? error.message : String(error);

      throw error;
    }
    finally {
      for (const id of tracked) {
        const state = (await fixture.request(`/runs/${id}`)).value;

        if (!['completed', 'failed', 'cancelled'].includes(String(state.status))) await fixture.request(`/runs/${id}/cancel`, {});
      }

      evidence.transportBudget = JSON.parse(await readFile(budgetPath, 'utf8'));
      evidence.finishedAt = new Date().toISOString();
      await writeFile(join(directory, 'unified-live-evidence.json'), JSON.stringify(evidence, null, 2));
      await fixture.close({ preserveDirectory: true });
    }

    async function request(route: string, body?: unknown, expectedStatus = 200): Promise<Row> {
      const response = await fixture.request(route, body);

      assert.equal(response.status, expectedStatus, JSON.stringify({ route, response }));

      return response.value;
    }
    async function start(text: string, delegated: boolean): Promise<string> {
      const conversation = await request('/conversations', {
        title: 'Disposable live unified Run qualification',
        model,
        ...(delegated ? { delegation: { enabled: true } } : {})
      });
      const body = {
        conversationId: conversation.id,
        model,
        tools: [],
        providerStreamingEnabled: true,
        settings: { maxTokens: 4096 },
        content: [{ type: 'text', text }]
      };

      assert(!Object.hasOwn(body, 'execution'));
      const run = await request('/runs', body, 202);

      tracked.push(String(run.runId));

      return String(run.runId);
    }
    async function terminal(id: string): Promise<Row> {
      const deadline = Date.now() + 240000;

      while (Date.now() < deadline) {
        const run = await request(`/runs/${id}`);

        if (['completed', 'failed', 'cancelled'].includes(String(run.status))) return run;

        if (run.statusDetail === 'waiting_for_budget') throw new Error('Authorized live request budget exhausted');

        if (run.statusDetail === 'waiting_for_recovery') throw new Error(`Live task requires recovery: ${String(run.errorCode)}`);

        await delay(100);
      }

      throw new Error('Live unified qualification timed out');
    }
  });
});
