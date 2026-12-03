import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { ACIRuntimeExecutor } from '../ai/tools/implementations/runtime/executors/ACIRuntimeExecutor.js';
import type { DockerRuntimeExecutor } from '../ai/tools/implementations/runtime/executors/DockerRuntimeExecutor.js';
import { RuntimeResourceCleanupMaintenanceTask } from './RuntimeResourceCleanupMaintenanceTask.js';

describe('RuntimeResourceCleanupMaintenanceTask', () => {
  it('reconciles only the configured backend', async () => {
    const config = {
      getBoolean: sinon.stub().withArgs('runtimeExecutor.enabled').returns(true),
      getString: sinon.stub().withArgs('runtimeExecutor.mode').returns('docker'),
    } as unknown as ConfigService;
    const docker = { reconcileStaleExecutions: sinon.stub().resolves() } as unknown as DockerRuntimeExecutor;
    const aci = { reconcileStaleExecutions: sinon.stub().resolves() } as unknown as ACIRuntimeExecutor;
    const task = new RuntimeResourceCleanupMaintenanceTask(config, docker, aci);

    expect(task.enabled).to.equal(true);
    expect(await task.run({ now: new Date(), trigger: 'interval' }))
      .to.deep.equal({ summary: 'Reconciled stale runtime execution resources' });
    sinon.assert.calledOnce((docker.reconcileStaleExecutions as sinon.SinonStub));
    sinon.assert.notCalled((aci.reconcileStaleExecutions as sinon.SinonStub));
  });
});
