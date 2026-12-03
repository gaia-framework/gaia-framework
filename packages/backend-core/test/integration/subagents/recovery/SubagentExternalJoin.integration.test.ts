import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';

for (const profile of ['standalone', 'distributed'] as const)
  describe(`External Subagent first-response join (${profile})`, function() {
    this.timeout(360_000);
    let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
    let failed = false;

    before(async function() {
      if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

      if (profile === 'distributed') this.timeout(720_000);

      fixture = await startSubagentBackendFixture({
        profile,
        preserveFailureArtifacts: true,
        ...(profile === 'distributed' ? { startupTimeoutMs: 300_000 } : {})
      });
    });
    afterEach(function() {
      failed ||= this.currentTest?.state === 'failed';
    });
    after(async () => {
      const preserve = failed || process.env.GAIA_TEST_SUBAGENT_PRESERVE_ARTIFACTS === 'true';

      if (preserve && fixture) console.info(`External join fixture evidence: ${fixture.diagnosticsDirectory}`);

      await fixture?.close({ preserveDirectory: preserve });
    });

    it('joins a REST-created child before finalizing a parent that has never called a tool', async () => {
      const model = 'subagent-fixture/external-join';
      const conversation = await fixture.request('/conversations', {
        title: 'External child join', model, delegation: { enabled: true },
      });

      assert.equal(conversation.status, 200, JSON.stringify(conversation.value));
      const started = await fixture.request('/runs', {
        conversationId: conversation.value.id,
        model,
        tools: [],
        providerStreamingEnabled: true,
        content: [{ type: 'text', text: 'Complete the parent task after all accepted work settles.' }],
      });

      assert.equal(started.status, 202, JSON.stringify(started.value));
      const parentId = String(started.value.runId);

      await waitFor(async () => JSON.stringify((await fixture.request(`/runs/${parentId}/recovery`)).value).includes('Fixture external parent response in progress.'));
      const spawned = await fixture.request(`/runs/${parentId}/subagents`, {
        name: 'External reviewer',
        task: 'external-join-delay: verify the externally assigned result',
      }, 'POST', { 'Idempotency-Key': `external-${parentId}` });

      assert.equal(spawned.status, 201, JSON.stringify(spawned.value));

      await waitFor(async () => JSON.stringify((await fixture.request(`/runs/${parentId}/recovery`)).value).includes('Fixture external parent resumed with child results.'));
      const followUp = await fixture.request(`/subagents/${spawned.value.id}/runs`, {
        content: [{ type: 'text', text: 'external-join-delay: verify the second externally assigned result' }],
      }, 'POST', { 'Idempotency-Key': `external-followup-${parentId}` });

      assert.equal(followUp.status, 201, JSON.stringify(followUp.value));

      await waitFor(async () => {
        const run = (await fixture.request(`/runs/${parentId}`)).value;

        assert(!['failed', 'cancelled'].includes(String(run.status)), `${JSON.stringify(run)}\n${fixture.diagnostics()}`);

        return run.status === 'completed';
      });
      const final = JSON.stringify((await fixture.request(`/runs/${parentId}/result`)).value);

      assert(final.includes('Fixture external joined final:'), final);
      assert(final.includes('verify the externally assigned result'), final);
      assert(final.includes('verify the second externally assigned result'), final);
      const history = (await fixture.request(`/subagents/${spawned.value.id}/runs`)).value.runs as Array<Record<string, unknown>>;

      assert.equal(history.length, 2);
      assert(history.every(run => run.status === 'completed'));
      const events = await fixture.readEvents(parentId);

      assert(events.includes('event: run.waiting_for_subagents'));
      assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
      assert(!events.includes('event: approval.required'));
    });

    it('retains prior child results across a second provider-tool auto-join without another tool batch', async () => {
      const model = 'subagent-fixture/join';
      const conversation = await fixture.request('/conversations', { title: 'Repeated provider join', model, delegation: { enabled: true } });

      assert.equal(conversation.status, 200);
      const started = await fixture.request('/runs', {
        conversationId: conversation.value.id,
        model,
        tools: [],
        providerStreamingEnabled: true,
        content: [{ type: 'text', text: 'Complete both child assignments.' }],
      });

      assert.equal(started.status, 202);
      const parentId = String(started.value.runId);

      await waitFor(async () => JSON.stringify((await fixture.request(`/runs/${parentId}/recovery`)).value).includes('Fixture tool parent resumed with child results.'));
      const workers = (await fixture.request(`/runs/${parentId}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.equal(workers.length, 2);
      const followUp = await fixture.request(`/subagents/${workers[0].id}/runs`, {
        content: [{ type: 'text', text: 'external-join-delay: second provider-tool join result' }],
      }, 'POST', { 'Idempotency-Key': `provider-followup-${parentId}` });

      assert.equal(followUp.status, 201, JSON.stringify(followUp.value));

      await waitFor(async () => {
        const parent = (await fixture.request(`/runs/${parentId}`)).value;

        assert(!['failed', 'cancelled'].includes(String(parent.status)), `${JSON.stringify(parent)}\n${fixture.diagnostics()}`);

        return parent.status === 'completed';
      });
      const final = JSON.stringify((await fixture.request(`/runs/${parentId}/result`)).value);

      assert(final.includes('Fixture alpha initial task'), final);
      assert(final.includes('Fixture beta initial task'), final);
      assert(final.includes('second provider-tool join result'), final);
      const events = await fixture.readEvents(parentId);

      assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
      assert.equal((events.match(/event: run.waiting_for_subagents/g) ?? []).length, 2);
    });

    async function waitFor(predicate: () => Promise<boolean>) {
      const deadline = Date.now() + 45_000;

      while (Date.now() < deadline) {
        if (await predicate()) return;

        await delay(50);
      }

      assert.fail(`External join did not settle\n${fixture.diagnostics()}`);
    }
  });
