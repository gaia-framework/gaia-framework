import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { AzureContainerInstanceService } from './AzureContainerInstanceService.js';

describe('Azure runtime container request', () => {
  it('cancels the provisioning poll and deletes the group even before provisioning returns', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getString.withArgs('compute.azure.aci.subscriptionId').returns('test-subscription');
    config.getString.withArgs('compute.azure.aci.resourceGroup').returns('qa-eastus2');
    const logger = { info: sinon.stub(), debug: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
    const service = new AzureContainerInstanceService(logger, config);
    const controller = new AbortController();
    const error = new Error('Run cancelled');
    const pollUntilDone = sinon.stub().callsFake(async ({ abortSignal }) => {
      controller.abort(error);
      abortSignal.throwIfAborted();
    });
    const beginCreateOrUpdate = sinon.stub().resolves({ pollUntilDone });
    const beginDelete = sinon.stub().resolves({ pollUntilDone: sinon.stub().resolves() });
    Object.assign(service, { containerInstanceClient: { containerGroups: { beginCreateOrUpdate, beginDelete } } });

    await assert.rejects(service.executeCommandInNewContainer({
      command: ['node'], imageName: 'registry/node', shareName: 'share', subnetResourceId: 'subnet',
      cpu: 1, memoryInGB: 1, expiresAt: new Date(), abortSignal: controller.signal,
    }), error);

    const [group, name, , options] = beginCreateOrUpdate.firstCall.args;
    assert.equal(options.abortSignal, controller.signal);
    sinon.assert.calledOnceWithExactly(beginDelete, group, name);
  });

  it('uses the configured region and a Standard ACI request with a guarded interpreter command', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getString.withArgs('compute.azure.aci.subscriptionId').returns('test-subscription');
    config.getString.withArgs('compute.azure.aci.resourceGroup').returns('arbitrary-name');
    config.getOptionalString.withArgs('compute.azure.aci.region').returns('westus2');
    const logger: LoggerService = { info: sinon.stub(), debug: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
    const service = new AzureContainerInstanceService(logger, config);

    const create = sinon.stub().resolves({ pollUntilDone: sinon.stub().resolves() });
    Object.assign(service, { containerInstanceClient: { containerGroups: { beginCreateOrUpdate: create } } });
    const command = ['/usr/bin/env', 'node', '/runtime/input/script.js'];
    await service.executeCommandInNewContainer({
      command, imageName: 'registry/node', shareName: 'private-share', subnetResourceId: 'private-subnet',
      cpu: 1, memoryInGB: 1.5, expiresAt: new Date(),
    });

    const [group, , request] = create.firstCall.args;
    assert.equal(group, 'arbitrary-name');
    assert.equal(request.location, 'westus2');
    const [container] = request.containers;
    assert.deepEqual(container.securityContext, { privileged: false });
    assert.deepEqual(container.command.slice(4), command);
    assert.deepEqual(container.command.slice(0, 2), ['/bin/sh', '-ec']);
    assert.match(container.command[2], /10001:10001/);
    assert.match(container.command[2], /--no-new-privs/);
  });
});
