import 'reflect-metadata';
import { WorkspacePoolRecoveryError } from '../../../../src/modules/workspaces/domain/errors/WorkspacePoolRecoveryError.js';
import { poolWaitMessage } from '../../../../src/modules/workspaces/domain/ports/repositories/DurableWorkspaceRepository.js';
import assert from 'node:assert/strict';
import express, { type Request } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import type { Computer } from '../../../../src/shared/domain/models/workspaces/Computer.js';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { ComputerAppServiceImpl } from '../../../../src/modules/workspaces/application/services/computers/ComputerAppServiceImpl.js';
import { KnexComputerRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { MachineAuthenticationService } from '../../../../src/modules/workspaces/application/services/machines/MachineAuthenticationService.js';
import { ComputersController } from '../../../../src/modules/workspaces/infrastructure/api/computers/ComputersController.js';
import { ComputersRouter } from '../../../../src/modules/workspaces/infrastructure/api/computers/ComputersRouter.js';
import { HostedGuestEnrollmentDenied, HostedGuestEnrollmentService } from '../../../../src/modules/workspaces/application/services/computers/HostedGuestEnrollmentService.js';
import { HostedGuestEnrollmentController } from '../../../../src/modules/workspaces/infrastructure/api/machines/HostedGuestEnrollmentController.js';
import { MachineAdministrationController } from '../../../../src/modules/workspaces/infrastructure/api/machines/MachineAdministrationController.js';
import { MachineAdministrationRouter } from '../../../../src/modules/workspaces/infrastructure/api/machines/MachineAdministrationRouter.js';
import { computersHttpContract } from '../../../../src/modules/workspaces/infrastructure/api/computers/openapi/ComputersRouter.openapi.js';
import { machineAdministrationHttpContract } from '../../../../src/modules/workspaces/infrastructure/api/machines/openapi/MachineAdministrationRouter.openapi.js';
import { workspacesHttpContract } from '../../../../src/modules/workspaces/infrastructure/api/openapi/WorkspacesRouter.openapi.js';
import { workspaceProviderResponseSchema } from '../../../../src/modules/workspaces/infrastructure/api/openapi/WorkspacesSchemas.openapi.js';
import { WORKSPACE_RUNNER_PROVIDERS } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { computerCreateRequestSchema, computerPageQuerySchema, computerOperationRequestSchema } from '../../../../src/modules/workspaces/infrastructure/api/computers/requests/ComputerRequestSchemas.js';
import { machineEnrollmentRequestSchema } from '../../../../src/modules/workspaces/infrastructure/api/machines/requests/MachineAdministrationRequestSchemas.js';
import { createGaiaOpenApiDocument, gaiaRouterMounts, getGaiaHttpContracts } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { ComputerLifecycleError } from '../../../../src/modules/workspaces/domain/errors/ComputerLifecycleError.js';
import { WorkspaceProfileError } from '../../../../src/modules/workspaces/domain/errors/WorkspaceProfileError.js';
import { MachineAuthenticationError } from '../../../../src/modules/workspaces/domain/errors/MachineAuthenticationError.js';
import { AuthMiddlewareImpl } from '../../../../src/infrastructure/api/v1/middleware/AuthMiddlewareImpl.js';

function unused<T>(): T { return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T; }
const at = new Date('2026-10-25T12:00:00.000Z');
const id = '00000000-0000-4000-8000-000000000101';
const operationId = '00000000-0000-4000-8000-000000000103';
const computer: Computer = {
  id, userId: 'owner-example', name: 'Example Computer',
  placement: { profileId: 'local-default', profileRevision: 'a'.repeat(64), provider: 'docker' },
  status: 'stopped', revision: 0, assignmentGeneration: 0, createdAt: at, updatedAt: at
};

function assertResponse(contract: HttpApiContract, path: string, method: string, response: { status: number; body: unknown }): void {
  const document = createDocument({ openapi: '3.1.1', info: { title: contract.router, version: 'test' }, paths: contract.paths });
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  const key = 'https://gaia.example/computer-contract';
  ajv.addSchema(document, key);
  const escaped = path.replace(/~/g, '~0').replace(/\//g, '~1');
  const validate = ajv.getSchema(`${key}#/paths/${escaped}/${method}/responses/${response.status}/content/application~1json/schema`);
  assert.ok(validate, `${contract.router} ${path} ${response.status} JSON schema`);
  assert.equal(validate(response.body), true, ajv.errorsText(validate.errors));
}

describe('Computer and conditional machine contracts match actual owner adapters', () => {

  const sandbox = sinon.createSandbox();
  let computers: sinon.SinonStubbedInstance<ComputerAppServiceImpl>;
  let machines: sinon.SinonStubbedInstance<MachineAuthenticationService>;
  beforeEach(() => {
    computers = sandbox.createStubInstance(ComputerAppServiceImpl);
    machines = sandbox.createStubInstance(MachineAuthenticationService);
  });
  afterEach(() => sandbox.restore());

  it('publishes known placement providers while accepting future response identifiers', () => {
    const schema = workspaceProviderResponseSchema.toJSONSchema();
    assert.equal(schema.type, 'string');
    assert.equal(schema.enum, undefined);
    assert.deepEqual(schema['x-extensible-enum'], [...WORKSPACE_RUNNER_PROVIDERS]);
    assert.equal(workspaceProviderResponseSchema.parse('future-provider'), 'future-provider');
  });

  function computerApp(actor: string | null = 'owner-example') {
    return express().use(express.json()).use(new ComputersRouter(new ComputersController(computers), {
      authenticate: async (req, _res, next) => {
        (req as Request & { userId?: string }).userId = actor ?? undefined;
        next();
      },
    }).router);
  }
  function machineApp(actor: string | null = 'operator-example', role = 'admin') {
    return express().use(express.json()).use(new MachineAdministrationRouter(new MachineAdministrationController(machines), {
      authenticate: async (req, _res, next) => {
        Object.assign(req, { userId: actor, user: { role } });
        next();
      },
    }, { authorize: async (_req, _res, next) => { next(); } }).router);
  }

  it('registers exactly both new catalogs and their real mount paths without excluding conditional routes', () => {
    assert.equal(gaiaRouterMounts.ComputersRouter, '/computers');
    assert.equal(gaiaRouterMounts.MachineAdministrationRouter, '/workspace-machines');
    assert.equal(getGaiaHttpContracts().filter(value => value.router === 'ComputersRouter').length, 1);
    assert.equal(getGaiaHttpContracts().filter(value => value.router === 'MachineAdministrationRouter').length, 1);
    const document = createGaiaOpenApiDocument();
    for (const path of ['/api/v1/computers', '/api/v1/computers/{computerId}', '/api/v1/computers/{computerId}/workspaces',
      '/api/v1/computers/{computerId}/operations', '/api/v1/workspace-machines/enrollments', '/api/v1/workspace-machines/{machineId}/revocation']) assert(document.paths?.[path], path);
  });

  it('describes the normal unmounted feature response without claiming no-store operator handling ran', async () => {
    const response = await request(express()).post('/workspace-machines/enrollments').expect(404);
    assert.match(response.headers['content-type'], /^text\/html/);
    const definition = createDocument({ openapi: '3.1.1', info: { title: 'Conditional route', version: 'test' }, paths: machineAdministrationHttpContract.paths });
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema(definition, 'https://gaia.example/conditional-route');
    const validate = ajv.getSchema('https://gaia.example/conditional-route#/paths/~1enrollments/post/responses/404/content/text~1html/schema');
    assert.ok(validate);
    assert.equal(validate(response.text), true);
    assert.equal(response.headers['cache-control'], undefined);
    sinon.assert.notCalled(machines.createEnrollment);
  });

  it('serializes real Computer Dates and omits an absent default profile while passing owner and normalized page', async () => {
    computers.list.resolves({ computers: [computer], executionProfiles: [], nextCursor: id });
    const response = await request(computerApp()).get('/').query({ cursor: id, limit: '1e2' }).expect(200);
    assertResponse(computersHttpContract, '/', 'get', response);
    sinon.assert.calledOnceWithExactly(computers.list, 'owner-example', { cursor: id, limit: 100 });
    assert.equal(response.body.computers[0].createdAt, at.toISOString());
    assert.equal(Object.hasOwn(response.body.computers[0], 'defaultProfileId'), false);
    assert.equal(Object.hasOwn(response.body.computers[0], 'executionAvailability'), false);
  });

  it('advertises the optional personal profile and returns its owned location through the real list and create routes', async () => {
    const personalProfile = { id: 'hosted-linux', location: 'eastus2' };
    const resources = { workspaceCpuMillis: 2000, workspaceMemoryBytes: 2 ** 31, dataDisk: { sizeGiB: 128, sku: 'Premium_LRS' as const } };
    const personalProfiles = [{ ...personalProfile, name: 'Build', primary: true, resources }];
    computers.list.resolves({ computers: [], personalProfile, personalProfiles, executionProfiles: [] });
    const page = await request(computerApp()).get('/').expect(200);
    assertResponse(computersHttpContract, '/', 'get', page);
    assert.deepEqual(page.body, { computers: [], personalProfile, personalProfiles, executionProfiles: [] });
    const selected = {
      ...computer, resources, name: 'My Computer', defaultProfileId: personalProfile.id,
      hosted: { provider: 'azure-vm' as const, location: personalProfile.location }
    };
    computers.create.resolves(selected);
    const response = await request(computerApp()).post('/').send({ name: 'My Computer', profileId: personalProfile.id }).expect(201);
    assertResponse(computersHttpContract, '/', 'post', response);
    assert.deepEqual(response.body.hosted, selected.hosted);
    assert.deepEqual(response.body.resources, resources);
    await request(computerApp()).post('/').send({ name: 'My Computer', profileId: personalProfile.id, dataDiskSku: 'Premium_LRS' }).expect(400);
    sinon.assert.calledOnce(computers.create);
    sinon.assert.notCalled(computers.operate);
  });

  it('lists only enabled non-hosted profile IDs for manual Computer creation', async () => {
    const registry = sandbox.createStubInstance(WorkspaceExecutionProfileRegistry);
    const defaults = {
      revision: 'a'.repeat(64), provider: 'docker' as const,
      capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume' as const, isolation: 'host-container' as const },
    };
    registry.list.returns([
      { ...defaults, id: 'local-desktop', enabled: true },
      { ...defaults, id: 'disabled-profile', enabled: false },
      { ...defaults, id: 'internal-hosted', enabled: true, hosted: { provider: 'azure-vm', location: 'eastus2' } },
      { ...defaults, id: 'a-pool', enabled: true },
    ]);
    const repository = sandbox.createStubInstance(KnexComputerRepository);
    repository.listUnplaced.resolves([]);
    repository.listOwned.resolves({ computers: [], nextCursor: undefined });
    repository.preferences.resolves({ defaultComputerId: undefined, conversationComputerId: undefined });
    const service = new ComputerAppServiceImpl(repository, registry, unused(), unused());

    const result = await service.list('owner-example');
    assert.deepEqual(result.executionProfiles, ['a-pool', 'local-desktop']);
    computers.list.resolves(result);

    const response = await request(computerApp()).get('/').expect(200);
    assertResponse(computersHttpContract, '/', 'get', response);
    assert.deepEqual(response.body.executionProfiles, ['a-pool', 'local-desktop']);
  });

  it('sets and clears account and conversation preferences under the authenticated owner', async () => {
    for (const selection of [{ computerId: id }, { computerId: null }, { computerId: id, conversationId: operationId },
    { computerId: null, conversationId: operationId }]) {
      const response = await request(computerApp()).put('/preference').send(selection).expect(200);
      assertResponse(computersHttpContract, '/preference', 'put', response);
      assert.deepEqual(response.body, selection);
      sinon.assert.calledWithExactly(computers.setPreference.lastCall, 'owner-example', selection.computerId, selection.conversationId);
    }
    assert.equal(computers.setPreference.callCount, 4);
    sinon.assert.notCalled(computers.operate);
  });

  it('rejects unauthenticated, malformed and foreign Computer preferences', async () => {
    const unauthenticated = await request(computerApp(null)).put('/preference').send({ computerId: id }).expect(401);
    assertResponse(computersHttpContract, '/preference', 'put', unauthenticated);
    for (const invalid of [{}, { computerId: 'bad-id' }, { computerId: id, userId: 'other-owner' }, { computerId: null, conversationId: 'bad-id' }]) {
      const response = await request(computerApp()).put('/preference').send(invalid).expect(400);
      assert.deepEqual(response.body, { code: 'computer_invalid_request' });
    }
    sinon.assert.notCalled(computers.setPreference);
    computers.setPreference.rejects(new ComputerLifecycleError('computer_not_found', 'private ownership detail'));
    const missing = await request(computerApp()).put('/preference').send({ computerId: id }).expect(404);
    assertResponse(computersHttpContract, '/preference', 'put', missing);
    assert.deepEqual(missing.body, { code: 'computer_not_found' });
  });

  it('creates through the actual strict trimmed request parser and returns HTTP201', async () => {
    computers.create.resolves(computer);
    const response = await request(computerApp()).post('/').send({ name: '  Example Computer  ', profileId: 'local-default' }).expect(201);
    assertResponse(computersHttpContract, '/', 'post', response);
    sinon.assert.calledOnceWithExactly(computers.create, 'owner-example', { name: 'Example Computer', profileId: 'local-default' });
  });

  it('inspects the UUID only for the authenticated owner', async () => {
    computers.inspect.resolves({ ...computer, status: 'ready', executionAvailability: 'recovery_required', executionUnavailableReason: 'offline' });
    const response = await request(computerApp()).get('/' + id).expect(200);
    assertResponse(computersHttpContract, '/{computerId}', 'get', response);
    assert.equal(response.body.status, 'ready');
    assert.equal(response.body.executionAvailability, 'recovery_required');
    assert.equal(response.body.executionUnavailableReason, 'offline');
    sinon.assert.calledOnceWithExactly(computers.inspect, 'owner-example', id);
  });

  it('refuses new work on a ready native Computer with a recovery hint for explicit and default placement', async () => {
    const profile = {
      id: 'native-headless', revision: 'a'.repeat(64), provider: 'docker' as const, enabled: true,
      machine: {
        architecture: 'linux/amd64' as const, supervisorImage: 'sha256:' + 'a'.repeat(64),
        workloadImage: 'sha256:' + 'b'.repeat(64), gui: false, cpuMillis: 1000, memoryBytes: 536870912
      },
      capabilities: {
        gui: false, durableStorage: true, symbolicLinks: true,
        storageKind: 'machine-ext4' as const, isolation: 'dedicated-machine' as const
      }
    };
    const profiles = new WorkspaceExecutionProfileRegistry([profile], profile.id);
    const ready: Computer = {
      ...computer, defaultProfileId: profile.id, status: 'ready', assignmentGeneration: 1,
      placement: { provider: profile.provider, profileId: profile.id, profileRevision: profile.revision }
    };
    const repository = sandbox.createStubInstance(KnexComputerRepository);
    repository.ensureDefault.resolves(ready);
    repository.findOwned.resolves({ ...ready, executionAvailability: 'recovery_required' });
    const service = new ComputerAppServiceImpl(repository, profiles, unused(), unused());
    assert.equal(service.requiresDurableDefaultExecution(), true);
    assert.equal(service.requiresDurableExecution(ready), true);
    await assert.rejects(service.resolveForAdmission(ready.userId, ready.id), { code: 'computer_conflict' });
    await assert.rejects(service.resolveForAdmission(ready.userId), { code: 'computer_conflict' });
    repository.findOwned.resolves(ready);
    assert.deepEqual(await service.resolveForAdmission(ready.userId, ready.id), {
      ...ready, resources: { workspaceCpuMillis: 1000, workspaceMemoryBytes: 536870912 },
    });
  });

  it('filters actual workspace output instead of exposing execution metadata or credentials', async () => {
    const workspace: WorkspaceRun = {
      id: operationId, userId: computer.userId, computerId: id, conversationId: undefined,
      status: 'retained', durable: true, placement: computer.placement, createdAt: at,
      runnerImage: 'synthetic-image', runnerProvider: 'docker', metadata: { credential: 'SYNTHETIC_MUST_NOT_APPEAR' }, vncHostPort: '12345'
    };
    computers.listWorkspaces.resolves({ workspaces: [workspace], nextCursor: undefined });
    const response = await request(computerApp()).get('/' + id + '/workspaces').expect(200);
    assertResponse(computersHttpContract, '/{computerId}/workspaces', 'get', response);
    assert.deepEqual(Object.keys(response.body.workspaces[0]).sort(), ['computerId', 'createdAt', 'durable', 'id', 'placement', 'status']);
    assert(!JSON.stringify(response.body).includes('SYNTHETIC_MUST_NOT_APPEAR'));
    sinon.assert.calledOnceWithExactly(computers.listWorkspaces, 'owner-example', id, {});
  });

  it('returns only recognized pool recovery reasons and the time an owner entered the queue', async () => {
    const workspace: WorkspaceRun = {
      id: operationId, userId: computer.userId, computerId: id, status: 'queued', durable: true, gui: false,
      runnerProvider: 'kubernetes', runnerImage: 'synthetic-image', createdAt: at,
      placement: { provider: 'kubernetes', profileId: 'batch', profileRevision: 'a'.repeat(64) },
    };
    computers.listWorkspaces.resolves({
      nextCursor: undefined, workspaces: [
        { ...workspace, lastError: poolWaitMessage, lastActivityAt: at },
        { ...workspace, status: 'starting', lastError: new WorkspacePoolRecoveryError('writer_unconfirmed', 'operator detail').publicMessage },
        { ...workspace, status: 'starting', lastError: 'private operator failure' },
      ]
    });

    const response = await request(computerApp()).get('/' + id + '/workspaces').expect(200);
    assertResponse(computersHttpContract, '/{computerId}/workspaces', 'get', response);
    const [queued, recovering, unavailable] = response.body.workspaces;
    assert.equal(queued.waitingForCapacitySince, at.toISOString());
    assert.equal(queued.gui, false);
    assert.equal(recovering.recoveryReason, 'writer_unconfirmed');
    assert.equal(unavailable.recoveryReason, undefined);
    assert(!response.text.includes('operator'));
  });

  it('preserves operation identity/action and documents JSON null on delete', async () => {
    computers.operate.resolves(null);
    const response = await request(computerApp()).post('/' + id + '/operations').send({ operationId, action: 'delete' }).expect(200);
    assert.equal(response.body, null);
    assertResponse(computersHttpContract, '/{computerId}/operations', 'post', response);
    sinon.assert.calledOnceWithExactly(computers.operate, 'owner-example', id, 'delete', operationId);
  });

  it('rejects invalid path, query and extra creation fields without invoking the corresponding service', async () => {
    const invalidPath = await request(computerApp()).get('/not-a-uuid').expect(400);
    assertResponse(computersHttpContract, '/{computerId}', 'get', invalidPath);
    sinon.assert.notCalled(computers.inspect);
    const invalidPage = await request(computerApp()).get('/').query({ limit: '0' }).expect(400);
    assertResponse(computersHttpContract, '/', 'get', invalidPage);
    sinon.assert.notCalled(computers.list);
    const invalidBody = await request(computerApp()).post('/').send({ name: 'valid', ownerId: 'foreign' }).expect(400);
    assertResponse(computersHttpContract, '/', 'post', invalidBody);
    sinon.assert.notCalled(computers.create);
  });

  it('keeps missing controller actor unauthorized before service lookup', async () => {
    const response = await request(computerApp(null)).get('/').expect(401);
    assertResponse(computersHttpContract, '/', 'get', response);
    sinon.assert.notCalled(computers.list);
  });

  it('documents the actual standard authentication middleware missing-credential response', async () => {
    const cookies = { access: () => undefined } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[7];
    const config = { getOptionalString: () => undefined } as unknown as ConstructorParameters<typeof AuthMiddlewareImpl>[5];
    const auth = new AuthMiddlewareImpl(unused(), unused(), unused(), unused(), unused(), config, unused(), cookies, unused());
    const app = express().use(new ComputersRouter(new ComputersController(computers), auth).router);
    const response = await request(app).get('/').expect(401);
    assertResponse(computersHttpContract, '/', 'get', response);
    sinon.assert.notCalled(computers.list);
    assert.equal(response.body.error, 'Unauthorized: Missing authentication');
  });

  it('documents owned-not-found, immutable profile conflict and generic unavailability without leaking messages', async () => {
    computers.inspect.rejects(new ComputerLifecycleError('computer_not_found', 'SYNTHETIC_PRIVATE_MESSAGE'));
    const missing = await request(computerApp()).get('/' + id).expect(404);
    assertResponse(computersHttpContract, '/{computerId}', 'get', missing);
    computers.create.rejects(new WorkspaceProfileError('workspace_profile_disabled', 'SYNTHETIC_PRIVATE_MESSAGE'));
    const conflict = await request(computerApp()).post('/').send({ name: 'valid' }).expect(409);
    assertResponse(computersHttpContract, '/', 'post', conflict);
    computers.list.rejects(new Error('SYNTHETIC_PRIVATE_MESSAGE'));
    const unavailable = await request(computerApp()).get('/').expect(503);
    assertResponse(computersHttpContract, '/', 'get', unavailable);
    for (const response of [missing, conflict, unavailable]) assert(!JSON.stringify(response.body).includes('SYNTHETIC_PRIVATE_MESSAGE'));
  });

  it('describes lifecycle conflicts without reclassifying them as power or writer-fence success', async () => {
    computers.operate.rejects(new ComputerLifecycleError('computer_has_workspaces', 'Stop resources first'));
    const response = await request(computerApp()).post('/' + id + '/operations').send({ operationId, action: 'stop' }).expect(409);
    assertResponse(computersHttpContract, '/{computerId}/operations', 'post', response);
    assert.deepEqual(response.body, { code: 'computer_has_workspaces' });
  });

  describe('Azure guest bootstrap routes', () => {
    const proof = {
      computerId: id, assignmentId: operationId, vmId: '00000000-0000-4000-8000-000000000104',
      filesystemUuid: '00000000-0000-4000-8000-000000000105', guestReleaseSha256: 'b'.repeat(64)
    };
    const bearer = 'synthetic-guest-credential';
    const binding = { assignmentId: proof.assignmentId, filesystemUuid: proof.filesystemUuid };
    const grant = { id, enrollmentToken: 'synthetic-one-use-enrollment', expiresAt: at } as const;
    let hosted: sinon.SinonStubbedInstance<HostedGuestEnrollmentService>;
    let authenticate: sinon.SinonStub, authorize: sinon.SinonStub;
    let app: express.Express;
    beforeEach(() => {
      hosted = sandbox.createStubInstance(HostedGuestEnrollmentService);
      authenticate = sandbox.stub().throws(new Error('Guest route entered user authentication'));
      authorize = sandbox.stub().throws(new Error('Guest route entered operator authorization'));
      const router = new MachineAdministrationRouter(new MachineAdministrationController(machines),
        { authenticate }, { authorize }, new HostedGuestEnrollmentController(hosted));
      app = express().use(express.json()).use(router.router);
    });
    afterEach(() => {
      sinon.assert.notCalled(authenticate);
      sinon.assert.notCalled(authorize);
    });

    for (const [path, method] of [['/azure/initialize-data', 'initialize'], ['/azure/enrollment', 'issue']] as const) {
      it(`passes the guest bearer and assignment to ${path} and serializes its response`, async () => {
        hosted.initialize.resolves(binding);
        hosted.issue.resolves(grant);
        const result = await request(app).post(path).auth(bearer, { type: 'bearer' }).send(proof).expect(201);
        assertResponse(machineAdministrationHttpContract, path, 'post', result);
        assert.equal(result.headers['cache-control'], 'no-store');
        assert.deepEqual(result.body, method === 'initialize' ? binding : { ...grant, expiresAt: at.toISOString() });
        sinon.assert.calledOnceWithExactly(hosted[method], bearer, proof);
        sinon.assert.notCalled(hosted[method === 'initialize' ? 'issue' : 'initialize']);
        sinon.assert.notCalled(machines.createEnrollment);
      });

      it(`requires guest authentication and a strict proof for ${path} and preserves refusal versus unavailability`, async () => {
        const unauthorized = await request(app).post(path).send(proof).expect(401);
        const wrongScheme = await request(app).post(path).set('Authorization', 'Basic cWE6cWE=').send(proof).expect(401);
        const invalid = await request(app).post(path).auth(bearer, { type: 'bearer' }).send({ ...proof, userId: 'owner-example' }).expect(400);
        sinon.assert.notCalled(hosted[method]);
        hosted[method].rejects(new HostedGuestEnrollmentDenied('sensitive assignment detail'));
        const refused = await request(app).post(path).auth(bearer, { type: 'bearer' }).send(proof).expect(403);
        hosted[method].rejects(new Error('sensitive infrastructure detail'));
        const unavailable = await request(app).post(path).auth(bearer, { type: 'bearer' }).send(proof).expect(503);
        for (const [result, code] of [[unauthorized, 'guest_identity_required'], [wrongScheme, 'guest_identity_required'],
        [invalid, 'machine_invalid_request'],
        [refused, 'hosted_guest_refused'], [unavailable, 'machine_authority_unavailable']] as const) {
          assertResponse(machineAdministrationHttpContract, path, 'post', result);
          assert.equal(result.headers['cache-control'], 'no-store');
          assert.deepEqual(result.body, { code });
        }
      });
    }
  });

  it('returns a synthetic operator-only enrollment with no-store and serialized expiry', async () => {
    machines.createEnrollment.resolves({ id: operationId, enrollmentToken: 'synthetic-not-live-token', expiresAt: at });
    const response = await request(machineApp()).post('/enrollments').send({ userId: 'owner-example', computerId: id }).expect(201);
    assertResponse(machineAdministrationHttpContract, '/enrollments', 'post', response);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.body.expiresAt, at.toISOString());
    sinon.assert.calledOnceWithExactly(machines.createEnrollment, 'operator-example', 'owner-example', id);
  });

  it('keeps the existing owner operator role eligible without granting an ordinary user that role', async () => {
    machines.createEnrollment.resolves({ id: operationId, enrollmentToken: 'synthetic-not-live-token', expiresAt: at });
    const response = await request(machineApp('operator-owner-example', 'owner')).post('/enrollments').send({ userId: 'owner-example', computerId: id }).expect(201);
    assertResponse(machineAdministrationHttpContract, '/enrollments', 'post', response);
    sinon.assert.calledOnceWithExactly(machines.createEnrollment, 'operator-owner-example', 'owner-example', id);
  });

  it('documents revocation without claiming writer fencing', async () => {
    machines.revoke.resolves();
    const response = await request(machineApp()).post('/' + id + '/revocation').expect(200);
    assertResponse(machineAdministrationHttpContract, '/{machineId}/revocation', 'post', response);
    assert.deepEqual(response.body, { status: 'revoked', writerFenced: false });
    assert.equal(response.headers['cache-control'], 'no-store');
    sinon.assert.calledOnceWithExactly(machines.revoke, id, 'operator-example');
  });

  it('refuses ordinary owner-scoped users and missing operator actors before enrollment lookup', async () => {
    const ordinary = await request(machineApp('owner-example', 'user')).post('/enrollments').send({ userId: 'owner-example', computerId: id }).expect(403);
    assertResponse(machineAdministrationHttpContract, '/enrollments', 'post', ordinary);
    const missing = await request(machineApp(null)).post('/enrollments').send({ userId: 'owner-example', computerId: id }).expect(401);
    assertResponse(machineAdministrationHttpContract, '/enrollments', 'post', missing);
    sinon.assert.notCalled(machines.createEnrollment);
  });

  it('documents enrollment and revocation invalid requests without service effects', async () => {
    const invalidBody = await request(machineApp()).post('/enrollments').send({ userId: 'owner-example', computerId: id, key: 'extra' }).expect(400);
    assertResponse(machineAdministrationHttpContract, '/enrollments', 'post', invalidBody);
    sinon.assert.notCalled(machines.createEnrollment);
    const invalidId = await request(machineApp()).post('/bad-id/revocation').expect(400);
    assertResponse(machineAdministrationHttpContract, '/{machineId}/revocation', 'post', invalidId);
    sinon.assert.notCalled(machines.revoke);
  });

  it('preserves machine authority rejection versus temporary unavailability and no-store on both', async () => {
    machines.createEnrollment.rejects(new MachineAuthenticationError());
    const rejected = await request(machineApp()).post('/enrollments').send({ userId: 'owner-example', computerId: id }).expect(409);
    assertResponse(machineAdministrationHttpContract, '/enrollments', 'post', rejected);
    machines.revoke.rejects(new Error('SYNTHETIC_PRIVATE_MESSAGE'));
    const unavailable = await request(machineApp()).post('/' + id + '/revocation').expect(503);
    assertResponse(machineAdministrationHttpContract, '/{machineId}/revocation', 'post', unavailable);
    for (const response of [rejected, unavailable]) {
      assert.equal(response.headers['cache-control'], 'no-store');
      assert(!JSON.stringify(response.body).includes('SYNTHETIC_PRIVATE_MESSAGE'));
    }
  });

  it('keeps shared request parsers strict, normalized and equivalent for boundary values', () => {
    assert.deepEqual(computerPageQuerySchema.parse({ limit: '0x64' }), { limit: 100 });
    assert.deepEqual(computerCreateRequestSchema.parse({ name: '  valid  ' }), { name: 'valid' });
    for (const limit of [0, 101, 'NaN', '1.5']) assert.throws(() => computerPageQuerySchema.parse({ limit }));
    for (const body of [{ name: '' }, { name: ' '.repeat(5) }, { name: 'valid', extra: true }]) assert.throws(() => computerCreateRequestSchema.parse(body));
    assert.throws(() => computerOperationRequestSchema.parse({ operationId, action: 'power-off' }));
    assert.throws(() => machineEnrollmentRequestSchema.parse({ userId: 'bad\u0000actor', computerId: id }));
  });

  it('extends existing workspace wire responses only by the actual Computer placement fields', () => {
    const response = {
      status: 200, body: {
        id: operationId, userId: 'owner-example', runnerImage: 'synthetic-image', runnerProvider: 'docker',
        status: 'retained', computerId: id, placement: computer.placement, createdAt: at.toISOString()
      }
    };
    assertResponse(workspacesHttpContract, '/runs/{runId}', 'get', response);
  });
});
