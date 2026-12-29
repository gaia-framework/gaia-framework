import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { createRequest, createResponse } from 'node-mocks-http';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { up } from '../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js';
import { KnexConnectedDeviceDao } from '../../../src/modules/devices/infrastructure/persistence/dao/knex/KnexConnectedDeviceDao.js';
import { ConnectedDeviceRepositoryImpl } from '../../../src/modules/devices/infrastructure/persistence/repositories/ConnectedDeviceRepositoryImpl.js';
import { ConnectedDeviceAppServiceImpl } from '../../../src/modules/devices/application/services/ConnectedDeviceAppServiceImpl.js';
import { ConnectedDevicesController } from '../../../src/modules/devices/infrastructure/api/ConnectedDevicesController.js';
import { connectedDevicesHttpContract } from '../../../src/modules/devices/infrastructure/api/openapi/ConnectedDevicesRouter.openapi.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as FormatsPlugin)(ajv);
ajv.addSchema(createDocument({
  openapi: '3.1.1', info: { title: 'Device history', version: 'test' }, paths: connectedDevicesHttpContract.paths,
}), 'https://gaia.example/device-history');

function validateResponse(path: string, body: unknown) {
  const escaped = path.replaceAll('~', '~0').replaceAll('/', '~1');
  const validate = ajv.getSchema(`https://gaia.example/device-history#/paths/${escaped}/get/responses/200/content/application~1json/schema`);
  assert(validate);
  assert.equal(validate(body), true, ajv.errorsText(validate.errors));
}

describe('Persisted device history HTTP contracts', () => {
  let database: Knex;
  let controller: ConnectedDevicesController;
  const at = new Date('2026-10-24T12:00:00.000Z');

  beforeEach(async () => {
    database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await up(database);
    const dao = new KnexConnectedDeviceDao(database, unused());
    const service = new ConnectedDeviceAppServiceImpl(new ConnectedDeviceRepositoryImpl(dao), unused(), unused(), unused(), unused(), unused(), unused(), unused());
    controller = new ConnectedDevicesController(service, unused(), unused(), unused(), unused());
    await database('connected_devices').insert({
      id: 'device-example', userId: 'owner', runtimeKind: 'local_agent', status: 'offline', trusted: false,
      firstSeenAt: at, createdAt: at, updatedAt: at,
    });
  });
  afterEach(async () => { await database.destroy(); });

  it('preserves nullable audit text and connection references after real migration, DAO, service and controller mapping', async () => {
    await database('connected_device_action_audits').insert({
      id: 'audit-example', userId: 'owner', deviceId: 'device-example', runtimeKind: 'local_agent',
      action: 'read_file', permissionCategory: 'read', status: 'success', requestedAt: at,
    });
    const response = createResponse();
    await controller.listAudit(createRequest({ userId: 'owner', params: { deviceId: 'device-example' } }), response);
    assert.equal(response.statusCode, 200);
    const body = response._getJSONData();
    for (const field of ['connectionId', 'sessionId', 'targetSummary', 'error']) assert.equal(body.audit[0][field], null, field);
    assert.equal('completedAt' in body.audit[0], false);
    assert.equal('userId' in body.audit[0], false);
    validateResponse('/{deviceId}/audit', body);
  });

  it('filters media before pagination, including events without a payload in the false set', async () => {
    const event = {
      userId: 'owner', deviceId: 'device-example', sessionId: 'session-example',
      eventType: 'motion', ingressTransport: 'mqtt', severity: 'info', occurredAt: at, receivedAt: at,
    };
    await database('connected_device_events').insert([
      { ...event, id: '9', payload: JSON.stringify({ note: 'mediaId' }) },
      { ...event, id: '8', payload: JSON.stringify({ mediaIds: [] }) },
      { ...event, id: '7', payload: JSON.stringify({ mediaId: ' \u00a0 ', mediaIds: [null, 1, '', '\t\u2003\ufeff'] }) },
      { ...event, id: '6', payload: JSON.stringify({ nested: { type: 'image', mediaId: 'nested' } }) },
      { ...event, id: '5', payload: JSON.stringify({ mediaIds: [null, 'second'] }) },
      { ...event, id: '4', payload: JSON.stringify({ mediaId: 'single' }) },
      { ...event, id: '3', payload: null },
      { ...event, id: '2', payload: JSON.stringify({ mediaIds: ['multiple'] }) },
      { ...event, id: '1', payload: JSON.stringify({ motion: true }) },
    ]);
    for (const [method, path] of [['listEvents', '/{deviceId}/events'], ['listFleetEvents', '/events']] as const) {
      for (const [query, expected] of [
        [{}, ['9', '8', '7', '6', '5', '4', '3', '2', '1']],
        [{ hasMedia: '' }, ['9', '8', '7', '6', '5', '4', '3', '2', '1']],
        [{ hasMedia: 'true' }, ['6', '5', '4', '2']],
        [{ hasMedia: 'false' }, ['9', '8', '7', '3', '1']],
        [{ hasMedia: 'false', offset: '3', limit: '1' }, ['3']],
      ] as const) {
        const response = createResponse();
        await controller[method](createRequest({ userId: 'owner', params: { deviceId: 'device-example' }, query }), response);
        assert.equal(response.statusCode, 200);
        const body = response._getJSONData();
        validateResponse(path, body);
        assert.deepEqual(body.events.map((entry: { id: string }) => entry.id), expected);
      }
    }
  });

  it('preserves nullable event delivery references in both device and fleet history', async () => {
    await database('connected_device_events').insert({
      id: 'event-example', userId: 'owner', deviceId: 'device-example', sessionId: 'session-example',
      eventType: 'motion', ingressTransport: 'mqtt', severity: 'info', occurredAt: at, receivedAt: at,
    });
    for (const [method, path] of [['listEvents', '/{deviceId}/events'], ['listFleetEvents', '/events']] as const) {
      const response = createResponse();
      await controller[method](createRequest({ userId: 'owner', params: { deviceId: 'device-example' } }), response);
      assert.equal(response.statusCode, 200);
      const body = response._getJSONData();
      for (const field of ['connectionId', 'sourceEventId', 'streamKey', 'deliveryMode']) assert.equal(body.events[0][field], null, field);
      for (const field of ['expiresAt', 'userId', 'sourceEventHash']) assert.equal(field in body.events[0], false, field);
      validateResponse(path, body);
    }
  });
});
