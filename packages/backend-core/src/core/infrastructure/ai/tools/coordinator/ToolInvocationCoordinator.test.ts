import assert from 'node:assert/strict';
import { expect } from 'chai';
import { ToolInvocationCoordinator } from './ToolInvocationCoordinator.js';

describe('ToolInvocationCoordinator', () => {
  it('requires the captured physical machine connection for a native reply', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const result = coordinator.waitFor<string>('same-operation', 100, 'workspace-machine:current-physical');
    coordinator.settle('same-operation', true, 'unbound', 'workspace-machine');
    coordinator.settle('same-operation', true, 'stale', 'workspace-machine', 'old-physical');
    coordinator.settle('same-operation', true, 'current', 'workspace-machine', 'current-physical');
    expect(await result).to.equal('current');
  });

  it('does not let one routed response scope settle another scope', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const result = coordinator.waitFor<string>('shared-id', 100, 'connected-device');

    coordinator.settle('shared-id', true, 'forged-bot-response', 'bot-delivery');
    setTimeout(() => {
      coordinator.settle('shared-id', true, 'device-response', 'connected-device');
    }, 1);

    expect(await result).to.equal('device-response');
  });

  it('preserves typed failures supplied by a response adapter', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const expected = new Error('typed failure');
    const result = coordinator.waitFor('failure-id', 100, 'connected-device');

    coordinator.settle('failure-id', false, expected, 'connected-device');

    await assert.rejects(result, error => error === expected);
  });
});
