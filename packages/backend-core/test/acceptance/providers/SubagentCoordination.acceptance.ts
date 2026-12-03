import { verifyCoordination, type CoordinationEvent } from './support/CoordinationEvidence.ts';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import type Database from 'better-sqlite3';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { getBundledSubagentPromptTemplates } from '../../../src/core/infrastructure/prompts/GaiaPromptTemplateLoader.js';

const enabled = process.env.GAIA_RUN_SUBAGENT_COORDINATION_ACCEPTANCE === 'true';
const model = 'azure/gpt-6.1-sol';
type Row = Record<string, unknown>;

(enabled ? describe : describe.skip)('Live subagent file coordination', function () {
  this.timeout(600_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let parentId: string | undefined;
  let completed = false;

  after(async () => {
    try {
      if (fixture && parentId && !completed) await fixture.request(`/runs/${parentId}/cancel`, {});
    } finally {
      await fixture?.close({ preserveDirectory: true });
    }
  });

  it('coordinates shared edits, a dependent assignment and a saved specialist through actual Runs', async () => {
    const budgetPath = process.env.GAIA_COORDINATION_BUDGET_PATH;

    assert(budgetPath, 'Explicit fresh persistent request ledger required');
    const budget = JSON.parse(await readFile(budgetPath, 'utf8')) as { limit: number; physicalRequests: number };

    assert.equal(budget.limit, 32);
    assert.equal(budget.physicalRequests, 0, 'Do not reuse a previous live campaign');
    const environment: Record<string, string> = { AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: budgetPath,
      AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '4096' };

    for (const key of ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY']) {
      assert(process.env[key], `Missing ${key}`);
      environment[key] = process.env[key]!;
    }

    fixture = await startSubagentBackendFixture({ profile: 'standalone', liveProvider: 'azure', model,
      providerEnvironment: environment, coordinationQualification: true, modelRequestLimit: 32,
      startupTimeoutMs: 300_000, preserveFailureArtifacts: true,
      subagentPolicy: { maxConcurrent: 3, maxTotal: 3, maxAdmissions: 6, maxTaskDurationMs: 300_000 } });
    console.info(JSON.stringify({ diagnosticsDirectory: fixture.diagnosticsDirectory, stage: 'ready' }));
    const specialistInstructions = 'Complete the assigned JSON editing task. In specialist.json include reviewedBy equal to specialist-approved. End your report with specialist-approved.';
    const specialist = await fixture.request('/assistants', { name: 'Coordination specialist', description: 'Disposable fixture specialist',
      model, instructions: specialistInstructions, tools: [{ name: 'coordination_workspace' }] });

    assert.equal(specialist.status, 200);
    const conversation = await fixture.request('/conversations', { title: 'Isolated shared-file coordination', model, delegation: { enabled: true } });

    assert.equal(conversation.status, 200);
    const started = await fixture.request('/runs', { conversationId: conversation.value.id, model,
      tools: [{ name: 'coordination_workspace' }], settings: { maxTokens: 4096 }, providerStreamingEnabled: true,
      content: [{ type: 'text', text: assignment(String(specialist.value.id)) }] });

    assert.equal(started.status, 202);
    parentId = String(started.value.runId);
    await requireCompleted(fixture, parentId);
    const workers = (await fixture.request(`/runs/${parentId}/subagents`)).value.subagents as Row[];

    assert.equal(workers.length, 3);
    const childWorkers = new Map<string, string>();

    // Inspect the bounded worker set sequentially to keep diagnostics attributable.
    for (const worker of workers) {
      const runs = (await fixture.request(`/subagents/${worker.id}/runs`)).value.runs as Row[];

      assert(runs.length >= 1);
      for (const run of runs) {
        assert.equal(run.status, 'completed');
        childWorkers.set(String(run.id), String(worker.id));
      }
    }

    const events = (await readFile(join(fixture.diagnosticsDirectory, 'coordination-events.jsonl'), 'utf8'))
      .trim().split('\n').map(line => JSON.parse(line) as CoordinationEvent);
    verifyCoordination(events, childWorkers, parentId);
    const childIds = new Set(childWorkers.keys());

    verifyCapturedInstructions(fixture.diagnosticsDirectory, childIds, specialistInstructions);
    const result = (await fixture.request(`/runs/${parentId}/result`)).value;
    const message = result.message as { content?: Array<{ type: string; text?: string }> };
    const text = message.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') ?? '';

    assert.match(text, /40/);
    assert.match(text, /specialist-approved/);
    completed = true;
    await writeFile(join(fixture.diagnosticsDirectory, 'coordination-receipt.json'), JSON.stringify({ passed: true,
      parentId, children: [...childIds], model, events, finalText: text,
      budget: JSON.parse(await readFile(budgetPath, 'utf8')), billingVerified: false }, null, 2), { flag: 'wx' });
    console.info(JSON.stringify({ passed: true, parentId, workers: workers.length, evidence: fixture.diagnosticsDirectory }));
  });
});

function assignment(specialistId: string): string {
  return `Use exactly three workers to edit the scratch JSON files; do not make their edits yourself. `
    + 'Producer creates producer.json with exactly {"value":17}, and adds producer:17 to shared.json preserving its existing fields. '
    + `The second worker must use saved Assistant ${specialistId}; it creates specialist.json with value:23 and adds specialist:23 to the same shared.json, preserving its existing fields. `
    + 'Integrator derives total from both workers\' saved value files and creates derived.json containing exactly {"total":40}. '
    + 'The shared original retained field must survive. Coordinate these assignments and their dependencies appropriately. '
    + 'After all three workers finish, inspect the combined files, invoke coordination_validate yourself, and report the total, specialist marker and actual validation result.';
}

async function requireCompleted(fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>, runId: string): Promise<void> {
  const deadline = Date.now() + 300_000;

  while (Date.now() < deadline) {
    const response = await fixture.request(`/runs/${runId}`);

    assert.equal(response.status, 200);
    if (['completed', 'failed', 'cancelled'].includes(String(response.value.status))) {
      assert.equal(response.value.status, 'completed', `Parent terminated: ${String(response.value.errorCode)}`);
      return;
    }
    // Poll serially: overlapping requests cannot advance the terminal-state deadline.
    await delay(1000);
  }
  assert.fail('Live coordination exceeded the observation deadline');
}

function verifyCapturedInstructions(directory: string, childIds: Set<string>, specialist: string): void {
  const ReadonlyDatabase = createRequire(import.meta.url)('better-sqlite3') as new (
    filename: string, options: { readonly: true; fileMustExist: true },
  ) => Database;
  const db = new ReadonlyDatabase(join(directory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

  try {
    const prompts = getBundledSubagentPromptTemplates();
    const captured = [...childIds].map(id => {
      const row = db.prepare('SELECT payload FROM run_execution_snapshots WHERE runId = ?').get(id) as { payload: string };

      assert(row, 'Actual child instruction snapshot required');
      const input = JSON.parse(row.payload) as { instructions: string };

      assert(input.instructions.includes(prompts.childCoordination));
      return input.instructions;
    });

    assert(captured.some(instructions => instructions.startsWith(specialist + '\n\n')));
  } finally {
    db.close();
  }
}
