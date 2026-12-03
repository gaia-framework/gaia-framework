import assert from 'node:assert/strict';
import { SocketAuthorizationError } from '../../types/SocketAuthorizationError.js';
import {
  copyWorkspaceGuiDelivery, copyWorkspaceGuiInvocation, workspaceGuiInvocation,
  WORKSPACE_GUI_DELIVERY_ACTION
} from './workspaceGuiDelivery.js';
import type { WorkspaceGuiDeliveryRequest } from '../../application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';

const proof: WorkspaceGuiDeliveryRequest = {
  binding: { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 3 },
  commandId: 'original-command', action: 'gui_type', payload: { text: 'original' }, expectedEpoch: 2,
  actor: {
    version: 1, kind: 'human', viewId: 'view', operationId: 'operation', session: {
      userId: 'owner', sessionId: 'verified-session', authSessionVersion: 0, accessExpiresAt: 2_000_000_000_000
    }
  }
};

describe('Workspace GUI delivery wire', () => {
  it('puts the required discriminator outside the guest action and copies every accepted reference', () => {
    const input = structuredClone(proof), request = workspaceGuiInvocation(input, { timeoutMs: 1000 });
    (input.payload as { text: string }).text = 'late mutation';
    assert.equal(request.action, WORKSPACE_GUI_DELIVERY_ACTION);
    assert.equal(request.payload, null);
    assert.equal(request.idempotencyKey, proof.commandId);
    assert.equal((request.workspaceGuiDelivery!.payload as { text: string }).text, 'original');
    // An older consumer copies only these existing fields; it cannot discover an actionable gui_* command.
    const oldFrame = { id: request.idempotencyKey, action: request.action, payload: request.payload };
    assert.equal(oldFrame.action, WORKSPACE_GUI_DELIVERY_ACTION);
    assert.equal(oldFrame.payload, null);
    assert.equal(JSON.stringify(oldFrame).includes('verified-session'), false);
  });

  it('refuses unknown versions, extra credential fields, actor mismatch and incomplete mutation admission', () => {
    for (const invalid of [{ ...proof, actor: { ...proof.actor, version: 2 } }, { ...proof, expectedEpoch: undefined },
    { ...proof, actor: { ...proof.actor, token: 'FORBIDDEN_FIXTURE_TOKEN' } },
    { ...proof, binding: { ...proof.binding, userId: 'other' } }]) {
      assert.throws(() => copyWorkspaceGuiDelivery(invalid), SocketAuthorizationError);
    }
    const screenshot = { ...proof, action: 'gui_screenshot', payload: {}, expectedEpoch: undefined };
    assert.equal(copyWorkspaceGuiDelivery(screenshot).action, 'gui_screenshot');
    assert.throws(() => copyWorkspaceGuiDelivery({ ...screenshot, expectedEpoch: 2 }), SocketAuthorizationError);
  });

  it('rejects bound plain GUI and missing/altered wrapper metadata while preserving ordinary commands', () => {
    const guarded = workspaceGuiInvocation(proof, { timeoutMs: 1000 });
    for (const request of [{ ...guarded, action: 'gui_type', workspaceGuiDelivery: undefined },
    { ...guarded, workspaceGuiDelivery: undefined }, { ...guarded, idempotencyKey: 'replacement' },
    { ...guarded, action: '__gaia_workspace_gui_delivery_v2' }]) {
      assert.throws(() => copyWorkspaceGuiInvocation(request, 'workspace-runner'), SocketAuthorizationError);
    }
    for (const action of ['exec', 'command_status']) {
      const plain = { targetId: 'workspace', action, payload: {}, timeoutMs: 1000 };
      assert.deepEqual(copyWorkspaceGuiInvocation(plain, 'workspace-runner'), plain);
    }
  });
});
