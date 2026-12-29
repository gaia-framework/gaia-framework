import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import type { User } from '../../../../user/domain/models/User.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { WorkspaceExecutionProfileRegistry } from '../../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import type { AuthenticatedRequest } from '../../../../../shared/types/authTypes.js';
import { WorkspaceGuiControlError, type WorkspaceGuiControl } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiControlRepository } from '../../../domain/ports/repositories/WorkspaceGuiControlRepository.js';
import { workspaceCommandHash } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import { copyWorkspaceGuiInvocation, workspaceGuiCommand } from '../../../../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { LocalSocketInvocationRouter } from '../../../../../infrastructure/routing/LocalSocketInvocationRouter.js';
import { AuthMiddlewareImpl } from '../../../../../infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';
import { createApiJsonParser } from '../../../../../infrastructure/server/createApiJsonParser.js';
import { TokenServiceImpl } from '../../../../auth/infrastructure/services/TokenServiceImpl.js';
import { ApiKeyAppServiceImpl } from '../../../../auth/application/services/api-keys/ApiKeyAppServiceImpl.js';
import { AuthorizationSessionServiceImpl } from '../../../../auth/application/services/sessions/AuthorizationSessionServiceImpl.js';
import { BrowserSessionCookieService } from '../../../../auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { HumanAuthorizationSessionLookupImpl } from '../../../../auth/infrastructure/services/HumanAuthorizationSessionLookupImpl.js';
import { UserServiceImpl } from '../../../../user/domain/services/UserServiceImpl.js';
import { WinstonLoggerService } from '../../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { WorkspaceGuiControlService } from '../../../application/services/gui/WorkspaceGuiControlService.js';
import { WorkspaceGuiInputDispatcher } from '../../../application/services/gui/WorkspaceGuiInputDispatcher.js';
import { WorkspaceGuiHumanService } from '../../../application/services/gui/WorkspaceGuiHumanService.js';
import { WorkspaceRunAppServiceImpl } from '../../../application/services/WorkspaceRunAppServiceImpl.js';
import { RoutedWorkspaceGuiTerminalReceiptReader } from '../../runners/RoutedWorkspaceGuiTerminalReceiptReader.js';
import { DesktopViewProvider, HttpsDesktopViewProvider } from './WorkspaceDesktopVideoResponse.js';
import { LiveKitDesktopViewProvider } from './LiveKitDesktopViewProvider.js';
import { DesktopLiveKitRooms } from './DesktopLiveKitRooms.js';
import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import { HttpsDesktopVideoTransport } from '../../runners/HttpsDesktopVideoTransport.js';
import { WorkspaceGuiController } from './WorkspaceGuiController.js';
import { WorkspacesController } from '../WorkspacesController.js';
import { WorkspaceLifecycleController } from '../WorkspaceLifecycleController.js';
import { WorkspacesRouter } from '../WorkspacesRouter.js';
import { workspacesHttpContract } from '../openapi/WorkspacesRouter.openapi.js';
import { workspaceGuiDragSampleSchema, workspaceGuiInputActionSchema, workspaceGuiViewQuerySchema } from '../requests/WorkspaceGuiRequestSchemas.js';

const workspaceId = 'workspace-example', parentRunId = 'run-example';
const view = { viewId: '00000000-0000-4000-8000-000000000002', generation: 3, parentRunId };
const operation = {
  operationId: '00000000-0000-4000-8000-000000000003',
  input: { action: 'gui_click', payload: { x: 20, y: 40, button: 1 } }
};
const prefix = `/runs/${workspaceId}/gui`;
class Controls implements WorkspaceGuiControlRepository {
  state: WorkspaceGuiControl | null = null;

  async find() { return structuredClone(this.state); }

  async compareAndSwap(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl) {
    if (JSON.stringify(expected) !== JSON.stringify(this.state)) return false;
    this.state = structuredClone(next);
    return true;
  }
}

function unused<T>(): T { return new Proxy({}, { get: () => { throw new Error('Unexpected port access'); } }) as T; }

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const document = createDocument({ openapi: '3.1.1', info: { title: 'GUI', version: 'test' }, paths: workspacesHttpContract.paths });
const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv); ajv.addSchema(document, 'https://gaia.example/gui-contract');
function matches(path: string, method: string, response: { status: number; body: unknown }) {
  const escaped = `/runs/{runId}/gui/${path}`.replaceAll('~', '~0').replaceAll('/', '~1');
  const validate = ajv.getSchema(`https://gaia.example/gui-contract#/paths/${escaped}/${method}/responses/${response.status}/content/application~1json/schema`);
  assert(validate);
  assert.equal(validate(response.body), true, ajv.errorsText(validate.errors));
}

function assertDesktopStreamHeaders(headers: Record<string, unknown>) {
  const response = 'https://gaia.example/gui-contract#/paths/~1runs~1{runId}~1gui~1video/post/responses/200';
  for (const name of ['Cache-Control', 'X-Accel-Buffering', 'X-Content-Type-Options']) {
    const validate = ajv.getSchema(response + '/headers/' + name + '/schema');
    assert(validate, name);
    assert.equal(validate(headers[name.toLowerCase()]), true, name);
  }
}

