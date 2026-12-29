import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { managedSession } from '../fixtures/ManagedSession.js';
import type { PendingRunApproval } from '../../../../src/core/domain/models/runs/RunApproval.js';
import {
  projectCodeApproval,
  sessionPermissions,
  sessionTools,
} from '../../../../src/infrastructure/code/runs/CodeApproval.js';
import { finalCodeAnswer } from '../../../../src/infrastructure/code/runs/RunActivity.js';

describe('Code session permissions', () => {
  it('only delegates explicitly listed, available, non-mandatory Code operations', () => {
    const tools = ['code_workspace', 'workspace_debug_start', 'code_workspace', 'publish', '*'];
    const eligible = () => ({ mode: 'always' }) as const;
    assert.deepEqual(sessionTools(undefined, true, eligible), []);
    assert.deepEqual(sessionTools(tools, true, eligible), tools.slice(0, 2));
    assert.deepEqual(sessionTools(tools, false, eligible), ['code_workspace']);
    assert.deepEqual(
      sessionTools(tools, true, () => ({ mode: 'always', mandatory: true })),
      [],
    );
    assert.deepEqual(
      sessionTools(tools, true, () => ({ mode: 'always', mandatoryWhen: () => true })),
      [],
    );
    assert.deepEqual(
      sessionTools(tools, true, () => ({ mode: 'allow' })),
      [],
    );
    assert.deepEqual(
      sessionTools(tools, true, () => undefined),
      [],
    );
  });

  it('requires explicit boolean grants and supports revoking both', () => {
    assert.equal(sessionPermissions(undefined), undefined);
    assert.equal(sessionPermissions({ debug: false, autoApprove: false }), undefined);
    assert.throws(() => sessionPermissions({ autoApprove: true }));
    assert.throws(() => sessionPermissions({ debug: 'true', autoApprove: true }));
    const grant = { debug: false, autoApprove: true };
    assert.deepEqual(sessionPermissions(grant), grant);
  });
});

function pending(toolName = 'code_workspace'): PendingRunApproval {
  return {
    approvalRequestId: 'proposal',
    checkpointId: 'private checkpoint',
    status: 'pending',
    createdAt: new Date().toISOString(),
    summary: 'Check the proposed operation',
    gatedToolCalls: [
      {
        toolName,
        providerCallId: 'private call',
        summary: 'Review this edit',
        requestedPayloadPreview: 'private preview',
        displayArguments: {
          value: {
            action: 'write',
            path: 'src/index.ts',
            revision: 'new',
            content: 'private body',
            label: { text: 'private nested argument' },
          },
          redactions: [],
          collapsed: [],
        },
      },
    ],
  };
}

describe('Code run approvals', () => {
  it('only lets the main task clear a resolved approval when polling the run', async () => {
    const session = managedSession();
    const { host, job } = session.groupFixture();
    const { row } = job;
    const run = { statusDetail: 'waiting_for_approval' };
    Object.defineProperty(host, 'runs', { value: { getRun: async () => run } });

    try {
      row.approval = projectCodeApproval(pending(), false);
      job.side = true;
      await assert.rejects(host['observeRun'](job, row.run!, row.actor!), { status: 422 });
      run.statusDetail = 'running';
      assert.equal(await host['observeRun'](job, row.run!, row.actor!), run);
      assert.equal(row.approval?.id, 'proposal');

      job.side = false;
      assert.equal(await host['observeRun'](job, row.run!, row.actor!), run);
      assert.equal(row.approval, undefined);
    } finally {
      host.journal.close();
      rmSync(session.dir, { recursive: true, force: true });
    }
  });

  it('keeps browser approvals pending but rejects proposals containing a debugger action', async () => {
    const session = managedSession();
    const { host, job } = session.groupFixture();
    const { row } = job;
    const run = { statusDetail: 'waiting_for_approval' };
    let proposal = pending('code_browser');
    const rejected: string[] = [];
    Object.defineProperty(host, 'runs', {
      value: {
        getRun: async () => run,
        getPendingRunApproval: async () => proposal,
        rejectRunApproval: async (_run: string, id: string) => rejected.push(id),
      },
    });

    try {
      row.permissions = { autoApprove: false, debug: true };
      row.approval = projectCodeApproval(proposal, true);
      host.journal.save(row);
      const revoked = host.revokePermissions(row.owner, row.id, {
        version: row.version,
        permissions: { autoApprove: false, debug: false },
      });
      assert.equal(revoked.approval?.id, proposal.approvalRequestId);

      proposal = { ...pending('code_browser'), approvalRequestId: 'next-browser' };
      assert.equal(await host['observeRun'](job, row.run!, row.actor!), run);
      assert.equal(row.approval?.id, 'next-browser');
      assert.deepEqual(rejected, []);

      proposal = {
        ...proposal,
        approvalRequestId: 'mixed',
        gatedToolCalls: [...proposal.gatedToolCalls, ...pending('workspace_debug_start').gatedToolCalls],
      };
      assert.equal(await host['observeRun'](job, row.run!, row.actor!), run);
      assert.equal(row.approval, undefined);
      assert.deepEqual(rejected, ['mixed']);
    } finally {
      host.journal.close();
      rmSync(session.dir, { recursive: true, force: true });
    }
  });
});

describe('Code tool approval display', () => {
  it('identifies a worker import without reading its internal receipt aloud', () => {
    const request = pending();
    request.gatedToolCalls[0].displayArguments!.value = {
      action: 'write', path: 'notes.md', revision: 'agent:internal-review-id',
    };
    const result = projectCodeApproval(request, false);
    assert.equal(result.tools[0].detail, 'action: "write"\npath: "notes.md"\nApply a proposed agent edit');
  });

  it('includes every gated action and only selected display fields', () => {
    const request = pending();
    request.gatedToolCalls.push(...pending('workspace_debug_start').gatedToolCalls);
    const result = projectCodeApproval(request, true);
    assert.equal(result.id, 'proposal');
    assert.equal(result.tools.length, 2);
    assert.equal(result.tools[0].detail, 'action: "write"\npath: "src/index.ts"\nrevision: "new"');
    assert.ok(!JSON.stringify(result).includes('private'));
  });

  it('refuses unrelated tools, stale approvals and unapproved debugger use', () => {
    for (const name of ['workspace_debug_unknown', 'workspace_debug_toString', 'calculator']) {
      assert.throws(() => projectCodeApproval(pending(name), true), { status: 403 });
    }
    assert.throws(() => projectCodeApproval(pending('workspace_debug_start'), false), { status: 403 });
    assert.throws(() => projectCodeApproval({ ...pending(), status: 'expired' }, true), { status: 403 });
    assert.throws(() => projectCodeApproval({ ...pending(), gatedToolCalls: [] }, true), { status: 403 });
  });

  it('retains only the delivered final text of the completed turn if report was omitted', () => {
    const result = {
      status: 'completed',
      runId: 'current',
      message: {
        conversationId: 'task',
        role: 'assistant',
        content: [
          { type: 'intermediate_text', text: 'Looking' },
          { type: 'reasoning_text', text: 'Excluded' },
          { type: 'text', text: 'Ready' },
        ],
      },
    };
    assert.equal(finalCodeAnswer(result, 'current', 'task'), 'Ready');
    assert.equal(finalCodeAnswer(result, 'older', 'task'), undefined);
    assert.equal(finalCodeAnswer(result, 'current', 'other'), undefined);
    assert.equal(finalCodeAnswer({ ...result, status: 'failed' }, 'current', 'task'), undefined);
    result.message.role = 'user';
    assert.equal(finalCodeAnswer(result, 'current', 'task'), undefined);
  });
});
