import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { openLongevitySqlite } from '../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';

type Row = Record<string, unknown>;
const execute = promisify(execFile);
const enabled = process.env.GAIA_RUN_RESULT_BUDGET_LIVE === 'true';

(enabled ? describe : describe.skip)('Token-aware result delivery (isolated live Azure)', function () {
  this.timeout(900_000);

  it('completes eight workers and proves the selected complete-result or reference projection', async () => {
    const mode = process.env.GAIA_RESULT_BUDGET_CASE;
    const head = process.env.GAIA_RESULT_BUDGET_FROZEN_HEAD;
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    assert(mode === 'ample' || mode === 'constrained', 'Select one independently bounded campaign');
    assert(head && /^[a-f0-9]{40}$/.test(head));
    assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), head);
    assert.equal((await execute('git', ['status', '--porcelain'], { cwd: root, windowsHide: true })).stdout.trim(), '');
    const keys = ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'];
    assert(keys.every(key => process.env[key]), 'The selected live provider credentials are required');
    const directory = await mkdtemp(join(tmpdir(), 'gaia-result-budget-live-'));
    const ledgerPath = join(directory, 'physical-requests.json');
    await writeFile(ledgerPath, JSON.stringify({ limit: 32, physicalRequests: 0, reservedOutputTokens: 0 }));
    const fixture = await startSubagentBackendFixture({
      profile: 'standalone', liveProvider: 'azure', model: 'azure/gpt-6.1-sol',
      providerEnvironment: { ...Object.fromEntries(keys.map(key => [key, process.env[key]!])),
        AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: ledgerPath, AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '4096' },
      modelRequestLimit: 32, startupTimeoutMs: 300_000, preserveFailureArtifacts: true,
      subagentPolicy: { maxConcurrent: 8, maxTotal: 16 }, resultBudgetQualification: true,
    });
    const evidence: Row = { head, mode, result: 'running', directory: fixture.diagnosticsDirectory,
      startedAt: new Date().toISOString(), billingVerified: false };
    let parentId: string | undefined;
    console.info(JSON.stringify({ case: mode, receiptDirectory: directory, fixtureDirectory: fixture.diagnosticsDirectory }));

    try {
      const conversation = await request('/conversations', {
        title: `Disposable ${mode} result-budget verification`, model: 'azure/gpt-6.1-sol', delegation: { enabled: true },
      });
      const created = await request('/runs', {
        conversationId: conversation.id, model: 'azure/gpt-6.1-sol', tools: [],
        settings: { maxTokens: 4096, reasoningEffort: 'low' }, providerStreamingEnabled: mode === 'ample',
        execution: { context: { mode: 'auto', contextWindowTokens: mode === 'ample' ? 196608 : 120000 } },
        content: [{ type: 'text', text: assignment() }],
      }, 202);
      parentId = String(created.runId);
      evidence.parentId = parentId;
      const end = Date.now() + 480_000;
      let completed = false;

      while (Date.now() < end) {
        const state = await request(`/runs/${parentId}`);
        if (['completed', 'failed', 'cancelled'].includes(String(state.status))) {
          assert.equal(state.status, 'completed', String(state.errorCode ?? state.status));
          completed = true;
          break;
        }
        assert(!['waiting_for_budget', 'waiting_for_recovery', 'waiting_for_approval'].includes(String(state.statusDetail)),
          `Qualification needs attention: ${state.statusDetail}`);
        await delay(1500);
      }

      assert(completed, 'The bounded campaign must complete');
      const workers = (await request(`/runs/${parentId}/subagents`)).subagents as Row[];
      assert.equal(workers.length, 8);
      const children: Row[] = [];
      for (const worker of workers) {
        const history = (await request(`/subagents/${worker.id}/runs`)).runs as Row[];
        assert.equal(history.length, 1);
        assert.equal(history[0].status, 'completed');
        children.push(history[0]);
      }
      const response = await request(`/runs/${parentId}/result`);
      const message = response.message as { content?: { type: string; text?: string }[] };
      const finalText = (message.content ?? []).filter(item => item.type === 'text')
        .map(item => item.text ?? '').join('\n').replaceAll('*', '');
      for (let i = 1; i <= 8; i++) assert(new RegExp(`Budget\\s*${i}\\b`, 'i').test(finalText));
      const observations = (await readFile(join(fixture.diagnosticsDirectory, 'result-budget-observations.jsonl'), 'utf8'))
        .trim().split('\n').map(line => JSON.parse(line) as Row).filter(row => row.runId === parentId);
      const results = observations.flatMap(row => row.results as Row[]);
      assert(observations.every(row => Number(row.counted) < Number(row.trigger)));
      const large = results.filter(row => row.toolName === 'subagent_wait' && Number(row.canonicalCharacters) > 32768);
      assert(large.length, 'Real worker results must exceed the former inline threshold');
      if (mode === 'ample') assert(large.some(row => row.complete === true), 'A complete large result must reach the provider');
      else {
        assert(large.some(row => row.truncated === true), 'The constrained batch must exercise references');
        assert(results.some(row => row.toolName === 'run_tool_result_read' && row.complete === true), 'Retained pages must reach the provider');
        const total = Number(large.find(row => row.truncated === true)!.canonicalCodePoints);
        const pages = results.filter(row => row.toolName === 'run_tool_result_read' && row.complete === true)
          .map(row => row.page as Row).filter(page => Number(page?.totalCharacters) === total)
          .sort((a, b) => Number(a.offset) - Number(b.offset));
        let covered = 0;
        for (const page of pages) {
          assert(Number(page.offset) <= covered, 'The retained read must not skip a page');
          covered = Math.max(covered, Number(page.nextOffset));
        }
        assert.equal(covered, total, 'Every character of the retained join must reach the provider');
      }
      const database = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });
      try {
        const reservations = (database.prepare('SELECT rootRunId,actualUsage FROM subagent_usage_reservations').all() as Row[])
          .filter(row => row.rootRunId === parentId);
        assert(reservations.length >= 10);
        assert(reservations.every(row => {
          const usage = typeof row.actualUsage === 'string' ? JSON.parse(row.actualUsage) : row.actualUsage as Row;
          return usage && Number.isSafeInteger(usage.inputTokens) && Number.isSafeInteger(usage.outputTokens);
        }), 'All actual inference usage must settle');
        evidence.reservations = reservations;
      } finally { database.close(); }
      Object.assign(evidence, { result: 'passed', children: children.map(child => child.id), observations });
    } catch (error) {
      evidence.result = 'failed';
      evidence.failure = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      try {
        if (parentId) {
          const state = await request(`/runs/${parentId}`);
          if (!['completed', 'failed', 'cancelled'].includes(String(state.status))) await request(`/runs/${parentId}/cancel`, {});
        }
      } finally {
        evidence.transportBudget = JSON.parse(await readFile(ledgerPath, 'utf8'));
        evidence.finishedAt = new Date().toISOString();
        await writeFile(join(directory, 'receipt.json'), JSON.stringify(evidence, null, 2));
        await fixture.close({ preserveDirectory: true });
      }
    }

    async function request(path: string, body?: unknown, expected = 200): Promise<Row> {
      const response = await fixture.request(path, body);
      assert.equal(response.status, expected, `HTTP ${path}`);
      return response.value;
    }
  });
});

function assignment(): string {
  return 'Spawn exactly eight independent subagents named Budget 1 through Budget 8, in one batch before waiting. '
    + 'Each worker must write an 800-950 word conceptual review checklist for one separate topic: checkpoint recovery, '
    + 'approval ownership, request idempotency, queue fairness, token accounting, retained worker context, cancellation propagation, voice reconnect. '
    + 'Assign the topics in that order. Each checklist must explain invariants and concrete failure scenarios with detailed observations. '
    + 'Tell each worker to complete one final response with no progress reports, no follow-ups and no external tools. '
    + 'This is conceptual writing only, not an inspection of real systems. Wait for all eight workers using subagent_wait. '
    + 'When subagent_wait returns a truncated result, use its exact retained result reference with run_tool_result_read '
    + 'to inspect every page before answering. Do not substitute subagent_inspect, which is an activity view rather than the complete retained result. '
    + 'Return eight short summaries explicitly labelled Budget 1 through Budget 8. Do not spawn replacement workers or answer their assignments yourself.';
}
