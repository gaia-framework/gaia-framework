import assert from 'node:assert/strict';
import { createServer, connect, type AddressInfo, type Socket } from 'node:net';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Docker from 'dockerode';
import createKnex from 'knex';
import { startAutonomousSoakInfrastructure } from './AutonomousSoakInfrastructure.ts';

/** Cuts only connections accepted on this fixture's newly allocated port. */
export async function createFaultProxy(targetPort: number, host = '127.0.0.1') {
  let blocked = false;
  const sockets = new Set<Socket>();
  const server = createServer(client => {
    if (blocked) { client.destroy(); return; }
    const upstream = connect(targetPort, '127.0.0.1');
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => { client.destroy(); upstream.destroy(); });
      socket.on('close', () => { sockets.delete(socket); client.destroy(); upstream.destroy(); });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    cut() { blocked = true; for (const socket of sockets) socket.destroy(); },
    restore() { blocked = false; },
    async close() {
      blocked = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

export async function startFullRunFaultInfrastructure(directory: string) {
  const infrastructure = await startAutonomousSoakInfrastructure();
  const env = infrastructure.environment;
  const redisTarget = Number(new URL(env.REDIS_URL).port);
  const redis = await createFaultProxy(redisTarget);
  const db = createKnex({ client: 'pg', connection: {
    host: env.POSTGRES_DATABASE_URL, port: Number(env.POSTGRES_PORT), user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD, database: env.POSTGRES_DATABASE_NAME,
  }, pool: { min: 0, max: 2 } });
  const docker = new Docker();
  const containers = await docker.listContainers();
  const redisContainer = containers.find(container => container.Labels['gaia.acceptance'] === 'durable-run-api'
    && container.Ports.some(port => port.PublicPort === redisTarget));
  assert(redisContainer, 'Inventory the exact newly created Redis container');
  const containerIds = [infrastructure.evidence.postgresContainerId, redisContainer.Id];
  const volumeNames: string[] = [];
  for (const id of containerIds) {
    const details = await docker.getContainer(id).inspect();
    volumeNames.push(...details.Mounts.filter(mount => mount.Type === 'volume').map(mount => mount.Name!));
  }
  // Private attempt configuration is retained on failure; never print its credentials.
  await writeFile(join(directory, 'fault-infrastructure-private.json'), JSON.stringify({ environment: env, containerIds, volumeNames }, null, 2));
  const evidence = { ...infrastructure.evidence, redisContainerId: redisContainer.Id, volumeNames };
  await writeFile(join(directory, 'fault-infrastructure.json'), JSON.stringify(evidence, null, 2));
  return {
    environment: { ...env, REDIS_URL: `redis://127.0.0.1:${redis.port}`, GAIA_RATE_LIMIT_PROVIDER: 'memory' },
    redis, db, evidence,
    async close(preserve: boolean) {
      await redis.close();
      await db.destroy();
      if (preserve) return; // Keep SQL, Redis and their volumes for independent failure diagnosis.
      await infrastructure.stop();
      const remaining = await docker.listContainers({ all: true });
      assert(!remaining.some(container => containerIds.includes(container.Id)));
      const volumes = await docker.listVolumes();
      assert(!volumes.Volumes?.some(volume => volumeNames.includes(volume.Name)));
    },
  };
}
