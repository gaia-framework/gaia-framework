import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const execute = promisify(execFile);

export const fastSubagentQueueRecoveryTiming = { lockDuration: 12_000, stalledInterval: 2_000 };

/** Every resource is new and loopback-bound; cleanup targets only its exact generated identity. */
export function subagentRunLeaseEnvironment(timing: 'fast' | 'production' = 'fast'): Record<string, string> {
  assert(timing === 'fast' || timing === 'production', 'Explicit supported fixture lease timing required');

  return timing === 'production' ? {} : {
    GAIA_CONFIG_queues_registry_runs_leaseDurationMs: '3000',
    GAIA_CONFIG_queues_registry_runs_recovery_intervalMs: '500',
  };
}

export async function startSubagentDistributedResources(timing: 'fast' | 'production' = 'fast', failureDirectory?: string) {
  const leaseEnvironment = subagentRunLeaseEnvironment(timing);
  const nonce = randomBytes(6).toString('hex');
  const postgres = `gaia-subagent-pg-${nonce}`;
  const redis = `gaia-subagent-redis-${nonce}`;
  const owned = [postgres, redis];
  const password = randomBytes(24).toString('hex');
  const docker = async (args: string[]) => (await execute('docker', args, { windowsHide: true, timeout: 60_000 })).stdout.trim();
  const close = async () => {
    for (const name of owned) {
      assert(/^gaia-subagent-(pg|redis)-[a-f0-9]{12}$/.test(name));

      try {
        await docker(['rm', '--force', '--volumes', name]);
      } catch { /* Failed starts may not create a container. */ }
    }
  };

  try {
    await docker(['run', '--detach', '--name', postgres, '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_USER=gaia', '--env', `POSTGRES_PASSWORD=${password}`, '--env', 'POSTGRES_DB=gaia', 'pgvector/pgvector:pg18']);
    await docker(['run', '--detach', '--name', redis, '--publish', '127.0.0.1::6379', 'redis:8', 'redis-server', '--save', '', '--appendonly', 'no']);
    // The image's temporary initialization server accepts Unix sockets before
    // restarting. Only TCP readiness proves the final server is available.
    await waitForContainer(() => docker(['exec', postgres, 'pg_isready', '--host', '127.0.0.1', '--username', 'gaia', '--dbname', 'gaia']));
    await waitForContainer(() => docker(['exec', redis, 'redis-cli', 'ping']));
    const postgresPort = (await docker(['port', postgres, '5432/tcp'])).split(':').at(-1)!;
    const redisPort = (await docker(['port', redis, '6379/tcp'])).split(':').at(-1)!;

    return {
      close,
      async preserve(directory: string) {
        assert(/^gaia-subagent-pg-[a-f0-9]{12}$/.test(postgres));
        const dump = await execute('docker', ['exec', postgres, 'pg_dump', '--username', 'gaia', '--dbname', 'gaia', '--no-owner', '--no-privileges'],
          { windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });

        await writeFile(join(directory, 'failed-postgres.sql'), dump.stdout);
        await docker(['exec', redis, 'redis-cli', 'SAVE']);

        for (const name of owned) {
          const logs = await execute('docker', ['logs', name], { windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });

          await writeFile(join(directory, `${name}.log`), `${logs.stdout}\n${logs.stderr}`);
        }
        // Keep both containers and their storage, including the Redis queue snapshot.
        for (const name of owned)
          await docker(['stop', '--time', '10', name]);

        await writeFile(join(directory, 'retained-distributed-resources.json'), JSON.stringify({
          postgres,
          redis,
          retainedAt: new Date().toISOString(),
          postgresDump: 'failed-postgres.sql',
          redisSnapshot: '/data/dump.rdb',
        }, null, 2));
      },
      ownership: { postgres, redis, postgresPort: Number(postgresPort), redisPort: Number(redisPort) },
      environment: {
        DATABASE_TYPE: 'pg',
        POSTGRES_DATABASE_URL: '127.0.0.1',
        POSTGRES_PORT: postgresPort,
        POSTGRES_USER: 'gaia',
        POSTGRES_PASSWORD: password,
        POSTGRES_DATABASE_NAME: 'gaia',
        POSTGRES_DATABASE_SSL_ENABLED: 'false',
        REDIS_ENABLED: 'true',
        REDIS_URL: `redis://127.0.0.1:${redisPort}`,
        QUEUE_PROVIDER: 'bullmq',
        GAIA_DEPLOYMENT_MODE: 'distributed',
        GAIA_PROCESS_ROLE: 'api',
        GAIA_ROUTING_PROVIDER: 'redis',
        GAIA_RATE_LIMIT_PROVIDER: 'redis',
        USER_EVENTS_DELIVERY_MODE: 'durable',
        MAINTENANCE_HOST_MODE: 'dedicated-worker',
        MAINTENANCE_LOCK_ENABLED: 'true',
        RUNS_QUEUE_ENABLED: 'true',
        RUNS_RECOVERY_QUEUE_ENABLED: 'true',
        ...leaseEnvironment,
      },
    };
  } catch (error) {
    if (failureDirectory) {
      await writeFile(join(failureDirectory, 'retained-distributed-resources.json'), JSON.stringify({
        postgres, redis, retainedAt: new Date().toISOString(), startupFailed: true,
      }, null, 2));

      for (const name of owned) {
        try {
          await docker(['stop', '--time', '10', name]);
        } catch { /* Failed starts may not create a container. */ }
      }
    } else await close();

    const message = error instanceof Error ? error.message.replaceAll(password, '[redacted]') : 'Unknown startup error';
    // eslint-disable-next-line preserve-caught-error -- Docker command errors include the generated database password.
    throw new Error(`Disposable distributed fixture failed: ${message}`);
  }
}

async function waitForContainer(check: () => Promise<string>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await check();

      return;
    } catch {
      await delay(100);
    }
  }

  throw new Error('Disposable database did not become ready');
}
