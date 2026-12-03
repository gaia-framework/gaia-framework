import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Container } from 'inversify';
import { createConfigService } from '../../config/config.js';
import { SharedTypes } from '../../shared/di/types.js';
import { MachineTypes } from '../../modules/workspaces/infrastructure/di/machineTypes.js';
import { WorkspaceTypes } from '../../modules/workspaces/infrastructure/di/types.js';
import { registerWorkspaceMachineManagement } from './registerWorkspaceMachineManagement.js';
import { createWorkspaceExecutionProfiles } from '../../modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { ProfileMachineEnrollmentAuthorizer } from '../../modules/workspaces/application/services/machines/ProfileMachineEnrollmentAuthorizer.js';

describe('Optional production machine management composition', () => {
  const authorityKey = Buffer.alloc(32, 27).toString('base64');
  const settings = { enabled: true, audience: 'wss://machines.example/workspace-machines/connect', authorityKey };

  it('leaves the legacy installation without management bindings, SQL or extra listeners', () => {
    const container = new Container(), config = createConfigService({ nodeEnv: 'test' });
    container.bind(WorkspaceTypes.WorkspaceExecutionProfiles).toConstantValue(createWorkspaceExecutionProfiles(config));
    registerWorkspaceMachineManagement(container, config, true);
    assert.equal(container.isBound(MachineTypes.AuthenticationService), false);
    assert.equal(container.isBound(MachineTypes.CapacityRegistrationService), false);
    assert.equal(container.isBound(SharedTypes.MachineWebSocketUpgradeEndpoint), false);
    assert.equal(container.isBound(SharedTypes.KnexClient), false);
  });
  it('binds worker authority without opening an API endpoint and rejects Run-key reuse', () => {
    const container = new Container(), config = createConfigService({ nodeEnv: 'test', 'workspace-machines': settings });
    container.bind(WorkspaceTypes.WorkspaceExecutionProfiles).toConstantValue(createWorkspaceExecutionProfiles(config));
    registerWorkspaceMachineManagement(container, config, false);
    assert.equal(container.isBound(MachineTypes.OperationService), true);
    assert.equal(container.isBound(MachineTypes.CapacityRegistrationService), true);
    assert.equal(container.isBound(SharedTypes.MachineWebSocketUpgradeEndpoint), false);
    assert(container.get(MachineTypes.AuthorityProtector));
    const reused = createConfigService({ nodeEnv: 'test', 'workspace-machines': settings, 'workspace-executor': { jwtSecret: authorityKey } });
    assert.throws(() => registerWorkspaceMachineManagement(container, reused, true), /separate encryption key/);
  });
  it('refuses enrolling a legacy Docker Computer even when management is explicitly enabled', async () => {
    const profiles = createWorkspaceExecutionProfiles(createConfigService({ nodeEnv: 'test' }));
    const profile = profiles.resolveAdmission(), now = new Date();
    await assert.rejects(new ProfileMachineEnrollmentAuthorizer(profiles).assertEnrollmentAllowed({ id: 'computer', userId: 'owner',
      name: 'Legacy', placement: { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider }, status: 'stopped',
      revision: 0, assignmentGeneration: 0, createdAt: now, updatedAt: now }));
  });
});
