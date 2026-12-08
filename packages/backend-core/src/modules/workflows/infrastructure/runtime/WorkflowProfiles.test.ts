import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigReader, ConfigService } from '@gaia-framework/config';
import { Container } from 'inversify';
import { BackendConfigSchema } from '../../../../config/schema.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { startWorkflowHost } from './WorkflowHost.js';
import { readWorkflowProfiles } from './WorkflowProfiles.js';

const cloud = {
  enabled: true,
  address: 'qa.tmprl.cloud:7233',
  namespace: 'qa.test',
  taskQueue: 'gaia-test',
  tls: true,
};
const workflowConfig = { enabled: true, defaultProfile: 'temporal-cloud', 'temporal-cloud': cloud };
const distributed = {
  database: {
    type: 'pg',
    migrations: { mode: 'validate' },
    postgres: { host: 'localhost', user: 'qa', password: 'qa', database: 'qa' },
  },
  cache: { redis: { enabled: true } },
  queues: { defaultProvider: 'bullmq', providers: { bullmq: {}, memory: {} } },
  userEvents: { deliveryMode: 'durable' },
  maintenance: { hostMode: 'dedicated-worker', lock: { enabled: true } },
  ai: { embeddings: { indexing: { hostMode: 'dedicated-worker' } } },
  memory: { indexing: { hostMode: 'dedicated-worker' } },
  conversationRecall: { indexing: { hostMode: 'dedicated-worker' } },
  codeReview: { enabled: false },
  runs: { inMemory: { failInterruptedRunsOnStartup: { enabled: false } } },
};

function forProcess(role: 'api' | 'worker') {
  const parsed = BackendConfigSchema.parse({
    ...distributed,
    workflows: workflowConfig,
    runtime: {
      deploymentMode: 'distributed',
      processRole: role,
      routing: { provider: 'redis' },
      rateLimiting: { provider: 'redis' },
    },
  });
  return new ConfigService(new ConfigReader(parsed));
}

describe('workflow process profiles', () => {
  it('advertises identical defaults and deployment identities on API and worker processes without connection credentials', () => {
    const api = readWorkflowProfiles(forProcess('api'));
    const worker = readWorkflowProfiles(forProcess('worker'));
    const configured = new ConfigService(
      new ConfigReader({
        workflows: { ...workflowConfig, 'temporal-cloud': { ...cloud, apiKey: 'fixture-only' } },
      }),
    );
    const scheduler = readWorkflowProfiles(configured, 'connection');
    assert.equal(worker.defaultProfile, 'temporal-cloud');
    assert.deepEqual(worker.deploymentIds, api.deploymentIds);
    assert.deepEqual(worker.deploymentIds, scheduler.deploymentIds);
    assert.equal(worker.profiles['temporal-cloud'], 'temporal');
    assert.equal(scheduler.temporal[0].apiKey, 'fixture-only');
    assert.equal(readWorkflowProfiles(configured).temporal[0].apiKey, undefined);
  });

  it('pins admissions to the active build and lets a worker drain the legacy queue independently', () => {
    const config = new ConfigService(
      new ConfigReader({
        workflows: {
          ...workflowConfig,
          'temporal-cloud': {
            ...cloud,
            apiKey: 'fixture-only',
            admissionBuild: 'green',
            workerBuild: 'legacy',
            draining: true,
          },
        },
      }),
    );
    const api = readWorkflowProfiles(config);
    const worker = readWorkflowProfiles(config, 'connection');
    assert.equal(api.temporal[0].taskQueue, 'gaia-test--green');
    assert.equal(worker.temporal[0].taskQueue, 'gaia-test');
    assert.equal(api.deploymentIds['temporal-cloud'], worker.deploymentIds['temporal-cloud']);
    assert.notEqual(worker.temporal[0].deploymentId, worker.deploymentIds['temporal-cloud']);
    assert.deepEqual(worker.draining, ['temporal-cloud']);
  });

  it('rejects missing Cloud authority before the dedicated scheduling host starts its pollers', async () => {
    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(forProcess('worker'));
    container.bind(CoreTypes.LoggerService).toConstantValue({});
    await assert.rejects(
      startWorkflowHost(container, 'dedicated-worker'),
      /Cloud requires an API key or a client certificate/,
    );
  });

  it('rejects missing Cloud credentials in standalone configuration', () => {
    const result = BackendConfigSchema.safeParse({ workflows: workflowConfig });
    assert.equal(result.success, false);
    assert(result.error?.issues.some((issue) => issue.path.join('.') === 'workflows.temporal-cloud.apiKey'));
  });

  it('admits Cloud work without credentials on a standalone API with a dedicated BullMQ scheduler', () => {
    const result = BackendConfigSchema.parse({
      workflows: workflowConfig,
      cache: distributed.cache,
      queues: distributed.queues,
    });
    assert.equal(result.runtime.processRole, 'combined');
    assert.equal(result.workflows?.defaultProfile, 'temporal-cloud');
  });
});
