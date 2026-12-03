import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';

const enabled = process.env.GAIA_RUN_SUBAGENT_MULTI_PROVIDER_ACCEPTANCE === 'true';
const googleModel = process.env.GAIA_SUBAGENT_GOOGLE_MODEL ?? 'google/gemini-3.8-flash';
const anthropicModel = process.env.GAIA_SUBAGENT_ANTHROPIC_MODEL ?? 'anthropic/claude-sonnet-4-6';
const selectedCases = new Set((process.env.GAIA_SUBAGENT_PROVIDER_CASES ?? 'google,anthropic,cross,workspace').split(','));

(enabled ? describe : describe.skip)('Bounded Google and Anthropic candidate delegation', function () {
  this.timeout(360_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;

  before(async () => {
    assert([...selectedCases].every(value => ['google', 'anthropic', 'cross', 'workspace'].includes(value)));
    assert(googleModel.startsWith('google/') && anthropicModel.startsWith('anthropic/'));
    const googleKey = process.env.GOOGLE_AI_API_KEY;
    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    assert(googleKey && anthropicKey, 'Explicit GOOGLE_AI_API_KEY and ANTHROPIC_API_KEY credentials required');
    fixture = await startSubagentBackendFixture({
      liveProvider: 'google', model: googleModel, providerEnvironment: { GOOGLE_AI_API_KEY: googleKey },
      additionalLiveProviders: [{ provider: 'anthropic', model: anthropicModel, environment: { ANTHROPIC_API_KEY: anthropicKey } }],
      workspaceImage: selectedCases.has('workspace') ? process.env.GAIA_SUBAGENT_WORKSPACE_IMAGE : undefined,
      modelRequestLimit: 24,
      startupTimeoutMs: 300_000,
    });
  });

  after(async () => { await fixture?.close(); });

  for (const [provider, parentModel] of [['google', googleModel], ['anthropic', anthropicModel]] as const) {
    it(`${provider} delegates and recalls its worker's prior assignment`, async function () {
      if (!selectedCases.has(provider)) return this.skip();
      await qualifyContext(parentModel);
    });
  }

  it('Google parent delegates to a saved Anthropic specialist', async function () {
    if (!selectedCases.has('cross')) return this.skip();
    await qualifyContext(googleModel, anthropicModel);
  });

  it('a delegated worker publishes and finishes a disposable workspace artifact', async function () {
    if (!selectedCases.has('workspace') || !process.env.GAIA_SUBAGENT_WORKSPACE_IMAGE) return this.skip();
    const marker = `workspace-${randomUUID()}`;
    const fileName = `${marker}.txt`;
    const conversation = await createConversation(googleModel);
    const parentId = await startRun(conversation, googleModel,
      'Spawn exactly one worker with this task: Start an ephemeral workspace using workspace_run_start. '
      + `Write exactly ${marker} into /workspace/artifacts/${fileName} using workspace_write_file. `
      + `Publish artifacts/${fileName} using workspace_artifacts_publish, then finish that workspace with workspace_run_finish. `
      + 'Return the published mediaId. Wait for that worker and report its mediaId. Do not use workspace tools in the parent.',
      [{ name: 'workspace' }]);
    await requireCompleted(parentId);
    const workers = await listWorkers(parentId);
    assert.equal(workers.length, 1);
    const children = records((await fixture.request(`/subagents/${workers[0].id}/runs`)).value.runs);
    assert(children.length > 0 && children.every(run => run.status === 'completed'));
    const history = await fixture.request(`/conversations/${workers[0].conversationId}/messages?includeIntermediate=true`);
    console.info(JSON.stringify({ case: 'workspace-tools', actions: toolSummaries(history.value) }));
    const media = await fixture.request('/media?origin=workspace_artifact');
    assert.equal(media.status, 200);
    const artifact = records(media.value.items).find(item => item.fileName === fileName);
    assert(artifact && typeof artifact.signedUrl === 'string', 'The delegated workspace must publish owner-scoped Media');
    assert.equal(new URL(artifact.signedUrl).origin, fixture.base);
    const download = await fetch(artifact.signedUrl, { signal: AbortSignal.timeout(15_000) });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), marker);
    const childResult = JSON.stringify((await fixture.request(`/runs/${children[0].id}/result`)).value);
    assert(childResult.includes(String(artifact.id)), 'Canonical child result must reference the published artifact');
    console.info(JSON.stringify({ case: 'workspace', parentId, workers: workers.length, downloaded: true, result: 'passed' }));
  });

  async function qualifyContext(parentModel: string, specialistModel?: string): Promise<void> {
    const marker = `provider-${randomUUID()}`;
    let assistantId: string | undefined;
    if (specialistModel) {
      const assistant = await fixture.request('/assistants', {
        name: 'Disposable cross-provider specialist', description: 'Acceptance only',
        model: specialistModel, instructions: `Remember ${marker}; retain it across follow-up assignments.`, tools: [],
      });
      assert.equal(assistant.status, 200);
      assistantId = String(assistant.value.id);
    }
    const conversation = await createConversation(parentModel);
    const assignment = specialistModel ? 'Compute 17 times 23 and keep your instruction marker in context.'
      : `Remember ${marker} and compute 17 times 23.`;
    const parentId = await startRun(conversation, parentModel,
      `Use subagent_spawn to start exactly one worker${assistantId ? ` using assistantId ${assistantId}` : ''} with assignment: "${assignment}". `
      + 'Wait for it using subagent_wait, then use subagent_message to ask the SAME worker: "What marker did you remember earlier?" '
      + 'Do not repeat the marker in that follow-up. Wait again and finish by quoting its marker and arithmetic result.');
    await requireCompleted(parentId);
    const workers = await listWorkers(parentId);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].model, specialistModel ?? parentModel);
    assert.equal(workers[0].assistantId, assistantId);
    const children = records((await fixture.request(`/subagents/${workers[0].id}/runs`)).value.runs);
    assert.equal(children.length, 2);
    assert(children.every(run => run.status === 'completed'));
    const followUp = JSON.stringify((await fixture.request(`/runs/${children[1].id}/result`)).value);
    assert(followUp.includes(marker), 'The second child Run must retain context from the first assignment or frozen instructions');
    const final = JSON.stringify((await fixture.request(`/runs/${parentId}/result`)).value);
    assert(final.includes(marker) && final.includes('391'));
    console.info(JSON.stringify({ parentModel, workerModel: specialistModel ?? parentModel, parentId, childRuns: children.length, result: 'passed' }));
  }

  async function createConversation(model: string): Promise<string> {
    const response = await fixture.request('/conversations', { title: 'Disposable provider matrix', model, delegation: { enabled: true } });
    assert.equal(response.status, 200);
    return String(response.value.id);
  }

  async function startRun(conversationId: string, model: string, text: string, tools: Array<{ name: string }> = []): Promise<string> {
    const response = await fixture.request('/runs', {
      conversationId, model, settings: { maxTokens: 4096, reasoningEffort: 'low' },
      tools, providerStreamingEnabled: true, content: [{ type: 'text', text }],
    });
    assert.equal(response.status, 202, 'Candidate must admit the opted-in parent');
    return String(response.value.runId);
  }

  async function listWorkers(parentId: string) {
    const response = await fixture.request(`/runs/${parentId}/subagents`);
    assert.equal(response.status, 200);
    return records(response.value.subagents);
  }

  async function requireCompleted(runId: string): Promise<void> {
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      const response = await fixture.request(`/runs/${runId}`);
      assert.equal(response.status, 200);
      if (['completed', 'failed', 'cancelled'].includes(String(response.value.status))) {
        assert.equal(response.value.status, 'completed', `Candidate Run failed: ${String(response.value.errorMessage ?? response.value.status)}`);
        return;
      }
      await delay(500);
    }
    await fixture.request(`/runs/${runId}/cancel`, {});
    assert.fail('Bounded provider qualification deadline exceeded');
  }
});

