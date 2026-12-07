import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import knex, { type Knex } from 'knex';
import { z } from 'zod';
import { WatcherService } from '../../../src/modules/watchers/application/WatcherService.js';
import { WatchersRouter } from '../../../src/modules/watchers/infrastructure/api/WatchersRouter.js';
import { watchersHttpContract } from '../../../src/modules/watchers/infrastructure/api/WatchersRouter.openapi.js';
import { WatcherManagementService } from '../../../src/modules/watchers/infrastructure/execution/WatcherManagementService.js';
import { KnexWatcherRepository } from '../../../src/modules/watchers/infrastructure/persistence/KnexWatcherRepository.js';
import { up } from '../../../src/modules/watchers/infrastructure/persistence/db/knex/migrations/watchers/20261206000100_create_watchers.js';
import { up as addMatchFacts } from '../../../src/modules/watchers/infrastructure/persistence/db/knex/migrations/watchers/20261206000200_create_watcher_match_facts.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../src/core/domain/models/projects/ContextScope.js';
import { AppError } from '../../../src/shared/types/errorTypes.js';

describe('Watcher management over HTTP', () => {
  let db: Knex;
  let service: WatcherService;
  let app: express.Express;
  const source = { kind: 'tool', function: 'inventory_quantity', arguments: { sku: 'SKU-42' } };
  const input = { name: 'Low inventory', observe: source, instruction: 'Notify once when inventory is low.',
    schedule: { intervalSeconds: 300 }, repeat: 'once' };

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys=ON');
    await db.schema.createTable('users', table => table.string('id').primary());
    await db('users').insert({ id: 'owner' });
    await up(db);
    await addMatchFacts(db);

    service = new WatcherService(new KnexWatcherRepository(db), {
      prepare: async (_owner, definition) => definition,
      observe: async () => ({ sku: 'SKU-42', quantity: 2, internalNote: 'private evidence' }),
      evaluate: async () => ({ decision: 'notify', summary: 'Only two remain.' }),
      deliver: async (_watcher, checkId) => 'delivered-' + checkId,
    });

    const management = new WatcherManagementService(service, () => ({ listEventRules: async () => [] } as never),
      { findEventWatcherById: async () => null } as never, { getOptionalBoolean: () => true } as never,
      { resolve: async () => PERSONAL_CONTEXT_SCOPE, forProject: async () => PERSONAL_CONTEXT_SCOPE },
      { request: async () => undefined } as never);

    app = express().use(express.json()).use((req, _res, next) => {
      Object.assign(req, { userId: req.get('x-test-owner') });
      next();
    }).use('/watchers', new WatchersRouter(management).router);
    app.use((err: AppError, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.statusCode ?? 500).json({ error: err.message });
    });
  });

  afterEach(async () => { await db.destroy(); });

  it('uses the owner from auth, rejects caller-supplied scope, and hides other owners’ histories', async () => {
    await request(app).get('/watchers').expect(401);
    await request(app).post('/watchers').set('x-test-owner', 'owner').send({ ...input, userId: 'other' }).expect(400);
    await request(app).post('/watchers').set('x-test-owner', 'owner').send({ ...input, contextScope: {} }).expect(400);

    const created = await request(app).post('/watchers').set('x-test-owner', 'owner').send(input).expect(201);
    const endpoint = '/watchers/' + created.body.watcher.id;
    await request(app).get(endpoint + '/checks').set('x-test-owner', 'other').expect(404);
    const list = await request(app).get('/watchers').set('x-test-owner', 'other').expect(200);
    assert.deepEqual(list.body.watchers, []);

    const contract = watchersHttpContract.paths['/']?.post?.responses?.[201];
    assert(contract && 'content' in contract);
    const schema = contract.content?.['application/json']?.schema;
    assert(schema instanceof z.ZodType);
    assert(schema.safeParse(created.body).success);

    await service.runCycle();
    const history = await request(app).get(endpoint + '/checks').set('x-test-owner', 'owner').expect(200);
    assert.equal(history.body.checks[0].decision, 'notify');
    assert.equal(history.body.checks[0].deliveryStatus, 'delivered');
    assert(!JSON.stringify(history.body).includes('private evidence'));
    const closed = await request(app).get(endpoint).set('x-test-owner', 'owner').expect(200);
    assert.equal(closed.body.watcher.status, 'completed');
  });

  it('validates edits and supports pause, resume and delete through their public endpoints', async () => {
    const created = await request(app).post('/watchers').set('x-test-owner', 'owner').send(input).expect(201);
    const endpoint = '/watchers/' + created.body.watcher.id;
    await request(app).patch(endpoint).set('x-test-owner', 'owner').send({}).expect(400);
    await request(app).patch(endpoint).set('x-test-owner', 'owner').send({ schedule: { intervalSeconds: 7200 } }).expect(200);
    await request(app).post(endpoint + '/pause').set('x-test-owner', 'owner').expect(200);
    await request(app).post(endpoint + '/resume').set('x-test-owner', 'owner').expect(200);
    await request(app).delete(endpoint).set('x-test-owner', 'owner').expect(204);
    await request(app).get(endpoint).set('x-test-owner', 'owner').expect(404);
  });
});