function fixture(profileOverride: Partial<WorkspaceExecutionProfile> = {}, tracked = false, video?: HttpsDesktopVideoTransport,
  samples?: ConstructorParameters<typeof WorkspaceGuiHumanService>[5], highRate = false, provider?: DesktopViewProvider) {
  // A hypothetical qualified private profile; the public configuration parser still refuses gui-v1.
  const profile: WorkspaceExecutionProfile = {
    id: 'private-gui', revision: 'private-gui-revision', provider: 'docker', enabled: true,
    capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
    machine: {
      ...(highRate ? { desktopMaxFps: 60 as const } : {}), ...(tracked ? { guiActivityVersion: 1 as const } : {}), architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
      cpuMillis: 1000, memoryBytes: 536_870_912, guiProfile: 'gui-v1'
    }, ...profileOverride
  };
  const profiles = new WorkspaceExecutionProfileRegistry([profile, {
    ...profile, id: 'legacy-default', enabled: true,
    provider: 'docker', machine: undefined, capabilities: {
      ...profile.capabilities, gui: true,
      isolation: 'host-container', storageKind: 'docker-volume'
    }
  }], 'legacy-default');
  const workspace: WorkspaceRun = {
    id: workspaceId, userId: 'owner', parentRunId, generation: 3, durable: true, gui: true,
    computerId: '00000000-0000-4000-8000-000000000010',
    placement: { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider },
    conversationId: 'conversation', status: 'running', runnerImage: 'fixture', runnerProvider: profile.provider, createdAt: new Date()
  };
  const account: User = {
    id: 'owner', type: 'user', status: 'active', role: 'user', authSessionVersion: 2,
    createdAt: new Date(), updatedAt: new Date()
  };
  const session = { active: true, id: 'verified-session', onValidate: async () => { } };
  const config = sinon.createStubInstance(ConfigService);
  config.getOptionalString.withArgs('auth.accessTokens.audience').returns('gaia-api');
  config.getOptionalString.withArgs('frontendBaseUrl').returns('https://gaia.example');
  config.getString.withArgs('nodeEnv').returns('development');
  config.getString.withArgs('auth.csrfHmacKey').returns('synthetic-gui-csrf-fixture-not-a-real-secret');
  const sessions = sinon.createStubInstance(AuthorizationSessionServiceImpl);
  sessions.validateActive.callsFake(async (id, owner, version) => {
    await session.onValidate();
    return session.active && id === session.id && owner === account.id && version === account.authSessionVersion;
  });
  const users = sinon.createStubInstance(UserServiceImpl);
  users.findByUserId.callsFake(async () => ({ ...account }));
  const tokens = sinon.createStubInstance(TokenServiceImpl);
  tokens.validateBearerToken.callsFake(token => ({
    isValid: token === 'human', decoded: token === 'human' ? {
      sub: account.id, token_use: 'access', aud: 'gaia-api', sid: session.id, azp: 'gaia-web', scope: 'openid',
      auth_time: 1, amr: ['password'], acr: 'baseline', gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 2,
      exp: Math.floor(Date.now() / 1000) + 3600,
    } : undefined
  }));
  const keys = sinon.createStubInstance(ApiKeyAppServiceImpl);
  keys.findByRawSecret.resolves({ id: 'key', userId: 'owner', name: 'fixture', hashedSecret: 'fixture', createdAt: new Date() });
  const cookies = new BrowserSessionCookieService(config, sessions);
  const auth = new AuthMiddlewareImpl(tokens, keys, users, unused(), sinon.createStubInstance(WinstonLoggerService),
    config, sessions, cookies, unused());
  const workspaces = sinon.createStubInstance(WorkspaceRunAppServiceImpl);
  workspaces.inspectOwnedRun.callsFake(async (id, owner) => {
    if (id !== workspaceId || owner !== workspace.userId) throw new Error('Workspace not found');
    return { ...workspace };
  });
  workspaces.requireActiveRun.callsFake(async (id, owner, parent) => {
    assert.equal(id, workspaceId);
    assert.equal(owner, workspace.userId);
    assert.equal(parent, parentRunId);
    return { ...workspace };
  });
  const router = sinon.createStubInstance(LocalSocketInvocationRouter);
  router.isConnected.resolves(true);
  const journal = { status: 'completed', state: undefined as unknown, onRead: async () => { } };
  const inputs: Array<{ id: string; action: string; payload: unknown }> = [];
  router.invoke.callsFake(async invocation => {
    assert.deepEqual(invocation.workspaceExpectation, { workspaceId, userId: 'owner', parentRunId, generation: 3 });
    if (invocation.action === 'workspace_gui_effect_status') return { version: 1, activity: 'settled' };
    if (invocation.action === 'command_status') {
      await journal.onRead();
      return journal.state;
    }
    const request = copyWorkspaceGuiInvocation(invocation, 'workspace-runner');
    assert.equal(request.workspaceGuiDelivery?.actor.kind, 'human');
    const { action, payload } = workspaceGuiCommand(request);
    const id = invocation.idempotencyKey!;
    if (action === 'gui_fence_pending') {
      const original = payload as { commandId: string; action: string; requestHash: string };
      journal.state = {
        status: 'completed', requestHash: original.requestHash,
        response: { id: original.commandId, action: original.action, success: false, error: 'gui_input_cancelled_before_execution' }
      };
      return { success: true };
    }
    inputs.push({ id, action, payload });
    journal.state = {
      status: journal.status, requestHash: workspaceCommandHash(action, payload),
      ...(journal.status === 'completed' ? {
        response: {
          id, action, success: true,
          payload: { image: 'cGl4ZWxz', privateDiagnostic: 'must not appear in input replies' }
        }
      } : {})
    };
    return { forgedDirectResult: true };
  });
  const humanSessions = new HumanAuthorizationSessionLookupImpl({ findByUserId: async () => ({ ...account }) }, sessions);
  const runs = { getRunState: async () => ({ status: 'running', conversationId: 'conversation' }) };
  const receipts = new RoutedWorkspaceGuiTerminalReceiptReader(workspaces, runs, router);
  const repository = new Controls(), controls = new WorkspaceGuiControlService(workspaces, runs, repository, receipts, humanSessions);
  const dispatcher = new WorkspaceGuiInputDispatcher(controls, router, receipts);
  const human = new WorkspaceGuiHumanService(workspaces, humanSessions, controls, dispatcher, profiles, samples);
  const controller = new WorkspaceGuiController(human, provider ?? (video && new HttpsDesktopViewProvider(video)));
  const workspacesRouter = new WorkspacesRouter(sinon.createStubInstance(WorkspacesController), new WorkspaceLifecycleController(workspaces), auth, controller);
  const app = express().use(cookieParser(), createApiJsonParser('/api/v1'), workspacesRouter.router);

  return { app, controller, human, repository, controls, inputs, journal, account, session, workspaces, router, cookies, workspace };
}

