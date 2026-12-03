import assert from 'node:assert/strict';
import { WorkspaceExecutionProfileRegistry } from './WorkspaceExecutionProfileRegistry.js';
import type { WorkspaceExecutionProfile } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

function profile(id: string, enabled = true): WorkspaceExecutionProfile {
  return { id, enabled, provider: 'docker', revision: 'revision-1', capabilities: {
    gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container',
  } };
}

describe('Workspace execution profile registry', () => {
  it('changes new admission defaults without relocating saved placements', () => {
    const registry = new WorkspaceExecutionProfileRegistry([profile('original'), profile('new-default')], 'new-default');
    assert.equal(registry.resolveAdmission().id, 'new-default');
    assert.equal(registry.resolvePlacement({ profileId: 'original', profileRevision: 'revision-1', provider: 'docker' }).id, 'original');
  });

  it('disables new admission while retaining existing lifecycle access', () => {
    const registry = new WorkspaceExecutionProfileRegistry([profile('default'), profile('retired', false)], 'default');
    assert.throws(() => registry.resolveAdmission('retired'), /disabled/);
    assert.equal(registry.resolvePlacement({ profileId: 'retired', profileRevision: 'revision-1', provider: 'docker' }).id, 'retired');
  });

  it('refuses a changed or removed profile instead of falling back to Docker', () => {
    const registry = new WorkspaceExecutionProfileRegistry([profile('default')], 'default');
    assert.throws(() => registry.resolvePlacement({ profileId: 'default', profileRevision: 'old', provider: 'docker' }), /changed/);
    assert.throws(() => registry.resolvePlacement({ profileId: 'default', profileRevision: 'revision-1', provider: 'kubernetes' }), /changed/);
    assert.throws(() => registry.resolveAdmission('missing'), /unavailable/);
  });

  it('protects capabilities against mutation by callers and configuration owners', () => {
    const input = profile('default');
    const registry = new WorkspaceExecutionProfileRegistry([input], 'default');
    input.capabilities.symbolicLinks = false;
    assert.equal(registry.resolveAdmission().capabilities.symbolicLinks, true);
    assert.throws(() => { registry.resolveAdmission().enabled = false; }, TypeError);
  });

  it('rejects ambiguous identities and a disabled default at startup', () => {
    assert.throws(() => new WorkspaceExecutionProfileRegistry([profile('same'), profile('same')], 'same'), /duplicated/);
    assert.throws(() => new WorkspaceExecutionProfileRegistry([profile('../unsafe')], '../unsafe'), /invalid/);
    assert.throws(() => new WorkspaceExecutionProfileRegistry([profile('default', false)], 'default'), /disabled/);
  });
});
