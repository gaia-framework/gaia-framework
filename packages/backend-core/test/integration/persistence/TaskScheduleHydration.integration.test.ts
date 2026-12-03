import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { TaskDefinitionServiceImpl } from '../../../src/core/application/services/tasks/TaskDefinitionServiceImpl.js';
import { TaskScheduleService } from '../../../src/core/application/services/tasks/TaskScheduleService.js';
import { ScheduledTaskWakeupService } from '../../../src/core/application/services/tasks/ScheduledTaskWakeupService.js';
import { ConversationAppServiceImpl } from '../../../src/core/application/services/conversations/ConversationAppServiceImpl.js';
import { TaskDefinitionController } from '../../../src/core/infrastructure/api/v1/controllers/tasks/TaskDefinitionController.js';
import { TaskDefinitionsRouter } from '../../../src/core/infrastructure/api/v1/routers/tasks/TaskDefinitionsRouter.js';
import { KnexTaskDefinitionDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexTaskDefinitionDao.js';
import { KnexTaskExecutionDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexTaskExecutionDao.js';
import { TaskDefinitionRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js';
import { TaskExecutionRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/tasks/TaskExecutionRepositoryImpl.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { up as createTasks } from '../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260325000100_create_scheduled_task_tables.js';
import { up as addVersions } from '../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260802000200_add_task_versions.js';

describe('Persisted task schedule hydration', () => {
  const sandbox = sinon.createSandbox();
  const owner = 'task-owner';
  let database: Knex;
  let dao: KnexTaskDefinitionDao;
  let app: express.Express;
  let wakeups: sinon.SinonStubbedInstance<ScheduledTaskWakeupService>;

  beforeEach(async () => {
    database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await createTasks(database);
    await addVersions(database);

    const logger = sandbox.createStubInstance(WinstonLoggerService);
    dao = new KnexTaskDefinitionDao(logger, database);
    wakeups = sandbox.createStubInstance(ScheduledTaskWakeupService);
    const service = new TaskDefinitionServiceImpl(
      new TaskDefinitionRepositoryImpl(dao),
      new TaskExecutionRepositoryImpl(new KnexTaskExecutionDao(logger, database)),
      new TaskScheduleService(sandbox.createStubInstance(ConfigService), logger),
      sandbox.createStubInstance(ConversationAppServiceImpl),
      wakeups,
      logger,
    );
    app = express().use(express.json(), (req, _res, next) => {
      Object.assign(req, { userId: owner });
      next();
    }, new TaskDefinitionsRouter(new TaskDefinitionController(service, logger)).router);
  });

  afterEach(async () => {
    sandbox.restore();
    await database?.destroy();
  });

  async function createTask(schedule: Record<string, unknown>) {
    return request(app).post('/').send({
      executionMode: 'message',
      deliveryChannels: ['conversation'],
      schedule,
      payload: { kind: 'message', content: [{ type: 'text', text: 'Scheduled reminder.' }] },
    }).expect(201);
  }

  it('resumes a persisted one-off task without changing its deadline or wire representation', async () => {
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const created = await createTask({ dueAt, timezone: 'UTC' });
    const id = created.body.id as string;
    await request(app).post(`/${id}/pause`).expect(204);
    wakeups.scheduleTask.resetHistory();

    const resumed = await request(app).post(`/${id}/resume`).expect(200);
    assert.equal(resumed.body.status, 'active');
    assert.equal(resumed.body.schedule.dueAt, dueAt);
    assert.equal(resumed.body.nextTriggerAt, dueAt);
    assert.equal(wakeups.scheduleTask.callCount, 1);
    assert(wakeups.scheduleTask.firstCall.args[0].schedule.dueAt instanceof Date);

    const retrieved = await request(app).get(`/${id}`).expect(200);
    assert.equal(retrieved.body.status, 'active');
    assert.equal(retrieved.body.schedule.dueAt, dueAt);
    assert.equal(retrieved.body.nextTriggerAt, dueAt);
    await request(app).put(`/${id}`).send({ deliveryChannels: ['conversation', 'websocket'] }).expect(200);

    for (const tasks of [
      [await dao.getById(id)],
      await dao.listByUser(owner),
      await dao.listActiveTasks(10, 0),
      await dao.listDueTasks(new Date(Date.now() + 172_800_000), 10),
    ]) {
      assert.equal(tasks.length, 1);
      assert(tasks[0]?.schedule.dueAt instanceof Date);
      assert.equal(tasks[0].schedule.dueAt.toISOString(), dueAt);
    }
  });

  it('also restores dates when the database driver returns a parsed JSON object', async () => {
    const created = await createTask({ relative: { amount: 1, unit: 'days' }, timezone: 'UTC' });
    // PostgreSQL JSONB is decoded by its driver; SQLite returns serialized JSON text.
    const objectDriver = database.withUserParams({});
    objectDriver.client.config.postProcessResponse = (row: Record<string, unknown>) => ({
      ...row,
      schedule: JSON.parse(row.schedule as string),
    });
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const objectDao = new KnexTaskDefinitionDao(logger, objectDriver);
    const task = await objectDao.getById(created.body.id);
    assert(task?.schedule.dueAt instanceof Date);
    assert.equal(task.schedule.dueAt.toISOString(), created.body.schedule.dueAt);
  });

  it('preserves recurring schedules with no one-off deadline', async () => {
    const schedule = { recurrenceRule: '0 0 0 1 1 *', timezone: 'UTC' };
    const created = await createTask(schedule);
    await request(app).post(`/${created.body.id}/pause`).expect(204);
    const resumed = await request(app).post(`/${created.body.id}/resume`).expect(200);
    assert.deepEqual(resumed.body.schedule, schedule);
    assert.equal(resumed.body.status, 'active');
    assert.equal((await dao.getById(created.body.id))?.schedule.dueAt, undefined);
  });

  it('keeps an expired one-off task paused and preserves the existing future-date validation', async () => {
    const created = await createTask({ relative: { amount: 1, unit: 'days' }, timezone: 'UTC' });
    const id = created.body.id as string;
    await request(app).post(`/${id}/pause`).expect(204);
    await database('task_definitions').where({ id }).update({
      schedule: JSON.stringify({ dueAt: new Date(Date.now() - 60_000).toISOString(), timezone: 'UTC' }),
    });
    wakeups.scheduleTask.resetHistory();

    const resumed = await request(app).post(`/${id}/resume`).expect(400);
    assert.match(resumed.body.error, /dueAt must be in the future/);
    assert.equal((await dao.getById(id))?.status, 'paused');
    assert.equal(wakeups.scheduleTask.callCount, 0);
  });
});
