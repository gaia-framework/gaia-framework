import assert from 'node:assert/strict';
import type { PendingRunApproval } from '../../../src/core/domain/models/runs/RunApproval.js';
import { projectCodeApproval } from '../../../src/infrastructure/code/CodeApproval.js';
import { finalCodeAnswer } from '../../../src/infrastructure/code/RunActivity.js';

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

describe('Code tool approval display', () => {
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
