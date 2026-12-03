import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { emptyOpenAIAcceptanceLedger, type OpenAIAcceptanceLedger } from './support/SubagentOpenAIRequestBudget.ts';

const enabled = process.env.GAIA_RUN_SUBAGENT_ACCEPTANCE === 'true';
const provider = process.env.GAIA_SUBAGENT_PROVIDER ?? 'azure';
const model = process.env.GAIA_SUBAGENT_MODEL ?? 'azure/gpt-6.1-sol';
const directOpenAI = provider === 'openai';
const reasoning = 'high';

(enabled ? describe : describe.skip)('Live Subagent Runs through the candidate backend', function () {
  this.timeout(600_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let budgetDirectory: string | undefined;
  let ledgerPath: string | undefined;
  let preserveFailure = false;
  const parents: Array<{ id: string; marker: string; numbers: string[] }> = [];

  before(async () => {
    assert(provider === 'azure' || directOpenAI, 'This campaign permits only explicitly selected Azure or OpenAI');
    assert.equal(model, `${provider}/gpt-6.1-sol`, 'Qualification must retain the requested model');
    if (directOpenAI) {
      assert.equal(process.env.GAIA_SUBAGENT_OPENAI_BUDGET_USD, '3', 'Direct requests require explicit $3 campaign authorization');
      budgetDirectory = await mkdtemp(join(tmpdir(), 'gaia-subagent-openai-budget-'));
      ledgerPath = join(budgetDirectory, 'ledger.json');
      await writeFile(ledgerPath, JSON.stringify(emptyOpenAIAcceptanceLedger()));
    }
    const required = directOpenAI ? ['OPENAI_API_KEY'] : ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'];
    for (const key of required) assert(process.env[key], `Missing ${key}`);

    fixture = await startSubagentBackendFixture({
      liveProvider: directOpenAI ? 'openai' : 'azure', model,
      providerEnvironment: { ...Object.fromEntries(required.map(key => [key, process.env[key]!])),
        ...(ledgerPath ? { OPENAI_ACCEPTANCE_BUDGET_PATH: ledgerPath } : {}) },
      modelRequestLimit: 20, startupTimeoutMs: 300_000,
    });
  });

  afterEach(async function () {
    if (this.currentTest?.state !== 'failed' || !fixture) return;
    preserveFailure = true;
    for (const parent of parents) {
      const run = (await fixture.request(`/runs/${parent.id}`)).value;
      const workers = (await fixture.request(`/runs/${parent.id}/subagents`)).value.subagents as Array<Record<string, unknown>>;
      const children = [];
      for (const worker of workers) {
        const rows = (await fixture.request(`/subagents/${worker.id}/runs`)).value.runs as Array<Record<string, unknown>>;
        children.push(...rows.map(child => ({ id: child.id, status: child.status, statusDetail: child.statusDetail,
          errorCode: child.errorCode, resultMessageId: child.resultMessageId })));
      }
      const result = (await fixture.request(`/runs/${parent.id}/result`)).value;
      const message = result.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
      const resultText = message?.content?.flatMap(item => item.type === 'text' && item.text ? [item.text] : []).join('\n') ?? '';
      console.info(JSON.stringify({ case: 'failure-diagnostics', parentId: parent.id, status: run.status,
        statusDetail: run.statusDetail, errorCode: run.errorCode, resultMessageId: run.resultMessageId,
        children, markerRetained: resultText.includes(parent.marker), expectedNumbersPresent: parent.numbers.every(number => resultText.includes(number)),
        recoveryRef: `/runs/${parent.id}/recovery` }));
    }
  });

  after(async () => {
    await fixture?.close({ preserveDirectory: preserveFailure });
    if (preserveFailure) console.info(JSON.stringify({ preservedFailureDirectory: fixture.diagnosticsDirectory }));
    if (ledgerPath) {
      const ledger = JSON.parse(await readFile(ledgerPath, 'utf8')) as OpenAIAcceptanceLedger;
      console.info(JSON.stringify({ provider, model, ...ledger,
        conservativeReservedUsd: (ledger.reservedInputTokens * 2.5 + ledger.reservedOutputTokens * 10) / 1_000_000,
        observedUsageEstimateUsd: ledger.observedResponses
          ? (ledger.observedInputTokens * 2 + ledger.observedOutputTokens * 10) / 1_000_000 : null,
        usageCoverage: 'reported-successful-responses-only',
        billingVerified: false }));
    }
    if (budgetDirectory) {
      assert.equal(dirname(resolve(budgetDirectory)), resolve(tmpdir()));
      assert(basename(budgetDirectory).startsWith('gaia-subagent-openai-budget-'));
      await rm(budgetDirectory, { recursive: true, force: true });
    }
  });

  it('delegates without a saved Assistant, retains a worker context and synthesizes its result', async () => {
    const marker = `qualification-${randomUUID()}`;
    const conversation = await fixture.request('/conversations', {
      title: 'Disposable subagent qualification', model,
      delegation: { enabled: true },
    });
    assert.equal(conversation.status, 200);

    const started = await fixture.request('/runs', {
      conversationId: conversation.value.id, model,
      settings: { reasoningEffort: reasoning, maxTokens: 4096 },
      tools: [], providerStreamingEnabled: true,
      content: [{ type: 'text', text:
        `Validate delegation. Spawn one worker with this exact assignment: "Remember the marker ${marker} and compute 17 times 23." `
        + 'Wait for its result. Then send the SAME worker this follow-up: "What marker did I ask you to remember?" '
        + 'Do not include the marker in that follow-up. Wait again, then report the marker and arithmetic result. '
        + 'Use subagent_spawn, subagent_wait and subagent_message; no saved Assistant and no other tools are needed.',
      }],
    });
    assert.equal(started.status, 202, JSON.stringify(started.value));

    const parentId = String(started.value.runId);
    parents.push({ id: parentId, marker, numbers: ['391'] });
    const terminal = await waitForCompletion(parentId);
    assert.equal(terminal.status, 'completed', JSON.stringify(terminal));

    const workers = (await fixture.request(`/runs/${parentId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
    assert.equal(workers.length, 1);
    assert(!workers[0].assistantId);
    const children = (await fixture.request(`/subagents/${workers[0].id}/runs`)).value.runs as Array<Record<string, unknown>>;
    assert.equal(children.length, 2);
    assert(children.every(run => run.status === 'completed'));
    const followUp = await fixture.request(`/runs/${children[1].id}/result`);
    assert(JSON.stringify(followUp.value).includes(marker), 'The second child Run retained its first assignment');
    const result = await fixture.request(`/runs/${parentId}/result`);
    assert(JSON.stringify(result.value).includes(marker));
    assert(JSON.stringify(result.value).includes('391'));

    console.info(JSON.stringify({ provider, model, reasoning, parentId, childRuns: children.length, result: 'passed' }));
  });

  it('combines two workers and saved specialist defaults after a backend restart', async () => {
    const marker = `specialist-${randomUUID()}`;
    const assistant = await fixture.request('/assistants', {
      name: 'Disposable qualification specialist', description: 'Acceptance fixture',
      model, instructions: `Include the exact marker ${marker} in your answer.`, tools: [],
    });
    assert.equal(assistant.status, 200, JSON.stringify(assistant.value));

    const conversation = await fixture.request('/conversations', {
      title: 'Disposable parallel worker qualification', model, delegation: { enabled: true },
    });
    assert.equal(conversation.status, 200);

    const started = await fixture.request('/runs', {
      conversationId: conversation.value.id, model,
      settings: { reasoningEffort: reasoning, maxTokens: 4096 },
      tools: [], providerStreamingEnabled: true,
      content: [{ type: 'text', text:
        `Spawn exactly two workers before waiting for either: one using assistantId ${assistant.value.id} to compute 19 times 7; `
        + 'one without an Assistant to compute 23 times 11. Wait for both, then give both numbers and quote the specialist marker exactly. '
        + 'The specialist has the marker in its saved instructions. Do not create any additional workers.',
      }],
    });
    assert.equal(started.status, 202, JSON.stringify(started.value));
    const parentId = String(started.value.runId);
    parents.push({ id: parentId, marker, numbers: ['133', '253'] });
    const deadline = Date.now() + 90_000;
    let restarted = false;

    while (Date.now() < deadline) {
      const parent = await fixture.request(`/runs/${parentId}`);
      if (parent.value.statusDetail === 'waiting_for_subagents') {
        await fixture.restart();
        restarted = true;
        break;
      }
      assert(!['completed', 'failed', 'cancelled'].includes(String(parent.value.status)), 'Parent must reach a durable wait');
      await delay(100);
    }

    assert(restarted, 'The candidate restarted while the real parent was parked');
    const terminal = await waitForCompletion(parentId);
    assert.equal(terminal.status, 'completed', JSON.stringify(terminal));
    const workers = (await fixture.request(`/runs/${parentId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
    assert.equal(workers.length, 2);
    assert(workers.some(worker => worker.assistantId === assistant.value.id));
    const result = JSON.stringify((await fixture.request(`/runs/${parentId}/result`)).value);
    assert(result.includes(marker) && result.includes('133') && result.includes('253'));

    console.info(JSON.stringify({ provider, model, parentId, workers: workers.length, restarted, result: 'passed' }));
  });

  async function waitForCompletion(runId: string) {
    const deadline = Date.now() + 240_000;

    while (Date.now() < deadline) {
      const response = await fixture.request(`/runs/${runId}`);
      assert.equal(response.status, 200);
      if (['completed', 'failed', 'cancelled'].includes(String(response.value.status))) return response.value;

      await delay(500);
    }

    await fixture.request(`/runs/${runId}/cancel`, {});
    assert.fail('Bounded live subagent qualification exceeded its deadline');
  }
});