describe('Authenticated human GUI HTTP contracts and authority', () => {

  afterEach(() => sinon.restore());

  it('accepts bounded primary-button positions only with interactive pointer admission', () => {
    const p = { x: 1279, y: 799 };
    const input = { action: 'gui_drag', payload: { path: [p, p], interactive: true, buttonEdges: [p, p] } };
    assert(workspaceGuiInputActionSchema.safeParse(input).success);
    assert(workspaceGuiInputActionSchema.safeParse({ ...input, payload: { ...input.payload, buttonEdges: [] } }).success);
    for (const patch of [{ interactive: undefined }, { buttonEdges: Array(17).fill(p) },
    { buttonEdges: [{ x: 1280, y: 0 }] }, { path: [p, p, p] }]) {
      assert(!workspaceGuiInputActionSchema.safeParse({ ...input, payload: { ...input.payload, ...patch } }).success);
    }
    const sample = {
      ...view, operationId: '3c673351-ca6d-4048-9bc9-f58de4340827', epoch: 2,
      sequence: 1, ...p, release: true, buttonEdges: [p, p]
    };
    assert(workspaceGuiDragSampleSchema.safeParse(sample).success);
    assert(!workspaceGuiDragSampleSchema.safeParse({ ...sample, buttonEdges: [{ ...p, y: -1 }] }).success);
  });

  it('returns only fresh aggregate usage for the request owner and exact workspace generation', async () => {
    const sample = {
      workspaceId, generation: 3, observedAt: Date.now(), cpuMillis: 750, cpuLimitMillis: 2000,
      memoryBytes: 123456789, memoryLimitBytes: 2147483648, supports60: true
    };
    const samples = sinon.stub().resolves([sample]);
    const test = fixture({}, false, undefined, samples);
    const read = () => request(test.app).post(prefix + '/performance').auth('human', { type: 'bearer' }).send(view);
    const got = await read().expect(200);
    matches('performance', 'post', got);
    assert.equal(got.body.supports60, false);
    assert.deepEqual(Object.keys(got.body.usage).sort(), ['cpuLimitMillis', 'cpuMillis', 'memoryBytes', 'memoryLimitBytes', 'observedAt']);
    assert.equal(got.body.usage.cpuMillis, sample.cpuMillis);
    sample.generation++;
    assert.equal((await read().expect(200)).body.usage, null);
    sample.generation--;
    sample.observedAt -= 60_000;
    assert.equal((await read().expect(200)).body.usage, null);
    test.workspace.userId = 'another-owner';
    const denied = await read().expect(404);
    matches('performance', 'post', denied);
    assert.equal(samples.callCount, 3);
  });

  for (const surface of ['performance', 'https', 'livekit'] as const) {
    const endpoint = surface === 'performance' ? 'performance' : 'video';
    for (const revoked of ['session', 'generation'] as const) {
      it(`withholds ${surface} when the ${revoked} changes during a 60 fps capability read`, async () => {
        const started = deferred(), release = deferred();
        const bus = new HttpsDesktopVideoTransport(undefined, surface === 'livekit' ? 'livekit' : 'https', ['private-gui']);
        const rooms = sinon.createStubInstance(DesktopLiveKitRooms);
        const provider = surface === 'livekit' ? new LiveKitDesktopViewProvider(bus, rooms) : new HttpsDesktopViewProvider(bus);
        if (provider instanceof LiveKitDesktopViewProvider) assert.equal(provider.forProfile('private-gui'), provider);
        const open = sinon.spy(provider, 'open');
        const subscribe = sinon.spy(bus, 'subscribe');
        const samples = sinon.stub().callsFake(async () => {
          started.resolve();
          await release.promise;
          return [{
            workspaceId, generation: view.generation, observedAt: Date.now(), supports60: true,
            cpuMillis: 750, cpuLimitMillis: 2000, memoryBytes: 123456789, memoryLimitBytes: 2147483648
          }];
        });
        const test = fixture({}, false, undefined, samples, true, provider);
        const accept = surface === 'livekit'
          ? 'application/vnd.gaia.vp8; fps=60, application/vnd.gaia.livekit+ndjson'
          : 'application/vnd.gaia.vp8; fps=60';
        const response = request(test.app).post(`${prefix}/${endpoint}`).auth('human', { type: 'bearer' })
          .set('Accept', accept).send(view).then(result => result);

        await started.promise;
        if (revoked === 'session') test.session.active = false;
        else test.workspace.generation = view.generation + 1;
        release.resolve();

        const denied = await response;
        assert.equal(denied.status, revoked === 'session' ? 401 : 409);
        assert.deepEqual(denied.body, { code: revoked === 'session' ? 'workspace_gui_session_inactive' : 'workspace_gui_authority_unavailable' });
        matches(endpoint, 'post', denied);
        sinon.assert.calledOnce(samples);
        sinon.assert.notCalled(open);
        sinon.assert.notCalled(subscribe);
        sinon.assert.notCalled(rooms.open);
      });
    }
  }

  it('refuses a direct 60 fps request on a profile without operator opt-in', async () => {
    const test = fixture();
    const response = await request(test.app).post(prefix + '/video').auth('human', { type: 'bearer' })
      .set('Accept', 'application/vnd.gaia.vp8; fps=60').send(view).expect(406);
    matches('video', 'post', response);
  });

  for (const transport of ['https', 'livekit'] as const) {
    it('honors accepted desktop representations and quality values on ' + transport, async () => {
      const vp8 = 'application/vnd.gaia.vp8';
      const liveKit = 'application/vnd.gaia.livekit+ndjson';
      const open: DesktopViewProvider['open'] = async (res, { binding }) => {
        res.json({ frameRate: binding.frameRate, localCursor: binding.localCursor ?? false });
      };
      const provider = { provider: transport, open: sinon.spy(open) };
      const test = fixture({}, false, undefined, undefined, false, provider);
      const post = () => request(test.app).post(prefix + '/video').auth('human', { type: 'bearer' }).send(view);

      const refused = transport === 'https'
        ? [liveKit, vp8 + '; q=0, */*', 'application/json']
        : ['*/*', vp8, liveKit + '; q=0, */*'];
      for (const accept of refused) {
        const response = await post().set('Accept', accept).expect(406);
        assert.deepEqual(response.body, { code: 'desktop_transport_unavailable' });
        matches('video', 'post', response);
      }
      sinon.assert.notCalled(provider.open);

      const extra = transport === 'livekit' ? ', ' + liveKit : '';
      for (const accept of [
        vp8 + '; fps=60; q=0, ' + vp8 + '; fps=30; cursor=local',
        vp8 + '; fps=60; q=0.2, ' + vp8 + '; fps="30"; cursor="local"; q=0.8',
      ]) {
        const response = await post().set('Accept', accept + extra).expect(200);
        assert.deepEqual(response.body, { frameRate: 30, localCursor: true });
      }
      const explicit = await post().set('Accept', vp8 + '; fps=12; cursor=local' + extra).expect(200);
      assert.deepEqual(explicit.body, { frameRate: 12, localCursor: true });

      const legacy = transport === 'https' ? await post().expect(200) : await post().set('Accept', liveKit).expect(200);
      assert.deepEqual(legacy.body, { frameRate: 12, localCursor: false });
    });
  }

  it('documents and preserves each activity refusal without dispatching human input', async () => {
    for (const code of ['activity_unresolved', 'uncontained_activity', 'activity_history_unavailable'] as const) {
      const test = fixture({}, true);
      sinon.stub(test.controls, 'reconcileActivity').rejects(new WorkspaceGuiControlError(code));
      const response = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
        .send({ ...view, expectedRevision: null, target: 'human' }).expect(409);
      matches('control', 'post', response);
      assert.deepEqual(response.body, { code: `workspace_gui_${code}` });
      assert.equal(test.inputs.length, 0);
    }
  });

  it('keeps runtime, emitted query schema and actual HTTP aligned at the maximum safe generation boundary', async () => {
    const escaped = '/runs/{runId}/gui/control'.replaceAll('~', '~0').replaceAll('/', '~1');
    const parameters = document.paths!['/runs/{runId}/gui/control']!.get!.parameters!;
    const index = parameters.findIndex(parameter => 'name' in parameter && parameter.name === 'generation');
    assert(index >= 0);
    const validate = ajv.getSchema(`https://gaia.example/gui-contract#/paths/${escaped}/get/parameters/${index}/schema`);
    assert(validate);
    const maximum = 9007199254740991n;
    const generations = ['1', '999999999999999', '1000000000000000', '8999999999999999',
      '9000000000000000', '9007199254740990', '9007199254740991', '9007199254740992',
      '9999999999999999', '10000000000000000'];
    for (const generation of generations) {
      const accepted = BigInt(generation) <= maximum;
      assert.equal(workspaceGuiViewQuerySchema.safeParse({ ...view, generation }).success, accepted, `runtime: ${generation}`);
      assert.equal(validate(generation), accepted, `emitted schema: ${generation}`);
      const test = fixture();
      if (accepted) test.workspace.generation = Number(generation);
      const response = await request(test.app).get(`${prefix}/control`).auth('human', { type: 'bearer' })
        .query({ ...view, generation }).expect(accepted ? 200 : 400);
      matches('control', 'get', response);
      assert.equal(test.repository.state, null);
      assert.equal(test.inputs.length, 0);
    }
    for (let exponent = 1; exponent <= 15; exponent++) {
      const boundary = maximum - 10n ** BigInt(exponent);
      for (const value of [boundary - 1n, boundary, boundary + 1n]) {
        const generation = value.toString();
        assert.equal(workspaceGuiViewQuerySchema.safeParse({ ...view, generation }).success, true, `runtime decimal boundary: ${generation}`);
        assert.equal(validate(generation), true, `emitted decimal boundary: ${generation}`);
      }
    }
    for (const generation of ['0', '01', '+1', '1.0', '1e3', ' 1', '1\n']) {
      assert.equal(workspaceGuiViewQuerySchema.safeParse({ ...view, generation }).success, false, `runtime canonical text: ${generation}`);
      assert.equal(validate(generation), false, `emitted canonical text: ${generation}`);
    }
  });

  it('uses the executor activity preflight only for the opt-in placement with the same claimed metadata', async () => {
    for (const tracked of [false, true]) {
      const test = fixture({}, tracked);
      test.workspace.metadata = { guiActivityVersion: 1 };
      test.router.invoke.withArgs(sinon.match.has('action', 'workspace_gui_effect_status')).rejects(new Error('unsupported'));
      await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
        .send({ ...view, expectedRevision: null, target: 'human' }).expect(tracked ? 409 : 200);
      assert.equal(test.router.invoke.getCalls().some(call => call.args[0].action === 'workspace_gui_effect_status'), tracked);
    }
  });

  it('derives current human identity through actual authentication and supports explicit take/input/result/return', async () => {
    const test = fixture();
    const initial = await request(test.app).get(`${prefix}/control`).auth('human', { type: 'bearer' }).query(view).expect(200);
    matches('control', 'get', initial);
    assert.equal(initial.body.control, null);
    const take = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    matches('control', 'post', take);
    assert.equal(take.body.control.controller.currentView, true);
    assert(!JSON.stringify(take.body).includes(test.session.id));
    assert(!JSON.stringify(take.body).includes('sessionId'));
    const input = await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, expectedRevision: take.body.control.revision }).expect(200);
    matches('input', 'post', input);
    assert.equal(input.body.success, true);
    assert.deepEqual(Object.keys(input.body).sort(), ['action', 'commandId', 'success']);
    assert.equal(test.inputs.length, 1);
    const result = await request(test.app).post(`${prefix}/input/result`).auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, source: 'operation', epoch: take.body.control.epoch }).expect(200);
    matches('input/result', 'post', result);
    assert.deepEqual(result.body, input.body);
    assert.equal(test.inputs.length, 1);
    const returned = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: test.repository.state!.revision, target: 'run' }).expect(200);
    matches('control', 'post', returned);
    assert.equal(returned.body.control.controller.kind, 'run');
    assert.equal(returned.body.control.epoch, take.body.control.epoch + 1);
  });

  it('rejects API keys, forged owner/session authority and stale generation before any input', async () => {
    const test = fixture();
    const anonymous = await request(test.app).get(`${prefix}/control`).query(view).expect(401);
    matches('control', 'get', anonymous);
    const key = await request(test.app).get(`${prefix}/control`).set('x-api-key', 'sk-gaia-fixture').query(view).expect(403);
    matches('control', 'get', key);
    const forged = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human', userId: 'other', sessionId: 'forged' }).expect(400);
    matches('control', 'post', forged);
    const stale = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, generation: 2, expectedRevision: null, target: 'human' }).expect(409);
    matches('control', 'post', stale);
    assert.equal(test.repository.state, null);
    assert.equal(test.inputs.length, 0);
  });

  it('uses actual cookie Origin and CSRF validation for human control writes', async () => {
    const test = fixture(), body = { ...view, expectedRevision: null, target: 'human' };
    const cookie = 'gaia_access=human', csrf = test.cookies.createCsrfToken(test.session.id);
    for (const headers of [{ origin: 'https://evil.example', 'x-gaia-csrf': csrf }, { origin: 'https://gaia.example' }]) {
      const refused = await request(test.app).post(`${prefix}/control`).set('cookie', cookie).set(headers).send(body).expect(403);
      matches('control', 'post', refused);
      assert.equal(test.repository.state, null);
    }
    const accepted = await request(test.app).post(`${prefix}/control`).set('cookie', cookie).set('origin', 'https://gaia.example')
      .set('sec-fetch-site', 'same-origin').set('x-gaia-csrf', csrf).send(body).expect(200);
    matches('control', 'post', accepted);
  });

  it('requires explicit handoff and a current revision before another authenticated view can send input', async () => {
    const test = fixture(), otherView = { ...view, viewId: '00000000-0000-4000-8000-000000000004' };
    const first = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    const inspected = await request(test.app).get(`${prefix}/control`).auth('human', { type: 'bearer' }).query(otherView).expect(200);
    matches('control', 'get', inspected);
    assert.equal(inspected.body.control.controller.currentView, false);
    const refused = await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' })
      .send({ ...otherView, ...operation, expectedRevision: first.body.control.revision }).expect(409);
    matches('input', 'post', refused);
    assert.equal(test.inputs.length, 0);
    const handoff = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...otherView, expectedRevision: first.body.control.revision, target: 'human' }).expect(200);
    assert.equal(handoff.body.control.epoch, first.body.control.epoch + 1);
    await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, expectedRevision: first.body.control.revision }).expect(409);
    assert.equal(test.inputs.length, 0);
  });

  it('rejects malformed and unbounded GUI input using the same runtime and documented request validator', async () => {
    const test = fixture();
    const take = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    const escaped = '/runs/{runId}/gui/input'.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(`https://gaia.example/gui-contract#/paths/${escaped}/post/requestBody/content/application~1json/schema`);
    assert(validate);
    for (const input of [
      { action: 'gui_click', payload: { x: -1, y: 2, button: 1 } },
      { action: 'gui_type', payload: { text: 'x'.repeat(10_001) } },
      { action: 'gui_keypress', payload: { keys: [] } },
      { action: 'exec', payload: { command: 'unrelated' } },
    ]) {
      const body = { ...view, ...operation, input, expectedRevision: take.body.control.revision };
      assert.equal(validate(body), false);
      const response = await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' }).send(body).expect(400);
      matches('input', 'post', response);
    }
    assert.equal(test.inputs.length, 0);
    assert.equal(test.repository.state!.pendingInput, undefined);
  });

  it('documents the existing JSON parser HTML refusal before controller dispatch for malformed JSON', async () => {
    const test = fixture();
    const response = await request(test.app).post(`${prefix}/control`).set('content-type', 'application/json').send('{').expect(400);
    assert.match(response.headers['content-type'], /text\/html/);
    const escaped = '/runs/{runId}/gui/control'.replaceAll('~', '~0').replaceAll('/', '~1');
    const validate = ajv.getSchema(`https://gaia.example/gui-contract#/paths/${escaped}/post/responses/400/content/text~1html/schema`);
    assert(validate);
    assert.equal(validate(response.text), true);
    assert.equal(test.repository.state, null);
  });

  it('refuses ownership mismatch and disabled GUI without claiming controller state', async () => {
    const test = fixture();
    test.workspaces.inspectOwnedRun.rejects(new Error('Private ownership details'));
    test.workspace.placement = undefined;
    const response = await request(test.app).get(`${prefix}/control`).auth('human', { type: 'bearer' }).query(view).expect(404);
    matches('control', 'get', response);
    assert(!JSON.stringify(response.body).includes('Private'));
    assert.equal(test.repository.state, null);
    assert.equal(test.inputs.length, 0);
    const disabled = fixture();
    disabled.workspace.gui = false;
    const unavailable = await request(disabled.app).get(`${prefix}/control`).auth('human', { type: 'bearer' }).query(view).expect(503);
    matches('control', 'get', unavailable);
    assert.equal(disabled.repository.state, null);
  });

  it('refuses legacy, VNC, unassigned and changed persisted placements before controller or guest delivery', async () => {
    const changes: Array<(workspace: WorkspaceRun) => void> = [
      workspace => { workspace.placement = undefined; },
      workspace => { workspace.computerId = undefined; },
      workspace => { workspace.vncHostPort = '5901'; },
      workspace => { workspace.placement = { ...workspace.placement!, profileId: 'legacy-default' }; },
      workspace => { workspace.placement = { ...workspace.placement!, profileId: 'removed-profile' }; },
      workspace => { workspace.placement = { ...workspace.placement!, profileRevision: 'stale-revision' }; },
      workspace => { workspace.runnerProvider = 'kubernetes'; },
    ];
    for (const change of changes) {
      const test = fixture();
      change(test.workspace);
      const response = await request(test.app).get(`${prefix}/control`).auth('human', { type: 'bearer' }).query(view).expect(503);
      matches('control', 'get', response);
      assert.equal(response.body.code, 'workspace_gui_unavailable');
      assert.equal(test.repository.state, null);
      sinon.assert.notCalled(test.router.invoke);
    }
  });

  it('requires an enabled GUI-capable dedicated-machine profile with explicit private policy', async () => {
    const capabilities: WorkspaceExecutionProfile['capabilities'] = {
      gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine',
    };
    const changes: Partial<WorkspaceExecutionProfile>[] = [
      { enabled: false }, { machine: undefined }, { provider: 'kubernetes' },
      { capabilities: { ...capabilities, gui: false } },
      { capabilities: { ...capabilities, isolation: 'host-container' } },
      { capabilities: { ...capabilities, storageKind: 'docker-volume' } },
      {
        machine: {
          architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`,
          workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912
        }
      },
    ];
    for (const change of changes) {
      const test = fixture(change);
      const response = await request(test.app).get(`${prefix}/control`).auth('human', { type: 'bearer' }).query(view).expect(503);
      matches('control', 'get', response);
      assert.equal(test.repository.state, null);
      sinon.assert.notCalled(test.router.invoke);
    }
  });

  it('applies private placement eligibility to every human GUI entry before dispatch', async () => {
    const test = fixture();
    test.workspace.vncHostPort = '5901';
    for (const [path, body] of [
      ['control', { ...view, expectedRevision: null, target: 'human' }],
      ['input', { ...view, ...operation, expectedRevision: 1 }],
      ['input/result', { ...view, ...operation, source: 'operation', epoch: 1 }],
      ['input/result', { ...view, source: 'pending', expectedRevision: 1 }],
      ['screenshot', { ...view, operationId: operation.operationId }],
    ] as const) {
      const response = await request(test.app).post(`${prefix}/${path}`).auth('human', { type: 'bearer' }).send(body).expect(503);
      matches(path, 'post', response);
      assert.equal(test.repository.state, null);
      sinon.assert.notCalled(test.router.invoke);
    }
  });

  it('keeps unknown human input held and allows only its original result to release it after reconnect', async () => {
    const test = fixture();
    test.journal.status = 'outcome_unknown';
    const take = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    const failed = await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, expectedRevision: take.body.control.revision }).expect(409);
    matches('input', 'post', failed);
    const held = structuredClone(test.repository.state), pending = held!.pendingInput!;
    const handoff = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: held!.revision, target: 'run' }).expect(409);
    matches('control', 'post', handoff);
    assert.deepEqual(test.repository.state, held);
    test.journal.state = {
      status: 'completed', requestHash: pending.requestHash,
      response: { id: pending.commandId, action: pending.action, success: false, error: 'private executor error' }
    };
    const recovered = await request(test.app).post(`${prefix}/input/result`).auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, source: 'operation', epoch: held!.epoch }).expect(200);
    matches('input/result', 'post', recovered);
    assert.equal(recovered.body.success, false);
    assert(!JSON.stringify(recovered.body).includes('private'));
    assert.equal(test.inputs.length, 1);
    assert.equal(test.repository.state!.pendingInput, undefined);
  });

  for (const revoke of ['session', 'account', 'version'] as const) {
    it(`retains pending input and refuses response when ${revoke} is revoked during original-receipt delivery`, async () => {
      const test = fixture();
      const take = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
        .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
      test.journal.onRead = async () => {
        if (revoke === 'session') test.session.active = false;
        if (revoke === 'account') test.account.status = 'pending_deletion';
        if (revoke === 'version') test.account.authSessionVersion = 3;
      };
      const refused = await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' })
        .send({ ...view, ...operation, expectedRevision: take.body.control.revision }).expect(401);
      matches('input', 'post', refused);
      assert(test.repository.state!.pendingInput);
      assert.equal(test.inputs.length, 1);
    });
  }

  it('fences an input lost before admission and refuses its delayed delivery', async () => {
    const test = fixture();
    const take = await request(test.app).post(prefix + '/control').auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    const revision = take.body.control.revision;
    const read = {
      ...view, ...operation, source: 'operation', epoch: take.body.control.epoch,
      admissionRevision: revision, cancelIfUndelivered: true
    };
    const recover = (body: object) => request(test.app).post(prefix + '/input/result').auth('human', { type: 'bearer' }).send(body);
    test.journal.status = 'not_found';
    test.journal.state = { status: 'not_found' };
    await recover(read).expect(409);
    assert.equal(test.repository.state!.revision, revision);
    test.journal.state = { status: 'not_found', canFenceMissingGuiInput: true };
    await recover({ ...read, admissionRevision: revision + 1 }).expect(409);
    assert.equal(test.repository.state!.revision, revision);
    const result = await recover(read).expect(200);
    assert.equal(result.body.success, false);
    assert.equal(test.repository.state!.pendingInput, undefined);
    await request(test.app).post(prefix + '/input').auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, expectedRevision: revision }).expect(409);
    assert.equal((await recover(read).expect(200)).body.commandId, result.body.commandId);
    assert.equal(test.inputs.length, 0);
  });

  it('opts in to cancelling an undelivered input and releases only its authenticated receipt', async () => {
    const test = fixture();
    test.journal.status = 'not_found';
    const take = await request(test.app).post(prefix + '/control').auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    await request(test.app).post(prefix + '/input').auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, expectedRevision: take.body.control.revision }).expect(409);
    const held = test.repository.state!;
    const read = { ...view, source: 'pending', expectedRevision: held.revision };
    test.journal.state = { status: 'not_found', canFenceMissingGuiInput: true };
    await request(test.app).post(prefix + '/input/result').auth('human', { type: 'bearer' }).send(read).expect(409);
    const recovered = await request(test.app).post(prefix + '/input/result').auth('human', { type: 'bearer' })
      .send({ ...read, cancelIfUndelivered: true }).expect(200);
    matches('input/result', 'post', recovered);
    assert.equal(recovered.body.commandId, held.pendingInput!.commandId);
    assert.equal(recovered.body.success, false);
    assert.equal(test.inputs.length, 1);
    assert.equal(test.repository.state!.pendingInput, undefined);
  });

  it('lets a new valid owner session reconcile only the stored terminal hold before an explicit new handoff', async () => {
    const test = fixture();
    test.journal.status = 'outcome_unknown';
    const take = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    await request(test.app).post(`${prefix}/input`).auth('human', { type: 'bearer' })
      .send({ ...view, ...operation, expectedRevision: take.body.control.revision }).expect(409);
    const held = structuredClone(test.repository.state), pending = held!.pendingInput!;
    test.session.id = 'new-verified-owner-session';
    const unknown = await request(test.app).post(`${prefix}/input/result`).auth('human', { type: 'bearer' })
      .send({ ...view, source: 'pending', expectedRevision: held!.revision }).expect(409);
    matches('input/result', 'post', unknown);
    assert.deepEqual(test.repository.state, held);
    test.journal.state = {
      status: 'completed', requestHash: pending.requestHash,
      response: { id: pending.commandId, action: pending.action, success: true, payload: {} }
    };
    const recovered = await request(test.app).post(`${prefix}/input/result`).auth('human', { type: 'bearer' })
      .send({ ...view, source: 'pending', expectedRevision: held!.revision }).expect(200);
    matches('input/result', 'post', recovered);
    assert.equal(recovered.body.commandId, pending.commandId);
    assert.deepEqual(test.repository.state!.controller, held!.controller);
    assert.equal(test.inputs.length, 1);
    const next = await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: test.repository.state!.revision, target: 'human' }).expect(200);
    assert.equal(next.body.control.epoch, held!.epoch + 1);
    assert.equal(next.body.control.controller.currentView, true);
  });

  it('negotiates LiveKit only for the owner, holds the view open for reauthorization and closes its private room on revocation', async () => {
    const bus = new HttpsDesktopVideoTransport(undefined, 'livekit', ['private-gui']);
    const rooms = sinon.createStubInstance(DesktopLiveKitRooms);
    rooms.open.resolves({
      url: 'wss://media.example', room: 'one-private-room', identity: 'viewer',
      token: 'subscribe-only', publisherIdentity: 'publisher', publisherToken: 'publish-only'
    });
    const provider = new LiveKitDesktopViewProvider(bus, rooms);
    assert(provider.forProfile('local-enrolled') instanceof HttpsDesktopViewProvider);
    const test = fixture({}, false, undefined, undefined, false, provider);
    const post = () => request(test.app).post(`${prefix}/video`).auth('human', { type: 'bearer' });
    const accept = 'application/vnd.gaia.vp8; fps=30; q=1, application/vnd.gaia.livekit+ndjson';
    matches('video', 'post', await post().send(view).expect(406));
    test.workspace.userId = 'other-owner';
    await post().set('Accept', accept).send(view).expect(404);
    assert.equal(rooms.open.callCount, 0);
    test.workspace.userId = 'owner';
    const binding = { workspaceId, parentRunId, userId: 'owner', generation: 3, frameRate: 30 as const };
    const lifetime = new AbortController();
    const messages: string[] = [];
    await bus.subscribe(binding, 'livekit-demand', raw => {
      const message = JSON.parse(raw);
      messages.push(message.type);
      if (message.type === 'demand') {
        assert.equal(message.publisherToken, 'publish-only');
        void bus.publish(binding, 'livekit-ready', message.sessionId);
        test.session.active = false;
      }
    }, lifetime.signal);
    try {
      const response = await post().set('Accept', accept).send(view)
        .buffer(true).parse((res, callback) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => callback(null, JSON.parse(text)));
        }).expect(200).expect('Content-Type', 'application/vnd.gaia.livekit+ndjson');
      assertDesktopStreamHeaders(response.headers);
      assert.deepEqual(response.body, {
        type: 'session', url: 'wss://media.example', token: 'subscribe-only',
        room: 'one-private-room', identity: 'viewer', publisherIdentity: 'publisher', trackName: 'desktop', frameRate: 30, localCursor: false
      });
      sinon.assert.calledOnceWithExactly(rooms.close, 'one-private-room');
      assert.deepEqual(messages, ['demand', 'stop']);
      assert.equal(test.inputs.length, 0);
    } finally { lifetime.abort(); }
  });

  for (const outcome of ['restored', 'signed out', 'machine revoked', '60 fps withdrawn', 'expired'] as const) {
    it(`enforces the current LiveKit capture lease during a route change (${outcome})`, async function() {
      this.timeout(7000);
      const bus = new HttpsDesktopVideoTransport(undefined, 'livekit');
      const rooms = sinon.createStubInstance(DesktopLiveKitRooms);
      rooms.open.resolves({
        url: 'wss://media.example', room: 'private', identity: 'viewer',
        token: 'viewer-token', publisherIdentity: 'publisher', publisherToken: 'publisher-token'
      });
      let supports60 = true;
      const rate = outcome === '60 fps withdrawn' ? 60 : 30;
      const samples = async () => [{
        workspaceId, generation: 3, observedAt: Date.now(), cpuMillis: 250,
        cpuLimitMillis: 4000, memoryBytes: 1024, memoryLimitBytes: 4096, supports60
      }];
      const test = fixture({}, false, undefined, samples, true, new LiveKitDesktopViewProvider(bus, rooms));
      test.workspaces.readGuiControlWaitAuthority.callsFake(async () => {
        if (outcome === 'machine revoked') throw new Error('Original private GUI allocation is unavailable');
        return {
          run: test.workspace, machine: {
            machineId: 'machine', computerId: test.workspace.computerId!, userId: 'owner',
            assignmentGeneration: 1, credentialEpoch: 1, publicKeySha256: 'a'.repeat(64), architecture: 'linux/amd64',
            ensureOperationId: 'original', ensureRequestDigest: 'b'.repeat(64)
          }
        };
      });
      const binding = { workspaceId, parentRunId, userId: 'owner', generation: 3, frameRate: rate } as const;
      const lifetime = new AbortController();
      const messages: { type: string; sessionId: string }[] = [];
      let misses = 0;
      await bus.subscribe(binding, 'livekit-demand', raw => {
        const message = JSON.parse(raw);
        messages.push(message);
        if (message.type !== 'demand') return;
        void bus.publish(binding, 'livekit-ready', message.sessionId);
        if (messages.length === 1) {
          test.workspaces.requireActiveRun.callsFake(async () => {
            if (misses === 2 && (outcome === 'restored' || outcome === '60 fps withdrawn')) {
              supports60 = outcome === 'restored';
              return test.workspace;
            }
            misses++;
            if (outcome === 'signed out') test.session.active = false;
            throw new MachineRouteUnavailableError('observation');
          });
        } else test.session.active = false;
      }, lifetime.signal);
      try {
        const response = await request(test.app).post(`${prefix}/video`).auth('human', { type: 'bearer' })
          .set('Accept', `application/vnd.gaia.vp8; fps=${rate}, application/vnd.gaia.livekit+ndjson`).send(view)
          .buffer(true).parse((res, done) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { text += chunk; });
            res.on('end', () => done(null, text.trim().split('\n').map(line => JSON.parse(line).type)));
          }).expect(200);
        const restored = outcome === 'restored';
        assert.deepEqual(response.body, restored ? ['session', 'heartbeat'] : ['session']);
        assert.deepEqual(messages.map(m => m.type), restored ? ['demand', 'demand', 'stop'] : ['demand', 'stop']);
        assert.equal(new Set(messages.map(m => m.sessionId)).size, 1);
        if (outcome === 'signed out' || outcome === 'machine revoked') assert.equal(misses, 1);
        else assert(misses >= 2);
        sinon.assert.calledOnce(rooms.open);
        sinon.assert.calledOnceWithExactly(rooms.close, 'private');
        assert.equal(test.inputs.length, 0);
      } finally { lifetime.abort(); }
    });
  }

  it('checks the original human, placement and generation before video demand', async () => {
    const bus = new HttpsDesktopVideoTransport(), subscribe = sinon.spy(bus, 'subscribe');
    const test = fixture({}, false, bus);
    const post = () => request(test.app).post(`${prefix}/video`).auth('human', { type: 'bearer' });
    await post().send({ ...view, generation: 2 }).expect(409);
    test.workspace.userId = 'other-owner';
    const denied = await post().send(view).expect(404);
    matches('video', 'post', denied);
    test.workspace.userId = 'owner';
    test.session.active = false;
    await post().send(view).expect(401);
    assert.equal(subscribe.callCount, 0);
    assert.equal(test.repository.state, null);
  });

  it('documents the response when the signed guest requires an embedded cursor', async () => {
    const bus = new HttpsDesktopVideoTransport(), lifetime = new AbortController();
    const test = fixture({}, false, bus);
    const binding = { workspaceId, parentRunId, userId: 'owner', generation: 3, frameRate: 30 as const, localCursor: true };
    try {
      await bus.subscribe(binding, 'demand', () => {
        void bus.publish(binding, 'frame', 'local-cursor-unavailable');
      }, lifetime.signal);
      const response = await request(test.app).post(`${prefix}/video`).auth('human', { type: 'bearer' })
        .set('Accept', 'application/vnd.gaia.vp8; fps=30; cursor=local').send(view).expect(503);
      assert.equal(response.body.code, 'desktop_local_cursor_unavailable');
      matches('video', 'post', response);
      assert.equal(test.inputs.length, 0);
    } finally { lifetime.abort(); }
  });

  for (const requestedRate of [undefined, 12, 30, 60] as const) for (const localCursor of [false, true]) it(`streams with localCursor=${localCursor} at ${requestedRate ?? 'default'} fps and closes on revocation without taking control`, async () => {
    const frameRate = requestedRate ?? 12;
    const bus = new HttpsDesktopVideoTransport(), lifetime = new AbortController();
    const sample = {
      workspaceId, generation: 3, observedAt: Date.now(), cpuMillis: 250, cpuLimitMillis: 4000,
      memoryBytes: 1000, memoryLimitBytes: 2147483648, supports60: true
    };
    const test = fixture({}, false, bus, async () => [sample], frameRate === 60);
    const binding = { workspaceId, parentRunId, userId: 'owner', generation: 3, frameRate, localCursor };
    const media = 'application/vnd.gaia.vp8' + (requestedRate ? '; fps=' + requestedRate : '') + (localCursor ? '; cursor=local' : '');
    const frame = Buffer.alloc(22);
    frame.writeUInt32LE(10);
    frame.writeUIntBE(0x9d012a, 15, 3);
    frame.writeUInt16LE(1280, 18);
    frame.writeUInt16LE(800, 20);
    await bus.subscribe(binding, 'demand', () => {
      void bus.publish(binding, 'frame', Date.now() + '.' + frame.toString('base64'));
      test.session.active = false;
    }, lifetime.signal);
    try {
      const response = await request(test.app).post(`${prefix}/video`).auth('human', { type: 'bearer' })
        .set('Accept', media)
        .send(view).buffer(true).parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(Buffer.from(chunk)));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }).expect(200).expect('X-Accel-Buffering', 'no');
      assertDesktopStreamHeaders(response.headers);
      assert.equal(response.headers['content-type'], media);
      assert.deepEqual(response.body, frame);
      assert.equal(test.inputs.length, 0);
      assert.equal(test.repository.state, null);
    } finally { lifetime.abort(); }
  });

  it('withholds video during runner renewal and rechecks authority before resuming the same viewer', async () => {
    const bus = new HttpsDesktopVideoTransport(), test = fixture({}, false, bus), lifetime = new AbortController();
    const binding = { workspaceId, parentRunId, userId: 'owner', generation: 3, frameRate: 30 as const };
    const first = deferred(), missing = deferred();
    const key = Buffer.alloc(22);
    key.writeUInt32LE(10);
    key.writeUIntBE(0x9d012a, 15, 3);
    key.writeUInt16LE(1280, 18);
    key.writeUInt16LE(800, 20);
    const frame = (bytes: Buffer, at = Date.now()) => bus.publish(binding, 'frame', at + '.' + bytes.toString('base64'));
    let demands = 0;
    await bus.subscribe(binding, 'demand', () => {
      if (++demands === 1) {
        void frame(key);
        first.resolve();
      }
      else {
        void frame(key);
        test.session.active = false;
      }
    }, lifetime.signal);
    const stream = request(test.app).post(`${prefix}/video`).auth('human', { type: 'bearer' })
      .set('Accept', 'application/vnd.gaia.vp8; fps=30').send(view).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200).then(res => res.body);
    try {
      await first.promise;
      test.workspaces.requireActiveRun.callsFake(async () => {
        missing.resolve();
        throw new MachineRouteUnavailableError();
      });
      await missing.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      await frame(key);
      test.workspaces.requireActiveRun.resolves(test.workspace);
      await bus.publish(binding, 'frame', 'ready');
      assert.deepEqual(await stream, Buffer.concat([key, key]));
      assert.equal(demands, 2);
    } finally { lifetime.abort(); }
  });

  it('observes a screenshot without taking another controller or exposing connection credentials', async () => {
    const test = fixture();
    const response = await request(test.app).post(`${prefix}/screenshot`).auth('human', { type: 'bearer' })
      .send({ ...view, operationId: operation.operationId }).expect(200);
    matches('screenshot', 'post', response);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.body, { image: 'cGl4ZWxz', mimeType: 'image/png' });
    assert.equal(test.repository.state, null);
  });

  it('treats an actual request-aborted event as cancellation without releasing admitted unknown input', async () => {
    const test = fixture();
    await request(test.app).post(`${prefix}/control`).auth('human', { type: 'bearer' })
      .send({ ...view, expectedRevision: null, target: 'human' }).expect(200);
    const entered = deferred(), release = deferred();
    test.journal.onRead = async () => {
      entered.resolve();
      await release.promise;
    };
    const req = nodeMocksHttp.createRequest({
      method: 'POST', params: { runId: workspaceId }, body: {
        ...view, ...operation, expectedRevision: test.repository.state!.revision
      }
    }) as AuthenticatedRequest;
    Object.assign(req, {
      userId: 'owner', user: test.account, authType: 'bearer', userType: 'user',
      sessionId: test.session.id, accessExpiresAt: new Date(Date.now() + 60_000)
    });
    const res = nodeMocksHttp.createResponse({ eventEmitter: EventEmitter });
    const pending = test.controller.input(req, res);
    await entered.promise;
    const held = structuredClone(test.repository.state);
    req.emit('aborted');
    release.resolve();
    await pending;
    assert.deepEqual(test.repository.state, held);
    assert(test.repository.state!.pendingInput);
    assert.equal(test.inputs.length, 1);
    assert.equal(req.listenerCount('aborted'), 0);
    assert.equal(res.listenerCount('close'), 0);
  });
});
