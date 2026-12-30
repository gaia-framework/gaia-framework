import assert from 'node:assert/strict';
import { delegationInstructions, delegationModes, reportBlocker } from '../../../../src/infrastructure/code/agents/CodeAgentDelegation.js';
import { projectCodeApproval, sessionTools } from '../../../../src/infrastructure/code/runs/CodeApproval.js';
import { waitForCodeRun } from '../../../../src/infrastructure/code/runs/WaitForCodeRun.js';
import type { PendingRunApproval } from '../../../../src/core/domain/models/runs/RunApproval.js';

describe('Code delegation', () => {
  it('advertises only server-supported modes and leaves delegation off until selected', () => {
    const read = (values: Record<string, boolean>) => (key: string) => values[key];
    const team = { 'runs.subagents.teams.enabled': true };

    assert.deepEqual(delegationModes(read({})), ['standard']);
    assert.deepEqual(delegationModes(read(team)), ['standard', 'team']);
    for (const key of ['tools.capabilities.subagents.enabled', 'runs.subagents.enabled']) {
      assert.deepEqual(delegationModes(read({ ...team, [key]: false })), []);
    }

    assert.equal(delegationInstructions(undefined), '');
    assert.match(delegationInstructions('standard'), /subagent_spawn/);
    assert.doesNotMatch(delegationInstructions('standard'), /team_plan/);
    assert.match(delegationInstructions('team'), /team_decide/);
  });

  it('keeps an attempted report open until the lead resolves every team task', () => {
    assert.equal(reportBlocker([]), undefined);
    assert.equal(reportBlocker([{ state: 'accepted' }, { state: 'abandoned' }]), undefined);

    for (const state of ['waiting', 'ready', 'assigned', 'review', 'blocked', 'cancelled'] as const) {
      const result = reportBlocker([{ state: 'accepted' }, { state }]);
      assert.ok(result);
      assert.equal(result.received, false);
      assert.match(result.next, /team_read/);
      assert.match(result.next, /team_decide/);
      if (state === 'ready') assert.match(result.next, /team_assign/);
      if (state === 'assigned') assert.match(result.next, /subagent_wait/);
    }
  });

  it('explains an unresolved team decision without exposing worker output or retrying a run', async () => {
    let reads = 0;
    await assert.rejects(waitForCodeRun(async () => {
      reads++;
      return { status: 'failed', errorCode: 'team_decision_required', errorMessage: 'internal data' };
    }, () => {}, new AbortController().signal), /lead did not finish reviewing/);
    assert.equal(reads, 1);
  });

  it('does not let a delegated operation or mixed request inherit workspace approval', () => {
    const tools = ['code_workspace', 'subagent_spawn', 'team_decide'];
    const eligible = sessionTools(tools, true, () => ({ mode: 'always' }));
    assert.deepEqual(eligible, ['code_workspace']);

    for (const toolName of tools.slice(1)) {
      const request = {
        status: 'pending',
        gatedToolCalls: [{ toolName: 'code_workspace' }, { toolName }],
      } as PendingRunApproval;
      assert.throws(() => projectCodeApproval(request, true), /cannot be approved/);
    }
  });
});
