import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { WorkflowService } from '../../../src/modules/workflows/application/WorkflowService.js';
import { WorkflowStepExecutor } from '../../../src/modules/workflows/application/WorkflowStepExecutor.js';
import { TemporalProjectionActivities } from '../../../src/modules/workflows/application/TemporalProjectionActivities.js';
import { WorkflowAgentRuns } from '../../../src/modules/workflows/infrastructure/execution/WorkflowAgentRuns.js';
import { WorkflowCapabilityAccess } from '../../../src/modules/workflows/infrastructure/execution/WorkflowCapabilityAccess.js';
import { GaiaWorkflowEffects } from '../../../src/modules/workflows/infrastructure/execution/GaiaWorkflowEffects.js';
import { WorkflowOperationJournal } from '../../../src/modules/workflows/infrastructure/execution/WorkflowOperationJournal.js';
import { KnexWorkflowRepository } from '../../../src/modules/workflows/infrastructure/persistence/KnexWorkflowRepository.js';
import { connectTemporalHost } from '../../../src/modules/workflows/infrastructure/temporal/TemporalHost.js';
import type { TemporalProfile } from '../../../src/modules/workflows/infrastructure/runtime/WorkflowProfiles.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../src/core/domain/models/projects/ContextScope.js';

export function openDatabase(filename: string) {
  return createKnex({
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate(connection: { pragma: (sql: string) => unknown }, done: (error: Error | null, c: unknown) => void) {
        connection.pragma('busy_timeout=10000');
        connection.pragma('foreign_keys=ON');
        done(null, connection);
      },
    },
  });
}

export function faultTemporalProfile(mode: string, address: string, taskQueue: string): TemporalProfile {
  if (mode === 'temporal-self-hosted') return { id: mode, address, namespace: 'default', tls: false, taskQueue };
  if (mode !== 'temporal-cloud') throw new Error('Unrecognized Temporal fault-test profile');
  const {
    WORKFLOWS_TEMPORAL_CLOUD_ADDRESS: cloudAddress,
    WORKFLOWS_TEMPORAL_CLOUD_NAMESPACE: namespace,
    WORKFLOWS_TEMPORAL_CLOUD_API_KEY: apiKey,
    WORKFLOWS_TEMPORAL_CLOUD_CERT_FILE: certificateFile,
    WORKFLOWS_TEMPORAL_CLOUD_KEY_FILE: privateKeyFile,
  } = process.env;
  if (!cloudAddress || !namespace || !(apiKey || (certificateFile && privateKeyFile))) {
    throw new Error('Set the authenticated Temporal Cloud acceptance connection');
  }
  // Queue names come exclusively from the fresh fixture, independent of application worker settings.
  return { id: mode, address: cloudAddress, namespace, tls: true, apiKey, certificateFile, privateKeyFile, taskQueue };
}

export async function migrate(db: Knex) {
  await db.schema.createTable('users', (t) => t.string('id').primary());
  await db.schema.createTable('projects', (t) => {
    t.string('id').primary();
    t.string('userId');
  });
  await db('users').insert({ id: 'qa' });
  const migrations = new URL(
    '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/',
    import.meta.url,
  );
  for (const file of (await readdir(migrations)).filter((f) => f.endsWith('.ts')).sort())
    await (await import(new URL(file, migrations).href)).up(db);
}

async function checkpoint(cut: string, point: string) {
  if (cut !== point) return;
  process.send?.(point);
  await new Promise<never>(() => {});
}

export function system(db: Knex, mode: string, endpoint: string, suspended: boolean, cut = '') {
  const repo = new KnexWorkflowRepository(db);
  const access = sinon.createStubInstance(WorkflowCapabilityAccess);
  access.scope.resolves(PERSONAL_CONTEXT_SCOPE);
  access.captureScope.resolves(PERSONAL_CONTEXT_SCOPE);
  access.prepare.callsFake(
    async (cmd) =>
      ({
        name: 'fixture_destination_write',
        args: cmd.input.arguments as Record<string, unknown>,
        preview: cmd.input.arguments,
        registration: 'fixture_destination',
        schema: { type: 'object' },
        approvalRequired: false,
      }) as never,
  );
  const services = {
    config: { getOptionalBoolean: () => suspended },
    scopes: { resolve: () => Promise.resolve(PERSONAL_CONTEXT_SCOPE) },
  };
  Object.defineProperty(access, 'services', { value: services });
  access.assertWritesEnabled.callsFake(() => WorkflowCapabilityAccess.prototype.assertWritesEnabled.call(access));
  const effects = new GaiaWorkflowEffects(
    access,
    sinon.createStubInstance(WorkflowAgentRuns),
    new WorkflowOperationJournal(db),
    {
      async execute(
        input: import('../../../src/core/infrastructure/ai/tools/base/ToolExecutor.js').ToolExecutorExecuteParams,
      ) {
        await checkpoint(cut, 'before-send');
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: input.providerToolCallId, ...input.toolArguments }),
        });
        if (!res.ok) throw new Error('Fixture destination unavailable');
        return res.json();
      },
    } as never,
    {
      createNotificationOnce: async () => {
        throw new Error('Unexpected notification');
      },
    },
  );
  if (cut === 'after-receipt') {
    const execute = effects.execute.bind(effects);
    effects.execute = async (command, signal) => {
      const result = await execute(command, signal);
      if (result.status === 'completed') await checkpoint(cut, 'after-receipt');
      return result;
    };
  }
  if (cut === 'after-step-commit') {
    const settle = repo.settle.bind(repo);
    repo.settle = async (claim, result) => {
      const committed = await settle(claim, result);
      if (committed && claim.step.kind === 'tool' && result.kind === 'advance')
        await checkpoint(cut, 'after-step-commit');
      return committed;
    };
  }
  const worker = new WorkflowStepExecutor(repo, effects);
  const service = new WorkflowService(repo, effects, {
    defaultProfile: mode,
    profiles: { [mode]: mode === 'native' ? 'native' : 'temporal' },
    deploymentIds: { [mode]: 'fixture' },
  });
  return { repo, service, worker, effects, activities: new TemporalProjectionActivities(repo, worker) };
}

export async function workerMain() {
  const [filename, mode, endpoint, address, taskQueue, hold, cut] = process.argv.slice(3);
  const db = openDatabase(filename);
  const { worker, activities } = system(db, mode, endpoint, hold === 'hold', cut);
  const host =
    mode === 'native'
      ? undefined
      : await connectTemporalHost(
          faultTemporalProfile(mode, address, taskQueue),
          'fixture',
          db,
          activities,
        );
  process.send?.('ready');
  while (true) {
    if (host) await host.reconcile();
    else await worker.advanceNextNative();
    await delay(200);
  }
}
