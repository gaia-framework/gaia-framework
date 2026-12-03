import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { RuntimeExecutionError } from '../../../../../domain/models/runtime/RuntimeExecution.js';
import { ACIRuntimeExecutor } from './executors/ACIRuntimeExecutor.js';
import { DockerRuntimeExecutor } from './executors/DockerRuntimeExecutor.js';
import { RuntimeExecutorService } from './RuntimeExecutorService.js';

describe('RuntimeExecutorService', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('rejects disabled execution with a stable category', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.withArgs('runtimeExecutor.enabled').returns(false);
    const service = new RuntimeExecutorService(
      sandbox.createStubInstance(ACIRuntimeExecutor), sandbox.createStubInstance(DockerRuntimeExecutor), config,
    );
    await expect(service.execute({ runtimeType: 'node', input: '1' }, { userId: 'u', runId: 'r' }))
      .to.be.rejectedWith(RuntimeExecutionError).then(error => expect(error.code).to.equal('runtime_disabled'));
  });

  it('routes a bounded authenticated request to Docker', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.withArgs('runtimeExecutor.enabled').returns(true);
    config.getNumber.withArgs('runtimeExecutor.maxInputBytes').returns(100);
    config.getString.withArgs('runtimeExecutor.mode').returns('docker');
    const docker = sandbox.createStubInstance(DockerRuntimeExecutor);
    docker.execute.resolves({ runtimeType: 'node', exitCode: 0, stdout: 'ok', outputs: [] });
    const service = new RuntimeExecutorService(sandbox.createStubInstance(ACIRuntimeExecutor), docker, config);
    const result = await service.execute({ runtimeType: 'node', input: 'console.log(1)' }, { userId: 'u', runId: 'r' });
    expect(result.stdout).to.equal('ok');
    expect(docker.execute.calledOnce).to.equal(true);
    expect(docker.execute.calledWithMatch({ userId: 'u', runId: 'r', runtimeType: 'node' })).to.equal(true);
  });

  it('rejects unsupported, empty, NUL, oversized, and unauthenticated requests', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.withArgs('runtimeExecutor.enabled').returns(true);
    config.getNumber.withArgs('runtimeExecutor.maxInputBytes').returns(4);
    const service = new RuntimeExecutorService(
      sandbox.createStubInstance(ACIRuntimeExecutor), sandbox.createStubInstance(DockerRuntimeExecutor), config,
    );
    for (const request of [
      { runtimeType: 'ruby', input: 'x' }, { runtimeType: 'node', input: '' },
      { runtimeType: 'node', input: 'x\0' }, { runtimeType: 'node', input: '12345' },
    ]) {
      await expect(service.execute(request, { userId: 'u', runId: 'r' })).to.be.rejectedWith('invalid');
    }
    await expect(service.execute({ runtimeType: 'node', input: 'x' }, { userId: 'u' })).to.be.rejectedWith('authenticated Run');
  });
});
