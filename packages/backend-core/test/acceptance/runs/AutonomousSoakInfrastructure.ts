import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Readable } from 'node:stream';
import Docker from 'dockerode';
import createKnex from 'knex';
import { startAcceptanceRedis } from './AcceptanceRedis.ts';

export interface AutonomousSoakInfrastructure {
  environment: Record<string, string>;
  apiEnvironment: Record<string, string>;
  workerEnvironment: Record<string, string>;
  evidence: { postgresContainerId: string; postgresImageId: string; postgresPort: number; database: string; extensions: string[] };
  stop(): Promise<void>;
}

/** Owns a fresh PostgreSQL database and Redis container; never attaches an existing service. */
export async function startAutonomousSoakInfrastructure(): Promise<AutonomousSoakInfrastructure> {
  const docker = new Docker();
  const image = 'pgvector/pgvector:pg18';
  await ensureImage(docker, image);
  const imageId = (await docker.getImage(image).inspect()).Id;
  const password = randomBytes(32).toString('hex');
  const database = `gaia_soak_${randomUUID().replaceAll('-', '')}`;
  const postgres = await docker.createContainer({
    name: `gaia-autonomous-soak-postgres-${randomUUID()}`, Image: imageId,
    Env: [`POSTGRES_PASSWORD=${password}`, 'POSTGRES_USER=gaia_acceptance', `POSTGRES_DB=${database}`],
    ExposedPorts: { '5432/tcp': {} },
    HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] } },
    Labels: { 'gaia.acceptance': 'autonomous-soak' },
  });
  let redis: Awaited<ReturnType<typeof startAcceptanceRedis>> | undefined;
  const stop = async () => {
    const outcomes = await Promise.allSettled([
      removeOwned(() => postgres.remove({ force: true, v: true })),
      redis ? removeOwned(() => redis!.stop()) : Promise.resolve(),
    ]);
    const failures = outcomes.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'Owned soak infrastructure could not be fully removed');
  };
  try {
    await postgres.start();
    const port = Number((await postgres.inspect()).NetworkSettings.Ports['5432/tcp']?.[0]?.HostPort);
    assert(Number.isSafeInteger(port) && port > 0, 'Docker must assign an isolated PostgreSQL loopback port');
    const db = createKnex({ client: 'pg', connection: { host: '127.0.0.1', port, user: 'gaia_acceptance', password,
      database, connectionTimeoutMillis: 1000 }, pool: { min: 0, max: 1 }, acquireConnectionTimeout: 2000 });
    let extensions: string[];
    try {
      await waitForPostgres(() => db.raw('SELECT 1'));
      await db.raw('CREATE EXTENSION IF NOT EXISTS "vector"');
      await db.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      extensions = (await db('pg_extension').select('extname')).map((row: { extname: string }) => row.extname);
      assert(extensions.includes('vector') && extensions.includes('uuid-ossp'), 'The real database must support full backend migrations');
    } finally { await db.destroy(); }
    redis = await startAcceptanceRedis();
    const environment = {
      DATABASE_TYPE: 'pg', POSTGRES_DATABASE_URL: '127.0.0.1', POSTGRES_PORT: String(port), POSTGRES_USER: 'gaia_acceptance',
      POSTGRES_PASSWORD: password, POSTGRES_DATABASE_NAME: database, POSTGRES_DATABASE_SSL_ENABLED: 'false',
      DATABASE_MIGRATIONS_MODE: 'auto', REDIS_ENABLED: 'true', REDIS_URL: redis.url, REDIS_PASSWORD: '', REDIS_MODE: 'standalone',
      QUEUE_PROVIDER: 'bullmq', RUNS_QUEUE_ENABLED: 'true', RUNS_RECOVERY_QUEUE_ENABLED: 'true',
      // Docker workspaces are supported in standalone mode. BullMQ disables the inline Run recovery/consumer path.
      GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined', GAIA_ROUTING_PROVIDER: 'redis',
      GAIA_RATE_LIMIT_PROVIDER: 'redis', GAIA_AUTONOMOUS_SOAK_ACCEPTANCE: 'true',
    };
    return {
      environment,
      apiEnvironment: { GAIA_PROCESS_ROLE: 'combined', GAIA_AUTONOMOUS_WORKER: 'false' },
      workerEnvironment: { GAIA_PROCESS_ROLE: 'combined', GAIA_AUTONOMOUS_WORKER: 'true', DATABASE_MIGRATIONS_MODE: 'validate' },
      evidence: { postgresContainerId: postgres.id, postgresImageId: imageId, postgresPort: port, database, extensions }, stop,
    };
  } catch (error) {
    try { await stop(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Soak infrastructure setup failed and cleanup needs attention', { cause: cleanupError });
    }
    throw error;
  }
}

async function waitForPostgres(probe: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try { await probe(); return; } catch (error) {
      if (Date.now() >= deadline) throw new Error('Dedicated PostgreSQL did not become ready', { cause: error });
      await delay(500);
    }
  }
}

async function ensureImage(docker: Docker, image: string): Promise<void> {
  try { await docker.getImage(image).inspect(); } catch (error) {
    if ((error as { statusCode?: number }).statusCode !== 404) throw error;
    const stream = await docker.pull(image) as Readable;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { stream.destroy(); reject(new Error('Dedicated PostgreSQL image pull timed out')); }, 300_000);
      docker.modem.followProgress(stream, (failure: Error | null) => {
        clearTimeout(timer);
        if (failure) reject(failure); else resolve();
      });
    });
  }
}

async function removeOwned(remove: () => Promise<unknown>): Promise<void> {
  try { await remove(); } catch (error) { if ((error as { statusCode?: number }).statusCode !== 404) throw error; }
}
