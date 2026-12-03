import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import type { SubagentLiveProvider } from '../../integration/subagents/support/providers/SubagentLiveProviderConfiguration.ts';
import type { OpenAIAcceptanceLedger } from './support/SubagentOpenAIRequestBudget.ts';

const enabled = process.env.GAIA_RUN_SUBAGENT_PROTOCOL_ACCEPTANCE === 'true';
const profiles = {
  'azure-chat': { provider: 'azure', model: 'azure/gpt-4.1', protocol: 'chat_completions' },
  'azure-messages': { provider: 'azure', model: 'azure/claude-sonnet-5', protocol: 'messages' },
  'groq-chat': { provider: 'groq', model: 'groq/openai/gpt-oss-120b', protocol: 'chat_completions' },
  'openai-chat': { provider: 'openai', model: 'openai/gpt-4.1-mini', protocol: 'chat_completions' },
} as const;

(enabled ? describe : describe.skip)('Selected live subagent protocol through actual GAIA Runs', function () {
  this.timeout(600_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let selected: typeof profiles[keyof typeof profiles];
  let ledgerPath: string | undefined;
  let preserveFailure = false;
  const parents: string[] = [];

  before(async () => {
    const profile = process.env.GAIA_SUBAGENT_PROTOCOL_PROFILE ?? '';
    assert(Object.hasOwn(profiles, profile), 'Select one explicit protocol profile');
    selected = profiles[profile as keyof typeof profiles];
    assert(['both', 'buffered', 'streaming'].includes(process.env.GAIA_SUBAGENT_PROTOCOL_MODES ?? 'both'));
    const environment = providerEnvironment(selected.provider);
    if (selected.provider === 'azure') environment.AZURE_ACCEPTANCE_PROTOCOL = selected.protocol;
    if (selected.provider === 'openai') {
      assert.equal(process.env.GAIA_SUBAGENT_OPENAI_CHAT_BUDGET_USD, '3', 'Explicit bounded Mini Chat campaign required');
      ledgerPath = process.env.GAIA_SUBAGENT_OPENAI_CHAT_LEDGER;
      assert(ledgerPath, 'An existing persistent Mini Chat campaign ledger is required');
      const ledger = JSON.parse(await readFile(ledgerPath, 'utf8')) as OpenAIAcceptanceLedger;
      assert(Number.isSafeInteger(ledger.physicalRequests) && ledger.physicalRequests < 24, 'Campaign budget already exhausted');
      Object.assign(environment, { OPENAI_ACCEPTANCE_CHAT_MODEL: 'gpt-4.1-mini', OPENAI_ACCEPTANCE_BUDGET_PATH: ledgerPath });
    }
    fixture = await startSubagentBackendFixture({ liveProvider: selected.provider, model: selected.model,
      providerEnvironment: environment, modelRequestLimit: 24, startupTimeoutMs: 300_000 });
  });

  afterEach(function () { if (this.currentTest?.state === 'failed') preserveFailure = true; });
  after(async () => {
    for (const id of parents) await fixture?.request(`/runs/${id}/cancel`, {}).catch(() => undefined);
    await fixture?.close({ preserveDirectory: preserveFailure });
    if (preserveFailure && fixture) console.info(JSON.stringify({ protocol: selected.protocol, diagnosticsDirectory: fixture.diagnosticsDirectory }));
    if (ledgerPath) {
      const ledger = JSON.parse(await readFile(ledgerPath, 'utf8')) as OpenAIAcceptanceLedger;
      console.info(JSON.stringify({ provider: 'openai', model: selected.model, ...ledger,
        conservativeReservedUsd: (ledger.reservedInputTokens * 0.4 + ledger.reservedOutputTokens * 1.6) / 1_000_000,
        observedUsageEstimateUsd: ledger.observedResponses ? (ledger.observedInputTokens * 0.4 + ledger.observedOutputTokens * 1.6) / 1_000_000 : null,
        usageCoverage: 'reported-successful-responses-only', billingVerified: false }));
    }
  });

  for (const streaming of [false, true]) {
    it(`providerStreamingEnabled=${streaming} spawn/wait resumes the same worker with retained context and exact tool identities`, async function () {
      const modes = process.env.GAIA_SUBAGENT_PROTOCOL_MODES ?? 'both';
      if (modes !== 'both' && (modes === 'streaming') !== streaming) return this.skip();
      const marker = `protocol-${randomUUID()}`;
      const conversation = await fixture.request('/conversations', {
        title: 'Disposable protocol qualification', model: selected.model, delegation: { enabled: true },
      });
      assert.equal(conversation.status, 200);
      const started = await fixture.request('/runs', {
        conversationId: conversation.value.id, model: selected.model, tools: [],
        settings: { maxTokens: 4096 }, providerStreamingEnabled: streaming,
        content: [{ type: 'text', text:
          `Spawn exactly one worker with assignment: "Remember ${marker} and compute 17 times 23." `
          + 'Use subagent_wait until it finishes. Then use subagent_message to ask the SAME worker "What marker did you remember?" '
          + 'Do not include the marker in the follow-up. Wait again and report its marker and arithmetic answer. '
          + 'Use subagent_spawn, subagent_wait and subagent_message. Always copy the complete exact subagentId from the spawn result; never invent or abbreviate IDs. '
          + 'Do not create another worker.' }],
      });
      assert.equal(started.status, 202, 'The candidate must admit the explicit protocol model');
      const parentId = String(started.value.runId);
      parents.push(parentId);
      await requireCompleted(parentId);
      const workers = records((await fixture.request(`/runs/${parentId}/subagents`)).value.subagents);
      assert.equal(workers.length, 1);
      assert.equal(workers[0].model, selected.model);
      const children = records((await fixture.request(`/subagents/${workers[0].id}/runs`)).value.runs);
      assert.equal(children.length, 2);
      assert(children.every(run => run.status === 'completed'));
      const followUp = JSON.stringify((await fixture.request(`/runs/${children[1].id}/result`)).value);
      assert(followUp.includes(marker), 'Second child Run must recall its first assignment without receiving the marker again');
      const result = JSON.stringify((await fixture.request(`/runs/${parentId}/result`)).value);
      assert(result.includes(marker) && result.includes('391'));
      const messages = records((await fixture.request(`/conversations/${conversation.value.id}/messages?includeIntermediate=true`)).value);
      const invocations = messages.flatMap(message => records(message.content).filter(item => item.type === 'tool_invocation'));
      for (const functionName of ['subagent_spawn', 'subagent_message', 'subagent_wait']) {
        const calls = invocations.filter(item => item.functionName === functionName);
        assert(calls.length > 0 && calls.every(item => typeof item.toolInvocationId === 'string' && item.toolInvocationId.length > 0));
        assert(calls.some(item => item.status === 'completed'), `${functionName} must settle through the canonical continuation`);
      }
      const namesById = new Map<string, unknown>();
      for (const invocation of invocations) {
        const id = String(invocation.toolInvocationId);
        assert(!namesById.has(id) || namesById.get(id) === invocation.functionName, 'A tool identity cannot move to a different function');
        namesById.set(id, invocation.functionName);
      }
      console.info(JSON.stringify({ provider: selected.provider, protocol: selected.protocol, model: selected.model,
        requestedStreaming: streaming, parentId, childRuns: children.map(run => run.id), workerId: workers[0].id,
        canonicalToolIds: namesById.size, retainedContext: true, result: 'passed' }));
    });
  }

  async function requireCompleted(id: string): Promise<void> {
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      const response = await fixture.request(`/runs/${id}`);
      assert.equal(response.status, 200);
      if (['completed', 'failed', 'cancelled'].includes(String(response.value.status))) {
        assert.equal(response.value.status, 'completed', `Run failed: ${String(response.value.errorCode ?? response.value.errorMessage ?? response.value.status)}`);
        return;
      }
      await delay(500);
    }
    await fixture.request(`/runs/${id}/cancel`, {});
    assert.fail('Bounded protocol qualification deadline exceeded');
  }
});

function providerEnvironment(provider: SubagentLiveProvider): Record<string, string> {
  const keys = provider === 'azure' ? ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY']
    : provider === 'groq' ? ['GROQ_API_KEY'] : ['OPENAI_API_KEY'];
  return Object.fromEntries(keys.map(key => {
    assert(process.env[key]?.trim(), `Explicit ${key} required`);
    return [key, process.env[key]!];
  }));
}

function records(value: unknown): Array<Record<string, unknown>> {
  assert(Array.isArray(value));
  assert(value.every(item => typeof item === 'object' && item !== null && !Array.isArray(item)));
  return value;
}
