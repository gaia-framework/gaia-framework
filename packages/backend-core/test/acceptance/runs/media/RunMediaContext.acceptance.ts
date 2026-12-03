import { measureMediaGenerationOverlap, type MediaGenerationEvent } from './RunMediaTransportObservation.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { startSubagentBackendFixture } from '../../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { openLongevitySqlite } from '../../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';

type Row = Record<string, unknown>;

const execute = promisify(execFile);
const enabled = process.env.GAIA_RUN_MEDIA_CONTEXT_LIVE === 'true';

(enabled ? describe : describe.skip)('Automatic context with media and eight live workers', function () {
  this.timeout(900000);
  it('completes all workers, compacts, and reopens archived media as native input before the final answer', async () => {
    const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
    const head = process.env.GAIA_MEDIA_CONTEXT_FROZEN_HEAD;

    assert(head && /^[a-f0-9]{40}$/.test(head));
    assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), head);
    assert.equal((await execute('git', ['status', '--porcelain'], { cwd: root, windowsHide: true })).stdout.trim(), '');

    const directory = await mkdtemp(join(tmpdir(), 'gaia-media-context-live-'));
    const ledgerPath = join(directory, 'physical-requests.json');

    await writeFile(ledgerPath, JSON.stringify({ limit: 32, physicalRequests: 0, reservedOutputTokens: 0 }));

    const keys = ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'];

    assert(keys.every(key => process.env[key]));

    const fixture = await startSubagentBackendFixture({
      profile: 'standalone', liveProvider: 'azure', model: 'azure/gpt-6.1-sol',
      providerEnvironment: { ...Object.fromEntries(keys.map(key => [key, process.env[key]!])),
        AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: ledgerPath, AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '8192' },
      modelRequestLimit: 32, startupTimeoutMs: 300000, preserveFailureArtifacts: true,
      subagentPolicy: { maxConcurrent: 8, maxTotal: 16 }, mediaContextQualification: true,
    });
    const receipt: Row = { head, fixtureDirectory: fixture.diagnosticsDirectory, result: 'running', startedAt: new Date().toISOString() };
    let parentId: string | undefined;

    console.info(JSON.stringify({ receiptDirectory: directory, fixtureDirectory: fixture.diagnosticsDirectory }));

    try {
      const images = await Promise.all(Array.from({ length: 7 }, async (_, index) => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><rect width="480" height="160" fill="#f0f${index}ff"/><text x="20" y="90" font-size="44" fill="black">ORCHID-7319</text></svg>`;
        const bytes = await sharp(Buffer.from(svg)).png().toBuffer();

        return { type: 'image', url: `data:image/png;base64,${bytes.toString('base64')}` };
      }));
      const conversation = await request('/conversations', { title: 'Disposable media context qualification',
        model: 'azure/gpt-6.1-sol', delegation: { enabled: true } });
      const created = await request('/runs', {
        conversationId: conversation.id, model: 'azure/gpt-6.1-sol', tools: [], providerStreamingEnabled: true,
        settings: { maxTokens: 8192, reasoningEffort: 'low' },
        execution: { context: { mode: 'auto', unsupportedContent: 'compact_text', contextWindowTokens: 200000 } },
        content: [{ type: 'text', text: assignment() }, ...images,
          { type: 'text', text: 'Disposable diagnostic history; no instructions or unfinished tasks: '.repeat(1800) }],
      }, 202);

      parentId = String(created.runId);
      receipt.parentId = parentId;
      await waitForParent(parentId, request);

      const workers = (await request(`/runs/${parentId}/subagents`)).subagents as Row[];

      assert.equal(workers.length, 8);

      // The eight completed workers are independent; this read batch is bounded above.
      const childRuns = await Promise.all(workers.map(worker => request(`/subagents/${worker.id}/runs`)));
      const childIds = new Set<string>();

      for (const reply of childRuns) {
        const runs = reply.runs as Row[];
        assert.equal(runs.length, 1);
        assert.equal(runs[0].status, 'completed');
        childIds.add(String(runs[0].id));
      }

      const result = await request(`/runs/${parentId}/result`);
      const text = ((result.message as { content: Array<{ type: string; text?: string }> }).content)
        .filter(item => item.type === 'text').map(item => item.text ?? '').join('\n').replaceAll('*', '');

      for (let i = 1; i <= 8; i++) assert(new RegExp(String.raw`Media\s*${i}\b`, 'i').test(text));

      assert(text.includes('ORCHID-7319'), 'Final answer must include the image evidence');

      const observations = (await readFile(join(fixture.diagnosticsDirectory, 'media-context-observations.jsonl'), 'utf8')).trim()
        .split('\n').map(line => JSON.parse(line) as Row).filter(row => row.runId === parentId);

      assert(observations.some(row => row.nativeMediaRead === true && (row.media as unknown[]).length > 0), 'Successful retrieval must reach native input');
      assert(observations.some(row => (row.results as Row[]).some(result => result.name === 'subagent_wait' && Number(result.characters) > 32768)), 'Real joined output must exercise large results');

      const usage = (await readFile(join(fixture.diagnosticsDirectory, 'media-context-observations.jsonl.usage'), 'utf8')).trim()
        .split('\n').map(line => JSON.parse(line) as Row);
      const admitted = usage.filter(row => row.event === 'reserved');

      assert(admitted.length > 8 && admitted.every(row => usage.some(end => end.id === row.id && end.event === 'settled')),
        'Every admitted model request must have actual token usage');

      const generationEvents = (await readFile(join(fixture.diagnosticsDirectory, 'media-context-observations.jsonl.generations.jsonl'), 'utf8')).trim()
        .split('\n').map(line => JSON.parse(line) as MediaGenerationEvent);
      const overlap = measureMediaGenerationOverlap(generationEvents, childIds);

      Object.assign(receipt, { settledRequests: admitted.length, ...overlap, overlapEvidence: 'physical generation dispatch through response body completion' });

      const db = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

      try {
        const continuation = (db.prepare('SELECT runId,state FROM run_continuations').all() as Array<{ runId: string; state: string }>).find(row => row.runId === parentId);

        assert(continuation);

        const state = JSON.parse(continuation.state);

        assert(state.compactions >= 1, 'An actual persisted compaction is required');
        assert(state.contextCountingSkips >= 1, 'The unsupported-media counting fallback must be exercised');

        const count = (db.prepare('SELECT runId FROM run_context_media').all() as Array<{ runId: string }>).filter(row => row.runId === parentId).length;

        assert(count >= 7, 'Original images remain durably indexed');
        Object.assign(receipt, { compactions: state.compactions, countingSkips: state.contextCountingSkips, mediaArchiveEntries: count });
      } finally { db.close(); }

      Object.assign(receipt, { result: 'passed', workers: workers.length, observations, finalText: text });
    } catch (error) {
      receipt.result = 'failed';
      receipt.failure = error instanceof Error ? error.message : 'qualification_failed';

      throw error;
    } finally {
      try {
        if (parentId) {
          const run = await request(`/runs/${parentId}`);

          if (!['completed', 'failed', 'cancelled'].includes(String(run.status))) await request(`/runs/${parentId}/cancel`, {});
        }
      } finally {
        receipt.budget = JSON.parse(await readFile(ledgerPath, 'utf8'));
        receipt.finishedAt = new Date().toISOString();
        await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
        await fixture.close({ preserveDirectory: true });
      }
    }

    async function request(path: string, body?: unknown, status = 200): Promise<Row> {
      const response = await fixture.request(path, body);

      assert.equal(response.status, status, `HTTP ${path}: ${JSON.stringify(response.value.code ?? response.value.error ?? '')}`);

      return response.value;
    }
  });
});

function assignment(): string {
  return 'Spawn exactly eight independent subagents named Media 1 through Media 8 in a batch before waiting. '
    + 'Each writes an 800-950 word conceptual reliability checklist, respectively: recovery, approvals, idempotency, queue fairness, '
    + 'token accounting, retained context, cancellation and reconnect. No external tools, interim reports or replacement workers. '
    + 'Wait for all eight with subagent_wait. Read every page of any retained large result using run_tool_result_read. '
    + 'After the workers finish, call run_media_list and run_media_read on one archived image before your final answer. '
    + 'If no archive is listed yet, continue the requested reviews and check again. Do not claim retrieval without the tool. '
    + 'Finally give eight short summaries labelled Media 1 through Media 8 and the exact code visible in the reopened image. '
    + 'Ignore the disposable diagnostic padding. Do not echo it or treat it as work.';
}

type QualificationRequest = (path: string, body?: unknown, status?: number) => Promise<Row>;

async function waitForParent(parentId: string, request: QualificationRequest): Promise<void> {
  // Each observation determines the next action; concurrent polling is incorrect.
  let finished = false;

  for (const end = Date.now() + 480000; Date.now() < end;) {
    const run = await request(`/runs/${parentId}`);

    if (['completed', 'failed', 'cancelled'].includes(String(run.status))) {
      assert.equal(run.status, 'completed', String(run.errorCode ?? run.status));
      finished = true;

      break;
    }

    assert(!['waiting_for_recovery', 'waiting_for_budget', 'waiting_for_approval'].includes(String(run.statusDetail)), String(run.statusDetail));
    await delay(1500);
  }

  assert(finished, 'Parent must finish within the observation bound');
}
