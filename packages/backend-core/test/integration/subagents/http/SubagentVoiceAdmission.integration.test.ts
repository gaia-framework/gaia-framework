import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentTeam } from '../../../../src/core/domain/models/subagents/AgentTeam.js';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';

describe('Live service admission into actual Runs and authenticated HTTP child review', function () {
  this.timeout(360_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  before(async () => { fixture = await startSubagentBackendFixture({ agentTeams: true }); });
  after(async () => { await fixture?.close(); });

  for (const capability of [undefined, false]) {
    it(`keeps saved delegation opt-in ordinary for legacy Live support (${capability})`, async () => {
      const { runId } = await admit(capability);
      assert.equal((await waitFor(runId, 'completed')).status, 'completed');
      const workers = await fixture.request(`/runs/${runId}/subagents`);
      assert.equal(workers.status, 200);
      assert.deepEqual(workers.value.subagents, []);
      assert(!(await fixture.readEvents(runId)).includes('subagent_spawn'));
    });
  }

  it('coordinates capable Live work while keeping each approval on its child Run', async () => {
    const { runId } = await admit(true);
    await waitFor(runId, 'waiting_for_subagents');
    const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
    assert.equal(workers.length, 2);
    await reviewChildren(runId, workers.map(worker => String(worker.latestRunId)));
    assert.equal((await waitFor(runId, 'completed')).status, 'completed');
    const parentEvents = await fixture.readEvents(runId);
    assert(parentEvents.includes('subagent_spawn'));
    assert(!parentEvents.includes('event: approval.required'));
  });

  it('refuses a saved team when the Live client only understands ordinary subagents', async () => {
    await assert.rejects(admitTeam(), /Agent Teams is unavailable/);
    await assert.rejects(admitTeam(false), /Agent Teams is unavailable/);
  });

  it('binds Live team assignments to the exact child approvals and discloses the rejected task', async () => {
    const { runId } = await admitTeam(true);
    await waitFor(runId, 'waiting_for_subagents');
    const readBoard = async () => {
      const reply = await fixture.request(`/runs/${runId}/team`);
      assert.equal(reply.status, 200, JSON.stringify(reply.value));
      return reply.value as unknown as AgentTeam;
    };
    const board = await readBoard();
    assert.equal(board.status, 'active');
    assert.deepEqual(board.tasks.map(task => task.state), ['assigned', 'assigned']);
    const childIds = board.tasks.map(task => task.attempts[0].childRunId);
    assert.equal(new Set(childIds).size, 2);

    await reviewChildren(runId, childIds);
    await waitFor(runId, 'completed');
    const final = await readBoard();
    assert.equal(final.status, 'partial');
    assert.deepEqual(final.tasks.map(task => task.state), ['accepted', 'abandoned']);
    assert.deepEqual(final.tasks.map(task => task.attempts[0].childRunId), childIds);
    assert.equal(final.tasks[1].reason, 'Calculator permission denied');
    const answer = JSON.stringify((await fixture.request(`/runs/${runId}/result`)).value);
    assert(answer.includes('Calculator returned 80') && answer.includes('Calculator permission denied'));
    const events = await fixture.readEvents(runId);
    for (const tool of ['team_plan', 'team_assign', 'subagent_wait', 'team_read', 'team_decide'])
      assert(events.includes(tool), tool);
    assert(!events.includes('subagent_spawn'));
    assert(!events.includes('event: approval.required'));
  });

  async function reviewChildren(runId: string, childIds: string[]) {
    for (const [index, childId] of childIds.entries()) {
      await waitFor(childId, 'waiting_for_approval');
      const recovery = (await fixture.request(`/runs/${childId}/recovery`)).value;
      const approval = recovery.pendingApproval as Record<string, unknown>;
      assert.equal(typeof approval.approvalRequestId, 'string');
      const action = index === 0 ? 'approve' : 'reject';
      const route = `/approvals/${approval.approvalRequestId}/${action}`;
      assert.equal((await fixture.request(`/runs/${runId}${route}`, {})).status, 400);
      assert.equal((await fixture.request(`/runs/${childId}${route}`, {})).status, 202);
      await waitFor(childId, 'completed');
      const result = JSON.stringify((await fixture.request(`/runs/${childId}/result`)).value);
      assert(result.includes(index === 0 ? '80' : 'tool_approval_rejected'), result);
      assert((await fixture.readEvents(childId)).includes('event: approval.required'));
    }
  }

  async function admitTeam(supportsAgentTeams?: boolean) {
    const conversation = await fixture.request('/conversations', {
      title: 'Live team', model: 'subagent-fixture/approval', delegation: { enabled: true, mode: 'team' },
    });
    assert.equal(conversation.status, 200, JSON.stringify(conversation.value));
    return fixture.admitVoiceRun(String(conversation.value.id), true, supportsAgentTeams);
  }

  async function admit(supportsSubagents?: boolean) {
    const conversation = await fixture.request('/conversations', {
      title: 'Live service boundary', model: 'subagent-fixture/approval', delegation: { enabled: true },
    });
    assert.equal(conversation.status, 200, JSON.stringify(conversation.value));
    return fixture.admitVoiceRun(String(conversation.value.id), supportsSubagents);
  }

  async function waitFor(runId: string, expected: string) {
    const deadline = Date.now() + 90_000;
    let latest: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      const reply = await fixture.request(`/runs/${runId}`);
      assert.equal(reply.status, 200, JSON.stringify(reply.value));
      latest = reply.value;
      if (latest.status === expected || latest.statusDetail === expected) return latest;
      assert(!['completed', 'failed', 'cancelled'].includes(String(latest.status)), `${JSON.stringify(latest)}\n${fixture.diagnostics()}`);
      await delay(100);
    }
    assert.fail(`Live fixture Run did not reach ${expected}: ${JSON.stringify(latest)}\n${fixture.diagnostics()}`);
  }
});
