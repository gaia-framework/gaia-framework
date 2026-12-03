import 'reflect-metadata';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { eventually, startGoogleRecoveryFixture } from './support/GoogleRecoveryFixture.ts';

type Fixture = Awaited<ReturnType<typeof startGoogleRecoveryFixture>>;

interface PendingSend {
  runId: string;
  approvalRequestId: string;
  preview: unknown;
}

const suite = process.env.GAIA_RUN_GOOGLE_RECOVERY_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

suite('Google Workspace recovery through isolated HTTP with a simulated provider', function() {
  this.timeout(600_000);
  let fixture: Fixture;

  before(async () => {
    fixture = await startGoogleRecoveryFixture();
    await fixture.connect();
  });
  after(async () => fixture?.close());

  it('restores the same mandatory approval after a process restart and rejects without dispatch', async () => {
    const pending = await pendingSend('restart then reject');

    assert.equal(fixture.provider.statistics().acceptedSends, 0);

    await fixture.restart();
    const recovered = await fixture.request(`/runs/${pending.runId}/recovery`);

    const approval = object(recovered.value.pendingApproval);

    assert.equal(recovered.status, 200);
    assert.equal(approval.approvalRequestId, pending.approvalRequestId);
    assert.deepEqual(approval.gatedToolCalls, pending.preview);

    assert.equal((await decision(pending, 'reject')).status, 202);
    const result = await terminal(pending.runId);

    assert.equal(result.status, 'completed');
    assert.equal(tool(result).status, 'rejected');
    assert.equal(fixture.provider.statistics().acceptedSends, 0);
  });

  it('cancels a pending send, expires that approval, and refuses its stale approval endpoint', async () => {
    const pending = await pendingSend('cancel before approval');

    assert.equal((await fixture.request(`/runs/${pending.runId}/cancel`, {})).status, 200);
    const result = await terminal(pending.runId);
    const stale = await decision(pending, 'approve');
    const recovery = await fixture.request(`/runs/${pending.runId}/recovery`);

    const database = new DatabaseSync(join(fixture.directory, 'candidate.sqlite'), { readOnly: true });
    let request: { status: string } | undefined;

    try {
      request = database.prepare('select status from run_approval_requests where id = ?')
        .get(pending.approvalRequestId) as { status: string } | undefined;
    } finally {
      database.close();
    }

    assert.equal(result.status, 'cancelled');
    assert.equal(stale.status, 400);
    assert.equal(request?.status, 'expired');
    assert.equal(recovery.value.pendingApproval == null, true);
    assert.equal(fixture.provider.statistics().acceptedSends, 0);
  });

  it('denies read admission after capability disable without calling the provider', async () => {
    const before = fixture.provider.statistics().readRequests;

    const disabled = await fixture.request(`/integrations/google/accounts/${fixture.provider.accountId}`, {
      enabledCapabilities: [],
    }, 'PATCH');

    assert.equal(disabled.status, 200);

    try {
      const result = await terminal(await startRun('gmail_search', {
        providerAccountId: fixture.provider.accountId,
        query: 'subject:synthetic-only',
        maxResults: 1,
      }));

      assertBlocked(result);

      assert.equal(fixture.provider.statistics().readRequests, before);
    } finally {
      assert.equal((await fixture.request(`/integrations/google/accounts/${fixture.provider.accountId}`, {
        enabledCapabilities: ['gmail.read', 'gmail.send', 'drive.read'],
      }, 'PATCH')).status, 200);
    }
  });

  it('revokes a disconnected account and blocks its previously prepared send before dispatch', async () => {
    const pending = await pendingSend('disconnect before approval');

    assert.equal((await fixture.request(`/integrations/google/accounts/${fixture.provider.accountId}`, undefined, 'DELETE')).status,
      200
    );

    try {
      assert.equal(fixture.provider.statistics().revocations, 1);

      assert.equal((await decision(pending, 'approve')).status, 202);
      const result = await terminal(pending.runId);
      const accounts = await fixture.request('/integrations/google/accounts');

      assertBlocked(result);

      assert.deepEqual(accounts.value.accounts, []);
      assert.equal(fixture.provider.statistics().acceptedSends, 0);
    } finally {
      await fixture.connect();
    }
  });

  it('persists a lost simulated-send acknowledgement as unknown and never resends after restart', async () => {
    const pending = await pendingSend('lost simulated acknowledgement');

    fixture.provider.loseNextSendAcknowledgement();

    assert.equal((await decision(pending, 'approve')).status, 202);
    const uncertainCallId = await assertUncertainSend(pending.runId);

    assert.equal(fixture.provider.statistics().acceptedSends, 1);

    await fixture.restart();
    assert.equal(await assertUncertainSend(pending.runId), uncertainCallId);
    assert.equal((await decision(pending, 'approve')).status, 400);
    assert.equal((await fixture.request(`/runs/${pending.runId}/cancel`, {})).status, 200);
    await eventually(() => fixture.request(`/runs/${pending.runId}`), run => run.value.status === 'cancelled');

    const database = new DatabaseSync(join(fixture.directory, 'candidate.sqlite'), { readOnly: true });
    let operations: Array<{ status: string }>;

    try {
      operations = database.prepare('select status from google_send_operations where operationKey like ?')
        .all(`${pending.runId}:%`) as Array<{ status: string }>;
    } finally {
      database.close();
    }

    assert.deepEqual(operations.map(operation => operation.status), ['unknown']);
    assert.equal(fixture.provider.statistics().acceptedSends, 1);
  });

  async function assertUncertainSend(runId: string): Promise<string> {
    const run = await eventually(() => fixture.request(`/runs/${runId}`),
      reply => reply.value.statusDetail === 'waiting_for_recovery');
    assert.equal(run.value.status, 'running');

    const execution = await fixture.request(`/runs/${runId}/execution`);
    assert.equal(execution.status, 200);
    assert.equal(execution.value.recoveryRequired, true);
    const ids = execution.value.uncertainToolCallIds;
    assert(Array.isArray(ids) && ids.length === 1 && typeof ids[0] === 'string');

    const resume = await fixture.request(`/runs/${runId}/resume`, {});
    assert.equal(resume.status, 409);
    assert.equal(resume.value.code, 'run_recovery_unresolved');

    return ids[0];
  }

  async function startRun(functionName: string, args: Record<string, unknown>): Promise<string> {
    const conversation = await fixture.request('/conversations', {
      title: 'Simulated Google recovery fixture',
      model: 'google-recovery-fixture/tool',
    });

    assert.equal(conversation.status, 200);

    const run = await fixture.request('/runs', {
      conversationId: conversation.value.id,
      model: 'google-recovery-fixture/tool',
      content: [{ type: 'text', text: JSON.stringify({ functionName, arguments: args }) }],
      tools: [{ name: functionName }],
      providerStreamingEnabled: true,
    });

    assert.equal(run.status, 202);
    assert.equal(typeof run.value.runId, 'string');

    return run.value.runId as string;
  }

  async function pendingSend(subject: string): Promise<PendingSend> {
    const runId = await startRun('gmail_send', {
      providerAccountId: fixture.provider.accountId,
      to: [fixture.provider.email],
      subject: `Synthetic recovery: ${subject}`,
      body: 'Synthetic simulated-provider fixture. No real email delivery.',
    });
    const recovered = await eventually(
      () => fixture.request(`/runs/${runId}/recovery`),
      value => typeof object(value.value.pendingApproval).approvalRequestId === 'string',
    );

    const approval = object(recovered.value.pendingApproval);

    return {
      runId,
      approvalRequestId: approval.approvalRequestId as string,
      preview: approval.gatedToolCalls,
    };
  }

  async function decision(pending: PendingSend, action: 'approve' | 'reject') {
    return fixture.request(`/runs/${pending.runId}/approvals/${pending.approvalRequestId}/${action}`, {});
  }

  async function terminal(runId: string): Promise<Record<string, unknown>> {
    const finished = await eventually(
      () => fixture.request(`/runs/${runId}`),
      value => ['completed', 'failed', 'cancelled'].includes(String(value.value.status)),
    );
    const result = await fixture.request(`/runs/${runId}/result`);

    assert.equal(result.status, 200);
    assert.equal(result.value.status, finished.value.status);

    return result.value;
  }
});

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function tool(result: Record<string, unknown>): Record<string, unknown> {
  const content = object(result.message).content;

  assert(Array.isArray(content));
  const invocation = content.map(object).find(item => item.type === 'tool_invocation');

  assert(invocation);

  return invocation;
}

function assertBlocked(result: Record<string, unknown>) {
  if (result.status === 'failed') return;

  assert.equal(tool(result).status, 'failed');
}
