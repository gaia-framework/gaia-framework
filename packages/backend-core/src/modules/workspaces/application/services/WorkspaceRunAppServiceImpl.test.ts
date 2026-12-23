import { consumeFreshWorkspaceRouteRefusal, freshWorkspaceCommandClaim } from '../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { WorkspaceRunAppServiceImpl } from "./WorkspaceRunAppServiceImpl.js";
import { WorkspaceRunRepository } from "../../domain/ports/repositories/WorkspaceRunRepository.js";
import { JwtService } from "../../../../shared/interfaces/JwtService.js";
import { ConfigService } from "@gaia-framework/config";
import { VncPasswordCache } from "../../../../core/infrastructure/ai/tools/implementations/workspace-gui/cache/VncPasswordCache.js";
import { WorkspaceRunnerProviderService } from "../../domain/ports/providers/WorkspaceRunnerProviderService.js";
import { WorkspaceRun, WorkspaceRunnerProvider } from "../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import assert from 'node:assert/strict';
import { WorkspaceRunAuthenticationError } from '../../domain/errors/WorkspaceRunAuthenticationError.js';
import { WorkspaceExecutionProfileRegistry } from '../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import { ComputerAppServiceImpl } from './computers/ComputerAppServiceImpl.js';
import { DurableWorkspaceService } from './DurableWorkspaceService.js';
import { MachineRouteUnavailableError } from '../../../../shared/domain/errors/MachineRouteUnavailableError.js';

use(chaiAsPromised);