function records(value: unknown): Array<Record<string, unknown>> {
  assert(Array.isArray(value));
  assert(value.every(item => typeof item === 'object' && item !== null && !Array.isArray(item)));
  return value;
}

function toolSummaries(value: unknown): Array<{ functionName: string; status: string; failure?: string }> {
  if (Array.isArray(value)) return value.flatMap(toolSummaries);
  if (typeof value !== 'object' || value === null) return [];
  const item = value as Record<string, unknown>;
  if (item.type === 'tool_invocation' && typeof item.functionName === 'string' && typeof item.status === 'string') {
    const failure = ['failed', 'rejected', 'denied', 'cancelled'].includes(item.status) ? toolFailure(item.displayResult) : undefined;
    return [{ functionName: item.functionName, status: item.status, failure }];
  }
  return Object.values(item).flatMap(toolSummaries);
}

function toolFailure(value: unknown): string {
  const result = JSON.stringify(value ?? {});
  if (/permission|not authorized|not allowed|authority/i.test(result)) return 'authority_rejected';
  if (/disabled|not enabled/i.test(result)) return 'capability_disabled';
  if (/connect|timeout|runner.*unavailable|ENOENT|docker/i.test(result)) return 'executor_unavailable';
  if (/tool.*not.*available|unknown.*tool/i.test(result)) return 'tool_unavailable';
  return 'tool_failed';
}
