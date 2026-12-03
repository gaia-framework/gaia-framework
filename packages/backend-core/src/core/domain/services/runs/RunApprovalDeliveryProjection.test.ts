import { expect } from 'chai';
import type { PendingRunApproval, RunApprovalCompletedToolCall } from '../../models/runs/RunApproval.js';
import { projectApprovalPreviewEnvelopeForDelivery, projectPendingRunApprovalForDelivery } from './RunApprovalDeliveryProjection.js';

const safeStart = { version: 1, runId: '11111111-1111-4111-8111-111111111111', status: 'running' };
function call(output: unknown, error: unknown = undefined, toolName = 'workspace_gui_get_vnc_password', executionStatus = 'succeeded') {
  return { providerCallId: 'call', toolName, executionStatus, displayArguments: { value: { workspaceId: 'workspace' } },
    requestedPayloadPreview: { workspaceId: 'workspace' }, outputPreview: output, errorPreview: error };
}

function assertWithheld(value: unknown): void {
  expect(JSON.stringify(value)).not.to.contain('private-preview');
  expect(JSON.stringify(value)).to.contain('sensitive_tool_result_withheld');
}

describe('GUI public completed approval preview projection', () => {
  for (const [label, value] of [
    ['getter-output-and-error', call('private-preview', 'private-preview-error')],
    ['legacy-start', call({ url: 'private-preview' }, undefined, 'workspace_gui_run_start')],
    ['safe-start-with-error', call(safeStart, 'private-preview', 'workspace_gui_run_start')],
    ['failed-start', call(safeStart, undefined, 'workspace_gui_run_start', 'failed')],
  ] as const) {
    it(`withholds ${label} as a complete output/error tuple without modifying identity or source`, () => {
      const envelope = { completedToolCalls: [value], approvalRequestId: 'request', checkpointId: 'checkpoint', summary: 'ordinary' };
      const before = JSON.stringify(envelope);
      const result = projectApprovalPreviewEnvelopeForDelivery(envelope) as typeof envelope;
      assertWithheld(result);
      expect(result.completedToolCalls[0]).not.to.have.property('errorPreview');
      expect(result.completedToolCalls[0]).to.include({ providerCallId: value.providerCallId,
        toolName: value.toolName, executionStatus: value.executionStatus });
      expect(result.completedToolCalls[0].displayArguments).to.equal(value.displayArguments);
      expect(result.completedToolCalls[0].requestedPayloadPreview).to.equal(value.requestedPayloadPreview);
      expect(JSON.stringify(envelope)).to.equal(before);
    });
  }

  it('allows succeeded strict startup and preserves ordinary rows and aliases by identity', () => {
    const startup = call(safeStart, undefined, 'workspace_gui_run_start');
    const ordinary = call('ordinary-output', 'ordinary-error', 'workspace_exec', 'failed');
    const alias = call('ordinary-output', undefined, 'workspace_gui_run_start_extra');
    const envelope = { completedToolCalls: [startup, ordinary, alias] };
    expect(projectApprovalPreviewEnvelopeForDelivery(envelope)).to.equal(envelope);
  });

  it('retains absent, unknown and malformed noncontract envelopes without recursive scanning', () => {
    for (const value of [null, 'ordinary', [], { completedToolCalls: null }, { arbitrary: { outputPreview: 'ordinary' } }]) {
      expect(projectApprovalPreviewEnvelopeForDelivery(value)).to.equal(value);
    }
  });

  it('withholds startup for an unknown stored execution state', () => {
    const value = { completedToolCalls: [call(safeStart, undefined, 'workspace_gui_run_start', 'unknown')] };
    const result = projectApprovalPreviewEnvelopeForDelivery(value) as typeof value;
    expect(JSON.stringify(result)).to.contain('sensitive_tool_result_withheld');
    expect(result.completedToolCalls[0].executionStatus).to.equal('unknown');
  });

  it('projects typed pending approval in order while preserving request, gated arguments and original bytes', () => {
    const ordinary: RunApprovalCompletedToolCall = { providerCallId: 'ordinary', toolName: 'workspace_exec', executionStatus: 'succeeded', outputPreview: 'ordinary' };
    const pending: PendingRunApproval = { approvalRequestId: 'request', checkpointId: 'checkpoint', summary: 'ordinary', status: 'pending',
      createdAt: '2026-10-25T00:00:00.000Z', gatedToolCalls: [{ providerCallId: 'gate', toolName: 'ordinary', summary: 'approve' }],
      completedToolCalls: [{ ...ordinary, providerCallId: 'gui', toolName: 'workspace_gui_get_vnc_password', outputPreview: 'private-preview' }, ordinary] };
    const before = JSON.stringify(pending);
    const result = projectPendingRunApprovalForDelivery(pending);
    assertWithheld(result);
    expect(result.completedToolCalls?.map(row => row.providerCallId)).to.deep.equal(['gui', 'ordinary']);
    expect(result.completedToolCalls?.[1]).to.equal(ordinary);
    expect(result.gatedToolCalls).to.equal(pending.gatedToolCalls);
    expect(result).to.include({ approvalRequestId: 'request', checkpointId: 'checkpoint', summary: 'ordinary', status: 'pending' });
    expect(JSON.stringify(pending)).to.equal(before);
  });

  it('never keeps a private error alongside an already withheld output', () => {
    const first = projectApprovalPreviewEnvelopeForDelivery({ completedToolCalls: [call('private-preview')] }) as { completedToolCalls: Array<Record<string, unknown>> };
    const value = { completedToolCalls: [{ ...first.completedToolCalls[0], errorPreview: 'private-preview-error' }] };
    const result = projectApprovalPreviewEnvelopeForDelivery(value) as typeof value;
    assertWithheld(result);
    expect(result.completedToolCalls[0]).not.to.have.property('errorPreview');
  });
});