describe("WorkspaceRunAppServiceImpl", () => {
  let repo: sinon.SinonStubbedInstance<WorkspaceRunRepository>;
  let jwtService: sinon.SinonStubbedInstance<JwtService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let vncPasswordCache: sinon.SinonStubbedInstance<VncPasswordCache>;
  let runnerProviderService: sinon.SinonStubbedInstance<WorkspaceRunnerProviderService>;
  let service: WorkspaceRunAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repo = {
      create: sandbox.stub(),
      findById: sandbox.stub(),
      transitionStatus: sandbox.stub().resolves({} as WorkspaceRun),
      findActiveRunsByUserId: sandbox.stub()
    } as unknown as sinon.SinonStubbedInstance<WorkspaceRunRepository>;
    jwtService = {
      sign: sandbox.stub(),
      verify: sandbox.stub()
    } as unknown as sinon.SinonStubbedInstance<JwtService>;
    configService = {
      getOptionalString: sandbox.stub(),
      getOptionalBoolean: sandbox.stub(),
      getOptionalNumber: sandbox.stub(),
      getString: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConfigService>;
    configService.getOptionalBoolean.withArgs('workspace-executor.enabled').returns(true);
    configService.getOptionalString.withArgs('workspace-executor.provider').returns('docker');
    configService.getString.withArgs('workspace-executor.callbackHttpUrl').returns('http://host.docker.internal:3001/api/v1');
    configService.getString.withArgs('workspace-executor.callbackWebSocketUrl').returns('ws://host.docker.internal:3001/runner');
    vncPasswordCache = {
      set: sandbox.stub(),
      get: sandbox.stub(),
      delete: sandbox.stub().resolves()
    } as unknown as sinon.SinonStubbedInstance<VncPasswordCache>;
    runnerProviderService = {
      startWorkspace: sandbox.stub(),
      stopWorkspace: sandbox.stub().resolves()
    } as unknown as sinon.SinonStubbedInstance<WorkspaceRunnerProviderService>;

    service = new WorkspaceRunAppServiceImpl(
      repo,
      jwtService,
      configService,
      vncPasswordCache,
      runnerProviderService
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('read-only GUI wait authority', () => {
    function guiWait() {
      const run: WorkspaceRun = { id: 'workspace', userId: 'owner', parentRunId: 'parent', conversationId: 'conversation',
        status: 'running', durable: true, gui: true, generation: 1, createdAt: new Date(), runnerProvider: 'docker', runnerImage: 'fixture' };
      const durable = sandbox.createStubInstance(DurableWorkspaceService);
      durable.readGuiWaitIdentity.resolves(undefined);
      durable.requireMachineGuiAccess.rejects(new MachineRouteUnavailableError());
      const lifecycle = { getRunState: sandbox.stub().resolves({ status: 'running', conversationId: 'conversation' }) };
      repo.findById.resolves(run);
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache,
        runnerProviderService, durable, undefined, undefined, undefined, lifecycle);

      return { run, durable, lifecycle };
    }

    it('reads only the locally verified wait pin while strict active-route authorization still refuses', async () => {
      const { run, durable } = guiWait();
      assert.deepEqual(await service.readGuiControlWaitAuthority(run.id, run.userId, run.parentRunId!), { run });
      sinon.assert.calledOnceWithExactly(durable.readGuiWaitIdentity, run);
      sinon.assert.notCalled(durable.requireMachineGuiAccess);
      await assert.rejects(service.requireActiveRun(run.id, run.userId, run.parentRunId), MachineRouteUnavailableError);
    });

    it('marks only direct current-route refusal after read-only local GUI authority without changing the original error', async () => {
      const { run, durable } = guiWait();
      const error = new MachineRouteUnavailableError('observation');
      durable.requireMachineGuiAccess.rejects(error);
      const claim = { providerCallId: 'call', toolName: 'workspace_exec', executionStatus: 'executing',
        toolArguments: { runId: run.id, command: 'printf no' } };
      const current = { checkpointId: 'checkpoint', runId: run.parentRunId!, userId: run.userId,
        providerCallId: claim.providerCallId, toolName: claim.toolName, toolArguments: claim.toolArguments };
      const token = freshWorkspaceCommandClaim(current.checkpointId, current.runId, current.userId, claim);
      assert.equal(consumeFreshWorkspaceRouteRefusal(error, token, current), false);
      await assert.rejects(service.requireActiveRun(run.id, run.userId, run.parentRunId), caught => {
        assert.equal(caught, error); assert.equal(error.code, 'machine_route_unavailable');
        assert.equal(consumeFreshWorkspaceRouteRefusal(caught, token, current), true);
        assert.equal(consumeFreshWorkspaceRouteRefusal(caught, token, current), false); return true;
      });
      sinon.assert.notCalled(repo.create); sinon.assert.notCalled(repo.transitionStatus);
      sinon.assert.notCalled(runnerProviderService.startWorkspace); sinon.assert.notCalled(runnerProviderService.stopWorkspace);
      const unknown = new Error('Machine connection authority is unavailable');
      durable.requireMachineGuiAccess.rejects(unknown);
      const next = freshWorkspaceCommandClaim(current.checkpointId, current.runId, current.userId, claim);
      await assert.rejects(service.requireActiveRun(run.id, run.userId, run.parentRunId), caught => {
        assert.equal(caught, unknown); assert.equal(consumeFreshWorkspaceRouteRefusal(caught, next, current), false); return true;
      });
    });

    for (const invalid of ['owner', 'parent', 'terminal', 'starting', 'expired', 'gui', 'cancelled-parent'] as const) {
      it(`refuses ${invalid} before returning any wait authority`, async () => {
        const { run, durable, lifecycle } = guiWait();
        if (invalid === 'terminal') run.status = 'retained';
        if (invalid === 'starting') run.status = 'starting';
        if (invalid === 'expired') run.expiresAt = new Date(0);
        if (invalid === 'gui') run.gui = false;
        if (invalid === 'cancelled-parent') lifecycle.getRunState.resolves({ status: 'running', conversationId: 'conversation', cancelRequestedAt: new Date() });
        await assert.rejects(service.readGuiControlWaitAuthority(run.id, invalid === 'owner' ? 'foreign' : run.userId,
          invalid === 'parent' ? 'foreign' : run.parentRunId!));
        sinon.assert.notCalled(durable.readGuiWaitIdentity);
      });
    }

    it('bookends the allocation read with current workspace and parent authority', async () => {
      const { run, durable } = guiWait();
      durable.readGuiWaitIdentity.callsFake(async () => {
        repo.findById.resolves({ ...run, generation: 2 }); return undefined;
      });
      await assert.rejects(service.readGuiControlWaitAuthority(run.id, run.userId, run.parentRunId!), /authority_unavailable/);
    });
  });

  describe("startRun", () => {
    it('signs ephemeral local supervisor authority and passes its exact expiry without enabling renewal', async () => {
      configService.getOptionalString.withArgs('workspace-executor.jwtSecret').returns('fixture-secret');
      jwtService.sign.returns('local-token');
      runnerProviderService.startWorkspace.resolves({ runnerId: 'local', status: 'running', startedAt: new Date() });
      await service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage: 'local' });
      const [claims, , options] = jwtService.sign.firstCall.args;
      assert.deepEqual(claims, { scope: 'runner', ownerId: 'owner', localSupervisor: true, iat: Reflect.get(claims, 'iat') });
      const { env } = runnerProviderService.startWorkspace.firstCall.args[0];
      assert.equal(env.RUN_TOKEN, 'local-token');
      assert.equal(Date.parse(env.RUN_TOKEN_EXPIRES_AT), (Reflect.get(claims, 'iat') + Number(options?.expiresIn)) * 1000);
      assert(!('RUN_REFRESH_TOKEN' in env));
      assert(!('RUN_GENERATION' in env));
    });

    it('respects explicit headless intent even when the registry path contains gui', async () => {
      configService.getOptionalString.withArgs('workspace-executor.jwtSecret').returns('fixture-secret');
      jwtService.sign.returns('local-token');
      runnerProviderService.startWorkspace.resolves({ runnerId: 'local', status: 'running', startedAt: new Date() });
      await service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage: 'registry.example/guide/headless', requiresGui: false });
      const { env, ports } = runnerProviderService.startWorkspace.firstCall.args[0];
      assert.equal(ports, undefined);
      assert.equal(env.VNC_PASSWORD, undefined);
      sinon.assert.notCalled(vncPasswordCache.set);
    });

    it('uses the owner-checked Computer saved by the controlling Run and refuses overrides', async () => {
      const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'saved', revision: 'one', provider: 'docker', enabled: true,
        capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' } }], 'saved');
      const computers = sandbox.createStubInstance(ComputerAppServiceImpl);
      const placement = { profileId: 'saved', profileRevision: 'one', provider: 'docker' as const };
      computers.resolveForAdmission.resolves({ id: 'saved-computer', userId: 'owner', name: 'Computer', placement,
        status: 'ready', revision: 0, assignmentGeneration: 0, createdAt: new Date(), updatedAt: new Date() });
      const lookup = { getRunState: sandbox.stub().resolves({ status: 'running', conversationId: 'chat' }),
        getWorkspaceComputerId: sandbox.stub().resolves('saved-computer') };
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache,
        runnerProviderService, undefined, undefined, profiles, computers, lookup);
      configService.getOptionalString.withArgs('workspace-executor.jwtSecret').returns('fixture-secret');
      runnerProviderService.startWorkspace.resolves({ runnerId: 'runner', status: 'running', startedAt: new Date() });
      await service.startRun({ userId: 'owner', parentRunId: 'parent', runnerProvider: 'docker', runnerImage: 'fixture' });
      sinon.assert.calledOnceWithExactly(computers.resolveForAdmission, 'owner', 'saved-computer', undefined);
      expect(repo.create.firstCall.args[0]).to.include({ computerId: 'saved-computer', conversationId: 'chat' });
      sinon.assert.calledOnceWithExactly(lookup.getRunState, 'parent', 'owner');
      expect(repo.create.firstCall.args[0].placement).to.deep.equal(placement);
      await expect(service.startRun({ userId: 'owner', parentRunId: 'parent', computerId: 'forged',
        runnerProvider: 'docker', runnerImage: 'fixture' })).to.be.rejectedWith('cannot override');
      sinon.assert.calledOnce(repo.create);
    });

    it("rejects workspace execution before side effects when it is disabled", async () => {
      configService.getOptionalBoolean.withArgs('workspace-executor.enabled').returns(false);

      await expect(service.startRun({
        userId: "user-disabled",
        runnerImage: "my-cli-image",
        runnerProvider: "docker",
      })).to.be.rejectedWith("Workspace execution is disabled");

      sinon.assert.notCalled(repo.create);
      sinon.assert.notCalled(runnerProviderService.startWorkspace);
    });

    it('persists the resolved default Computer profile on new admission', async () => {
      configService.getOptionalString.withArgs('workspace-executor.jwtSecret').returns('fixture-secret');
      const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'new-default', revision: 'one', provider: 'docker', enabled: true,
        capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' } }], 'new-default');
      const computers = sandbox.createStubInstance(ComputerAppServiceImpl);
      computers.resolveForAdmission.resolves({ id: 'computer', userId: 'owner', name: 'Default',
        placement: { profileId: 'new-default', profileRevision: 'one', provider: 'docker' }, status: 'ready',
        revision: 0, assignmentGeneration: 0, createdAt: new Date(), updatedAt: new Date() });
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache,
        runnerProviderService, undefined, undefined, profiles, computers);
      runnerProviderService.startWorkspace.resolves({ runnerId: 'runner', status: 'running', startedAt: new Date() });
      await service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage: 'fixture' });
      expect(repo.create.firstCall.args[0].placement?.profileId).to.equal('new-default');
      expect(repo.create.firstCall.args[0].runnerProvider).to.equal('docker');
      expect(runnerProviderService.startWorkspace.firstCall.args[0].runnerProvider).to.equal('docker');
    });

    it('keeps legacy GUI images subject to a non-machine profile capability check', async () => {
      const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'headless', revision: 'one', provider: 'docker', enabled: true,
        capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' } }], 'headless');
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache,
        runnerProviderService, undefined, undefined, profiles);
      await expect(service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage: 'gui-executor',
        profileId: 'headless', requiresGui: false })).to.be.rejectedWith('does not support GUI execution');
      sinon.assert.notCalled(repo.create);
      sinon.assert.notCalled(runnerProviderService.startWorkspace);
    });

    it('refuses ephemeral machine execution before persistence or provisioning', async () => {
      const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'machine', revision: 'one', provider: 'docker', enabled: true,
        capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
        machine: { architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
          cpuMillis: 1000, memoryBytes: 536_870_912 } }], 'machine');
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache,
        runnerProviderService, undefined, undefined, profiles);
      await expect(service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage: 'fixture',
        profileId: 'machine' })).to.be.rejectedWith('requires a durable workspace');
      sinon.assert.notCalled(repo.create); sinon.assert.notCalled(runnerProviderService.startWorkspace);
    });

    it('refuses explicit GUI intent on a headless profile even for an opaque allowed image', async () => {
      const image = `sha256:${'a'.repeat(64)}`;
      const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'machine', revision: 'one', provider: 'docker', enabled: true,
        capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
        machine: { architecture: 'linux/amd64', supervisorImage: image, workloadImage: image,
          cpuMillis: 1000, memoryBytes: 536_870_912 } }], 'machine');
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache,
        runnerProviderService, undefined, undefined, profiles);
      await expect(service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage: image,
        profileId: 'machine', durable: true, requiresGui: true })).to.be.rejectedWith('does not support GUI execution');
      sinon.assert.notCalled(repo.create); sinon.assert.notCalled(runnerProviderService.startWorkspace);
    });

    it("rejects a provider that does not match the configured adapter", async () => {
      await expect(service.startRun({
        userId: "user-provider-mismatch",
        runnerImage: "my-cli-image",
        runnerProvider: "kubernetes",
      })).to.be.rejectedWith("Workspace runner provider does not match");

      sinon.assert.notCalled(repo.create);
      sinon.assert.notCalled(runnerProviderService.startWorkspace);
    });

    it('starts a temporary desktop by image digest and retires its VNC credential on finish', async () => {
      const runnerImage = 'sha256:' + 'a'.repeat(64);
      configService.getOptionalString.withArgs('workspace-executor.jwtSecret').returns('test-only');
      configService.getOptionalNumber.withArgs('workspace-executor.artifacts.maxTotalBytes').returns(536870912);
      jwtService.sign.returns('fixture-token');
      runnerProviderService.startWorkspace.resolves({ runnerId: 'test-id', startedAt: new Date(), status: 'running', vncHostPort: '5900' });
      repo.findById.callsFake(async () => ({ ...repo.create.firstCall.args[0], status: 'running', runnerId: 'test-id', createdAt: new Date() }));
      const { run, vncPassword } = await service.startRun({ userId: 'owner', runnerProvider: 'docker', runnerImage, requiresGui: true });
      assert(run.gui && vncPassword);
      const { env } = runnerProviderService.startWorkspace.firstCall.args[0];
      assert.equal(env.VNC_PASSWORD, vncPassword);
      assert.equal(env.GAIA_LOCAL_ARTIFACT_TOTAL_BYTES, '536870912');
      await service.finishRun(run.id);
      sinon.assert.calledWith(vncPasswordCache.delete, run.id);
    });

    it("should start a GUI run and return run info with VNC password and host port", async () => {
      const args = {
        userId: "user1",
        runnerImage: "my-gui-image",
        runnerProvider: "docker" as const
      };
      const runToken = "token";
      // Stub getRunToken to always return the same token
      sandbox.stub(service as any, "getRunToken").returns(runToken);
      vncPasswordCache.set.resolves();
      repo.create.resolves();
      repo.findById.resolves({
        id: "run-uuid",
        userId: args.userId,
        conversationId: undefined,
        status: "starting",
        runnerImage: args.runnerImage,
        runnerProvider: args.runnerProvider as WorkspaceRunnerProvider,
        metadata: undefined,
        expiresAt: undefined,
        maxDurationMs: undefined,
        idleTimeoutMs: undefined,
        createdAt: new Date()
      });
      runnerProviderService.startWorkspace.resolves({
        runnerId: "container-id",
        status: "running",
        startedAt: new Date(),
        vncHostPort: "32768"
      });
      const result = await service.startRun(args);

      expect(result.run).to.be.an("object");
      expect(result.vncPassword).to.be.a("string");
      expect(result.vncHostPort).to.equal("32768");
      expect(runnerProviderService.startWorkspace.firstCall.args[0].ports).to.deep.equal({
        portBindings: { '5900/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
        exposedPorts: { '5900/tcp': {} },
      });
      sinon.assert.calledOnce(vncPasswordCache.set);
      sinon.assert.calledOnce(repo.create);
      sinon.assert.calledOnce(runnerProviderService.startWorkspace);

      sinon.assert.calledWith(
        repo.transitionStatus,
        sinon.match.string, // runId (generated)
        ["starting"],
        "running",
        sinon.match({
          runnerId: "container-id",
          startedAt: sinon.match.date
        })
      );
    });

    it("should start a non-GUI run and return run info without VNC password/port", async () => {
      const args = {
        userId: "user2",
        runnerImage: "my-cli-image",
        runnerProvider: "docker" as const
      };
      const runToken = "token2";
      sandbox.stub(service as any, "getRunToken").returns(runToken);
      repo.create.resolves();
      repo.findById.resolves({
        id: "run-uuid2",
        userId: args.userId,
        conversationId: undefined,
        status: "starting",
        runnerImage: args.runnerImage,
        runnerProvider: args.runnerProvider as WorkspaceRunnerProvider,
        metadata: undefined,
        expiresAt: undefined,
        maxDurationMs: undefined,
        idleTimeoutMs: undefined,
        createdAt: new Date()
      });
      runnerProviderService.startWorkspace.resolves({
        runnerId: "container-id2",
        status: "running",
        startedAt: new Date()
      });
      const result = await service.startRun(args);

      expect(result.run).to.be.an("object");
      expect(result.vncPassword).to.be.undefined;
      expect(result.vncHostPort).to.be.undefined;
      expect(runnerProviderService.startWorkspace.firstCall.args[0].ports).to.be.undefined;
      sinon.assert.calledOnce(repo.create);
      sinon.assert.calledOnce(runnerProviderService.startWorkspace);

      sinon.assert.calledWith(
        repo.transitionStatus,
        sinon.match.string,
        ["starting"],
        "running",
        sinon.match({
          runnerId: "container-id2",
          startedAt: sinon.match.date
        })
      );
    });

    it("should handle failed container start", async () => {
      const args = {
        userId: "user3",
        runnerImage: "my-gui-image",
        runnerProvider: "docker" as const
      };
      const runToken = "token3";
      sandbox.stub(service as any, "getRunToken").returns(runToken);
      repo.create.resolves();
      repo.findById.resolves({
        id: "run-uuid3",
        userId: args.userId,
        conversationId: undefined,
        status: "starting",
        runnerImage: args.runnerImage,
        runnerProvider: args.runnerProvider as WorkspaceRunnerProvider,
        metadata: undefined,
        expiresAt: undefined,
        maxDurationMs: undefined,
        idleTimeoutMs: undefined,
        createdAt: new Date()
      });
      runnerProviderService.startWorkspace.resolves({
        runnerId: "container-id3",
        status: "failed",
        startedAt: new Date(),
        error: "Failed to start"
      });
      await expect(service.startRun(args)).to.be.rejectedWith("Runner container failed: Failed to start");

      sinon.assert.calledWith(
        repo.transitionStatus,
        sinon.match.string,
        ["starting"],
        "failed",
        sinon.match({
          lastError: "Failed to start",
          finishedAt: sinon.match.date
        })
      );
      sinon.assert.calledWith(vncPasswordCache.delete, sinon.match.string);
      sinon.assert.calledWith(runnerProviderService.stopWorkspace, "container-id3");
    });

    it("terminalizes provider exceptions and removes GUI credentials", async () => {
      sandbox.stub(service as any, "getRunToken").returns("token");
      repo.create.resolves();
      runnerProviderService.startWorkspace.rejects(new Error("provider unavailable"));

      await expect(service.startRun({
        userId: "user-provider-error",
        runnerImage: "my-gui-image",
        runnerProvider: "docker",
      })).to.be.rejectedWith("provider unavailable");

      sinon.assert.calledWith(
        repo.transitionStatus,
        sinon.match.string,
        ["starting"],
        "failed",
        sinon.match({ lastError: "provider unavailable", finishedAt: sinon.match.date }),
      );
      sinon.assert.calledWith(vncPasswordCache.delete, sinon.match.string);
    });

    it("stops a runner that starts after the durable run loses startup authority", async () => {
      sandbox.stub(service as any, "getRunToken").returns("token");
      repo.create.resolves();
      repo.transitionStatus.resolves(null);
      runnerProviderService.startWorkspace.resolves({
        runnerId: "orphan-candidate",
        status: "running",
        startedAt: new Date(),
      });

      await expect(service.startRun({
        userId: "user-race",
        runnerImage: "my-cli-image",
        runnerProvider: "docker",
      })).to.be.rejectedWith("Workspace run state changed");

      sinon.assert.calledOnceWithExactly(runnerProviderService.stopWorkspace, "orphan-candidate", { provider: 'docker' });
    });

    it('persists selected placement and uses it to clean up a failed candidate', async () => {
      const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'my-docker', revision: 'immutable-profile', provider: 'docker', enabled: true,
        capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' } }], 'my-docker');
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache, runnerProviderService, undefined, undefined, profiles);
      runnerProviderService.startWorkspace.resolves({ runnerId: 'failed-docker', status: 'failed', startedAt: new Date(), error: 'candidate failed' });
      configService.getOptionalString.withArgs('workspace-executor.jwtSecret').returns('fixture-secret');
      await expect(service.startRun({ userId: 'owner', runnerImage: 'immutable', runnerProvider: 'docker', profileId: 'my-docker' }))
        .to.be.rejectedWith('candidate failed');
      const placement = { profileId: 'my-docker', profileRevision: 'immutable-profile', provider: 'docker' as const };
      expect(repo.create.firstCall.args[0].placement).to.deep.equal(placement);
      expect(runnerProviderService.startWorkspace.firstCall.args[0].placement).to.deep.equal(placement);
      sinon.assert.calledOnceWithExactly(runnerProviderService.stopWorkspace, 'failed-docker', placement);
    });
  });

  describe("finishRun", () => {
    it("should finish a run and clean up VNC password and container", async () => {
      const runId = "run-uuid4";
      const run: WorkspaceRun = {
        id: runId,
        userId: "user4",
        conversationId: undefined,
        status: "running",
        runnerImage: "my-gui-image",
        runnerProvider: "docker",
        metadata: undefined,
        expiresAt: undefined,
        maxDurationMs: undefined,
        idleTimeoutMs: undefined,
        createdAt: new Date(),
        runnerId: "container-id4"
      };

      repo.findById.resolves(run);
      vncPasswordCache.delete.resolves();
      runnerProviderService.stopWorkspace.resolves();

      await service.finishRun(runId);

      sinon.assert.calledWith(repo.transitionStatus, runId, ["running"], "completed", sinon.match({ finishedAt: sinon.match.date }));
      sinon.assert.calledWith(vncPasswordCache.delete, runId);
      sinon.assert.calledOnceWithExactly(runnerProviderService.stopWorkspace, "container-id4", { provider: 'docker' },
        undefined, `gaia-workspace-${runId}-1`);
    });

    it("should throw if run not found on finishRun", async () => {
      repo.findById.resolves(null);
      await expect(service.finishRun("bad-id")).to.be.rejectedWith("Run not found");
    });

    it("treats duplicate completion as idempotent without stopping the runner again", async () => {
      repo.findById.resolves({
        id: "run-completed",
        userId: "user4",
        status: "completed",
        runnerImage: "my-gui-image",
        runnerProvider: "docker",
        createdAt: new Date(),
        runnerId: "container-completed",
      });

      await service.finishRun("run-completed");

      sinon.assert.notCalled(repo.transitionStatus);
      sinon.assert.notCalled(vncPasswordCache.delete);
      sinon.assert.notCalled(runnerProviderService.stopWorkspace);
    });

    it("treats a concurrent identical completion winner as idempotent", async () => {
      const running: WorkspaceRun = {
        id: "run-race",
        userId: "user4",
        status: "running",
        runnerImage: "my-cli-image",
        runnerProvider: "docker",
        createdAt: new Date(),
        runnerId: "container-race",
      };
      repo.findById.onFirstCall().resolves(running);
      repo.findById.onSecondCall().resolves({ ...running, status: "completed" });
      repo.transitionStatus.resolves(null);

      await service.finishRun("run-race");

      sinon.assert.notCalled(runnerProviderService.stopWorkspace);
    });
  });

  describe("getRun", () => {
    it("should get run by id", async () => {
      const run: WorkspaceRun = { id: "run-uuid5", userId: "user5", status: "running", runnerImage: "img", runnerProvider: "docker", createdAt: new Date() };
      repo.findById.resolves(run);
      const result = await service.getRun("run-uuid5");
      expect(result).to.deep.equal(run);
    });
  });

  describe("listActiveRuns", () => {
    it("should list active runs", async () => {
      const runs: WorkspaceRun[] = [
        { id: "run-uuid6", userId: "user6", status: "running", runnerImage: "img", runnerProvider: "docker", createdAt: new Date() }
      ];
      repo.findActiveRunsByUserId.resolves(runs);
      const result = await service.listActiveRuns("user6");
      expect(result).to.deep.equal(runs);
    });
  });

  describe('local Docker supervisor authority', () => {
    for (const durable of [true, false]) for (const gui of [true, false]) {
      it(`binds ${durable ? 'durable' : 'ephemeral'} ${gui ? 'desktop' : 'headless'} Git to the active parent and current signed supervisor`, async () => {
        const profiles = new WorkspaceExecutionProfileRegistry([{ id: 'custom-local', revision: 'rev', enabled: true, provider: 'docker',
          capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' }
        }], 'custom-local');
        const run: WorkspaceRun = { id: 'workspace', userId: 'owner', parentRunId: 'parent', conversationId: 'conversation',
          placement: { profileId: 'custom-local', profileRevision: 'rev', provider: 'docker' }, computerId: 'computer',
          durable, gui, ...(durable && { generation: 4 }), runnerProvider: 'docker', createdAt: new Date(), status: 'running', runnerImage: 'fixture' };
        const lifecycle = { getRunState: sandbox.stub().resolves({ status: 'running', conversationId: 'conversation' }) };
        const machines = sandbox.createStubInstance(DurableWorkspaceService);
        service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache, runnerProviderService, machines,
          undefined, profiles, undefined, lifecycle);
        configService.getOptionalString.returns('fixture-secret');
        repo.findById.callsFake(async () => ({ ...run }));
        const claims = { scope: 'runner', sub: run.id, ownerId: run.userId, exp: Math.floor(Date.now() / 1000) + 3600,
          ...(durable && { generation: 4, protocol: 2 }) };
        jwtService.verify.returns(claims);
        assert.equal(service.usesIsolatedGit(run), true);
        await assert.rejects(service.verifyIsolatedGitRunnerCredential('old'), WorkspaceRunAuthenticationError);
        await assert.rejects(service.verifyRunTokenAndGetRun('old', 'standard-socket'), WorkspaceRunAuthenticationError);
        jwtService.verify.returns({ ...claims, localSupervisor: true });
        assert.equal((await service.verifyRunTokenAndGetRun('current', 'standard-socket')).id, run.id);
        const approval = await service.verifyIsolatedGitRunnerCredential('current');
        assert.equal(approval.run.id, run.id);
        assert.equal(approval.expiresAt, new Date(claims.exp * 1000).toISOString());
        sinon.assert.calledOnceWithExactly(lifecycle.getRunState, run.parentRunId, run.userId);
        sinon.assert.notCalled(machines.requirePrivateGuiAccess);
        sinon.assert.notCalled(machines.requireHeadlessMachineAccess);
        lifecycle.getRunState.resolves({ status: 'running', conversationId: 'conversation', cancelRequestedAt: new Date() });
        await assert.rejects(service.verifyIsolatedGitRunnerCredential('cancelled'), WorkspaceRunAuthenticationError);
        lifecycle.getRunState.resolves({ status: 'running', conversationId: 'replacement' });
        await assert.rejects(service.verifyIsolatedGitRunnerCredential('replacement'), WorkspaceRunAuthenticationError);
        lifecycle.getRunState.resolves({ status: 'running', conversationId: 'conversation' });
        run.status = 'starting';
        await assert.rejects(service.verifyIsolatedGitRunnerCredential('starting'), WorkspaceRunAuthenticationError);
        run.status = 'running';
        if (durable) {
          run.generation = 5;
          await assert.rejects(service.verifyIsolatedGitRunnerCredential('superseded'), WorkspaceRunAuthenticationError);
        }
        run.status = 'retained';
        await assert.rejects(service.verifyIsolatedGitRunnerCredential('retained'), WorkspaceRunAuthenticationError);
      });
    }
  });

  describe("verifyRunTokenAndGetRun", () => {
    it('requires a fresh uncancelled controlling Run on both sides of the starting transport check', async () => {
      const run: WorkspaceRun = { id: 'workspace', userId: 'owner', parentRunId: 'parent', conversationId: 'conversation',
        computerId: 'computer', placement: { profileId: 'private-gui', profileRevision: 'one', provider: 'docker' },
        generation: 1, durable: true, gui: true, status: 'starting', runnerImage: `sha256:${'a'.repeat(64)}`, runnerProvider: 'docker', createdAt: new Date() };
      const parent = { status: 'running', conversationId: 'conversation', cancelRequestedAt: null as Date | null };
      let cancelDuringCheck = false;
      type Args = ConstructorParameters<typeof DurableWorkspaceService>;
      const durable = new DurableWorkspaceService(repo, { verifyStartingGuiTransport: async () => {
        if (cancelDuringCheck) parent.cancelRequestedAt = new Date();
        return true;
      } } as unknown as Args[1], runnerProviderService, configService, jwtService,
      { getRunState: async () => ({ ...parent }) });
      Object.assign(durable, { profiles: new WorkspaceExecutionProfileRegistry([{ id: 'private-gui', revision: 'one', enabled: true, provider: 'docker',
        capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
        machine: { architecture: 'linux/amd64', supervisorImage: run.runnerImage, workloadImage: `sha256:${'b'.repeat(64)}`,
          guiProfile: 'gui-v1', cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 } }], 'private-gui') });
      assert.equal(durable.classifyGuiDelivery(run), 'private');
      assert.equal(durable.requiresPrivateGuiTransport(run), true);
      const historicalVnc = { ...run, computerId: undefined, placement: undefined, vncHostPort: '49152' };
      assert.equal(durable.classifyGuiDelivery(historicalVnc), 'legacy');
      assert.equal(durable.requiresPrivateGuiTransport(historicalVnc), false);
      assert.throws(() => durable.classifyGuiDelivery({ ...run, vncHostPort: '49152' }));
      assert.throws(() => durable.classifyGuiDelivery({ ...historicalVnc, vncHostPort: undefined }));
      assert.equal(await durable.verifyStartingGuiTransport(run), true);
      cancelDuringCheck = true;
      assert.equal(await durable.verifyStartingGuiTransport(run), false);
      parent.cancelRequestedAt = null; parent.status = 'cancelled';
      assert.equal(await durable.verifyStartingGuiTransport(run), false);
    });

    it('admits only the exact live starting GUI transport and keeps privileged credentials running-only', async () => {
      const durable = sandbox.createStubInstance(DurableWorkspaceService);
      durable.verifyStartingGuiTransport.resolves(true);
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache, runnerProviderService, durable,
        undefined, undefined, undefined, { getRunState: async () => ({ status: 'running', conversationId: 'conversation' }) });
      configService.getOptionalString.returns('fixture-secret');
      jwtService.verify.returns({ scope: 'runner', sub: 'workspace', ownerId: 'owner', generation: 1, protocol: 2,
        exp: Math.floor(Date.now() / 1000) + 60 });
      const run: WorkspaceRun = { id: 'workspace', userId: 'owner', parentRunId: 'parent', conversationId: 'conversation',
        generation: 1, runnerId: 'original-runner', durable: true, gui: true, status: 'starting',
        runnerImage: 'fixed', runnerProvider: 'docker', createdAt: new Date() };
      repo.findById.callsFake(async () => ({ ...run }));
      run.placement = { provider: 'docker', profileId: 'bound', profileRevision: 'original' };
      durable.requiresPrivateGuiTransport.returns(true);
      await assert.rejects(service.verifyRunTokenAndGetRun('original', 'standard-socket'), WorkspaceRunAuthenticationError);
      assert.equal((await service.verifyRunTokenAndGetRun('original')).id, run.id);
      assert.equal((await service.verifyGuiRunnerTransportCredential('original')).run.status, 'starting');
      await assert.rejects(service.verifyGuiRunnerCredential('original'), WorkspaceRunAuthenticationError);
      durable.verifyStartingGuiTransport.resolves(false);
      await assert.rejects(service.verifyGuiRunnerTransportCredential('original'), WorkspaceRunAuthenticationError);
      durable.verifyStartingGuiTransport.callsFake(async () => { run.parentRunId = 'replacement-parent'; return true; });
      await assert.rejects(service.verifyGuiRunnerTransportCredential('original'), WorkspaceRunAuthenticationError);
      run.status = 'running';
      assert.equal((await service.verifyGuiRunnerCredential('original')).run.status, 'running');
      sinon.assert.calledOnce(durable.requirePrivateGuiAccess);
      durable.requirePrivateGuiAccess.rejects(new Error('SYNTHETIC_ASSIGNMENT_OR_ORIGINAL_ENSURE_UNAVAILABLE'));
      await assert.rejects(service.verifyGuiRunnerCredential('original'), WorkspaceRunAuthenticationError);
      durable.requirePrivateGuiAccess.callsFake(async () => { run.computerId = 'replacement-computer'; });
      await assert.rejects(service.verifyGuiRunnerCredential('original'), WorkspaceRunAuthenticationError);
      jwtService.verify.returns({ scope: 'machine', sub: 'workspace', ownerId: 'owner', generation: 1, protocol: 2 });
      await assert.rejects(service.verifyGuiRunnerTransportCredential('machine-token'), WorkspaceRunAuthenticationError);
    });

    it('requires the live owner-scoped parent before and after private GUI machine verification', async () => {
      const durable = sandbox.createStubInstance(DurableWorkspaceService);
      const run: WorkspaceRun = { id: 'workspace', userId: 'owner', parentRunId: 'parent', conversationId: 'conversation',
        generation: 1, runnerId: 'original-runner', durable: true, gui: true, status: 'running',
        runnerImage: 'fixed', runnerProvider: 'docker', createdAt: new Date() };
      const parent = { status: 'running', conversationId: 'conversation', cancelRequestedAt: null as Date | null };
      const lookup = sandbox.stub().callsFake(async (id: string, userId: string) =>
        id === 'parent' && userId === 'owner' ? { ...parent } : null);
      service = new WorkspaceRunAppServiceImpl(repo, jwtService, configService, vncPasswordCache, runnerProviderService, durable,
        undefined, undefined, undefined, { getRunState: lookup });
      configService.getOptionalString.returns('fixture-secret');
      jwtService.verify.returns({ scope: 'runner', sub: 'workspace', ownerId: 'owner', generation: 1, protocol: 2,
        exp: Math.floor(Date.now() / 1000) + 60 });
      repo.findById.callsFake(async () => ({ ...run }));
      await service.verifyGuiRunnerCredential('original');
      sinon.assert.calledTwice(lookup);
      sinon.assert.alwaysCalledWithExactly(lookup, 'parent', 'owner');

      for (const change of [{ cancelRequestedAt: new Date() }, { status: 'cancelled' }, { status: 'paused' },
        { conversationId: 'different-conversation' }]) {
        Object.assign(parent, { status: 'running', conversationId: 'conversation', cancelRequestedAt: null }, change);
        durable.requirePrivateGuiAccess.resetHistory();
        await assert.rejects(service.verifyGuiRunnerCredential('original'), WorkspaceRunAuthenticationError);
        sinon.assert.notCalled(durable.requirePrivateGuiAccess);
      }
      Object.assign(parent, { status: 'running', conversationId: 'conversation', cancelRequestedAt: null });
      run.parentRunId = 'different-parent';
      await assert.rejects(service.verifyGuiRunnerCredential('original'), WorkspaceRunAuthenticationError);
      sinon.assert.notCalled(durable.requirePrivateGuiAccess);
      run.parentRunId = 'parent';

      for (const change of [{ cancelRequestedAt: new Date() }, { status: 'cancelled' }, { conversationId: 'different-conversation' }]) {
        Object.assign(parent, { status: 'running', conversationId: 'conversation', cancelRequestedAt: null });
        durable.requirePrivateGuiAccess.callsFake(async () => { Object.assign(parent, change); });
        await assert.rejects(service.verifyGuiRunnerCredential('original'), WorkspaceRunAuthenticationError);
      }
    });

    it('distinguishes credential rejection from a repository outage', async () => {
      configService.getOptionalString.returns('secret');
      jwtService.verify.throws(new Error('Invalid signature'));
      await assert.rejects(service.verifyRunTokenAndGetRun('invalid'), WorkspaceRunAuthenticationError);
      sinon.assert.notCalled(repo.findById);

      jwtService.verify.returns({ scope: 'runner', sub: 'workspace', ownerId: 'owner' });
      const unavailable = new Error('Database unavailable');
      repo.findById.rejects(unavailable);
      await assert.rejects(service.verifyRunTokenAndGetRun('valid'), error => error === unavailable);
    });

    it("rejects access from a revoked candidate waiting for replacement", async () => {
      configService.getOptionalString.returns("secret");
      jwtService.verify.returns({ scope: "runner", sub: "durable-run", ownerId: "owner", generation: 2, protocol: 2 });
      const run: WorkspaceRun = {
        id: "durable-run", userId: "owner", durable: true, generation: 2,
        status: "queued", runnerImage: "img", runnerProvider: "docker", createdAt: new Date(),
      };
      repo.findById.resolves(run);

      await expect(service.verifyRunTokenAndGetRun("old-access")).to.be.rejectedWith("credential is no longer active");

      run.status = "starting";
      expect(await service.verifyRunTokenAndGetRun("candidate-access")).to.equal(run);
      run.status = "running";
      expect(await service.verifyRunTokenAndGetRun("candidate-access")).to.equal(run);
    });

    it("should verify run token and return run", async () => {
      configService.getOptionalString.returns("secret");
      jwtService.verify.returns({
        scope: "runner",
        sub: "run-uuid7",
        ownerId: "user7",
        aud: "gaia-runner-ws",
        iss: "gaia-backend"
      });
      const run: WorkspaceRun = { id: "run-uuid7", userId: "user7", status: "running", runnerImage: "img", runnerProvider: "docker", createdAt: new Date() };
      repo.findById.resolves(run);

      const result = await service.verifyRunTokenAndGetRun("token");
      expect(result).to.deep.equal(run);
    });
  });

  describe("getVncPassword", () => {
    it("should get VNC password if user matches", async () => {
      const run: WorkspaceRun = { id: "run-uuid8", userId: "user8", status: "running", runnerImage: "img", runnerProvider: "docker", createdAt: new Date() };
      repo.findById.resolves(run);
      vncPasswordCache.get.resolves("vncpass");
      const result = await service.getVncPassword("run-uuid8", "user8");
      expect(result).to.equal("vncpass");
    });

    it("should return undefined VNC password if run not found or user mismatch", async () => {
      repo.findById.resolves(null);
      const result1 = await service.getVncPassword("bad-id", "user9");
      expect(result1).to.be.undefined;

      repo.findById.resolves({ id: "run-uuid9", userId: "user9", status: "running", runnerImage: "img", runnerProvider: "docker", createdAt: new Date() });
      const result2 = await service.getVncPassword("run-uuid9", "other-user");
      expect(result2).to.be.undefined;
    });
  });
});
