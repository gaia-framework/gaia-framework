import { expect } from 'chai';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { RuntimeOutputPublisher } from '../../../../../../domain/ports/services/runtime/RuntimeOutputPublisher.js';
import type { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import { AzureContainerInstanceService } from '../../../../../services/compute/azure/AzureContainerInstanceService.js';
import type { FileShareService } from '../../../../../services/storage/azure/AzureFileShareService.js';
import { ACIRuntimeExecutor } from './ACIRuntimeExecutor.js';

describe('ACIRuntimeExecutor', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function setup() {
    const logger = { info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub() } as unknown as LoggerService;
    const shares = {
      createFileShare: sandbox.stub().resolves(), createDirectory: sandbox.stub().resolves(),
      uploadFile: sandbox.stub().resolves(), downloadNotebook: sandbox.stub().resolves(), downloadOutputs: sandbox.stub().resolves(),
      deleteFileShare: sandbox.stub().resolves(), deleteExpiredRuntimeShares: sandbox.stub().resolves(),
      listFilesFromShare: sandbox.stub(), generateFileSasUrl: sandbox.stub(),
    } satisfies FileShareService;
    const containers = sandbox.createStubInstance(AzureContainerInstanceService);
    containers.executeCommandInNewContainer.resolves({ containerGroupName: 'group', containerName: 'container' });
    containers.waitForContainerTermination.resolves(0);
    containers.listContainerLogs.resolves('completed');
    containers.deleteContainerInstance.resolves();
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return ({
        'runtimeExecutor.aci.images.node': 'registry/node@sha256:abc',
        'runtimeExecutor.aci.subnetResourceId': '/subscriptions/s/resourceGroups/r/providers/Microsoft.Network/virtualNetworks/v/subnets/runtime',
      })[key] ?? '';
    });
    config.getNumber.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return ({
        'runtimeExecutor.docker.memoryMb': 1024, 'runtimeExecutor.docker.cpus': 1,
        'runtimeExecutor.maxStdoutBytes': 1024, 'runtimeExecutor.maxStderrBytes': 1024,
        'runtimeExecutor.timeoutMs': 10_000,
      })[key] ?? 0;
    });
    const outputPublisher = { publish: sandbox.stub().resolves([]) } satisfies RuntimeOutputPublisher;
    const executor = new ACIRuntimeExecutor(logger, shares, containers, config, outputPublisher);
    return { executor, shares, containers, outputPublisher };
  }

  it('marks readiness shares for reconciliation if immediate cleanup fails', async () => {
    const { executor, shares } = setup();
    shares.deleteFileShare.rejects(new Error('cleanup temporarily unavailable'));
    const start = Date.now();

    await executor.checkReadiness();
    const [name, metadata] = shares.createFileShare.firstCall.args;
    expect(name).to.match(/^gaia-runtime-probe-/);
    expect(Date.parse(metadata.gaiaexecutionexpiresat)).to.be.within(start + 60_000, Date.now() + 60_000);
    expect(shares.deleteFileShare.calledOnceWithExactly(name)).to.equal(true);
  });

  it('uses a private per-execution share, direct argv, termination acknowledgement, and cleanup', async () => {
    const { executor, shares, containers } = setup();
    const result = await executor.execute({ runtimeType: 'node', input: 'console.log(1)', userId: 'u', runId: 'r' });
    expect(result).to.include({ runtimeType: 'node', exitCode: 0, stdout: 'completed' });
    expect(shares.createFileShare.firstCall.args[0]).to.match(/^gaia-runtime-/);
    expect(containers.executeCommandInNewContainer.calledWithMatch({
      command: ['/usr/bin/env', 'node', '/runtime/input/script.js'], shareName: sinon.match(/^gaia-runtime-/),
    })).to.equal(true);
    expect(shares.deleteFileShare.calledOnce).to.equal(true);
    expect(containers.deleteContainerInstance.calledOnceWith('group')).to.equal(true);
  });

  it('reads notebook text from the internal share and publishes files from the output share', async () => {
    const { executor, shares, outputPublisher } = setup();
    shares.downloadNotebook.callsFake(async (_share, local) => {
      const outputs = [{ output_type: 'stream', text: ['hello', ' world'] }];
      await writeFile(join(local, 'executed.ipynb'), JSON.stringify({ nbformat: 4, cells: [{ cell_type: 'code', outputs }] }));
    });
    shares.downloadOutputs.callsFake(async (_share, local) => {
      await writeFile(join(local, 'result.txt'), 'download me');
    });
    outputPublisher.publish.callsFake(async ({ outputDirectory }) => {
      assert.equal(await readFile(join(outputDirectory, 'result.txt'), 'utf8'), 'download me');
      return [];
    });
    const result = await executor.execute({ runtimeType: 'python', input: 'print(1)', userId: 'u', runId: 'r' });
    assert.equal(result.stdout, 'hello world');
    assert.equal(outputPublisher.publish.callCount, 1);
  });

  it('reports malformed notebooks before publishing files and still cleans up the group and share', async () => {
    const { executor, shares, containers, outputPublisher } = setup();
    shares.downloadNotebook.callsFake(async (_share, local) => {
      await writeFile(join(local, 'executed.ipynb'), '{"cells":null}');
    });
    await assert.rejects(executor.execute({ runtimeType: 'python', input: '1', userId: 'u', runId: 'r' }), {
      code: 'runtime_execution_failed', message: 'Runtime returned an invalid notebook',
    });
    assert.equal(shares.downloadOutputs.called, false);
    assert.equal(outputPublisher.publish.called, false);
    assert.equal(containers.deleteContainerInstance.callCount, 1);
    assert.equal(shares.deleteFileShare.callCount, 1);
  });
});
