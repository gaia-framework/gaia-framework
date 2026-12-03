import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Docker from 'dockerode';
import { Redis } from 'ioredis';

/** Dedicated container and ephemeral loopback port; never uses an existing Redis service. */
export async function startAcceptanceRedis(evidenceDirectory?: string): Promise<{ url: string; stop(): Promise<void> }> {
  const docker = new Docker();
  const container = await docker.createContainer({
    name: `gaia-durable-run-redis-${randomUUID()}`,
    Image: 'redis:7.4.5-alpine',
    Cmd: ['redis-server', '--save', '', '--appendonly', 'no'],
    ExposedPorts: { '6379/tcp': {} },
    HostConfig: { PortBindings: { '6379/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] } },
    Labels: { 'gaia.acceptance': 'durable-run-api' },
  });

  try {
    await container.start();
    const port = (await container.inspect()).NetworkSettings.Ports['6379/tcp']?.[0]?.HostPort;

    assert(port, 'Docker must allocate a dedicated Redis port');
    const url = `redis://127.0.0.1:${port}`;
    const client = new Redis(url, { maxRetriesPerRequest: 3, connectTimeout: 10_000 });

    try {
      assert.equal(await client.ping(), 'PONG');
    } finally {
      client.disconnect();
    }

    return {
      url,
      stop: async () => {
        try {
          if (evidenceDirectory) {
            const metadata = await container.inspect();

            await writeFile(join(evidenceDirectory, 'redis-container.json'), JSON.stringify({
              id: metadata.Id,
              name: metadata.Name,
              image: metadata.Image,
              status: metadata.State.Status,
              persistence: { snapshots: false, appendOnly: false },
            }, null, 2));
            await writeFile(join(evidenceDirectory, 'redis-container.log'), await container.logs({ stdout: true, stderr: true }));
          }
        } finally {
          await container.remove({ force: true, v: true });
        }
      }
    };
  } catch (error) {
    await container.remove({ force: true, v: true });

    throw error;
  }
}
