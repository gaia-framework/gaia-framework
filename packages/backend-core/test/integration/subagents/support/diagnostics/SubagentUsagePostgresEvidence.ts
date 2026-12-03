import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
type Ownership = { postgres: string; redis: string; postgresPort: number; redisPort: number };

/** Preserve a restorable database and exact owned logs before disposable cleanup. */
export async function saveUsagePostgresEvidence(directory: string, ownership: Ownership, failed: boolean): Promise<void> {
  await mkdir(directory, { recursive: true });
  const manifest: Record<string, unknown> = { ownership, failed, savedAt: new Date().toISOString() };

  for (const name of [ownership.postgres, ownership.redis]) {
    if (!/^gaia-subagent-(pg|redis)-[a-f0-9]{12}$/.test(name)) throw new Error('Unrecognized disposable database identity');

    const result = await execute('docker', ['logs', name], { windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });

    await writeFile(join(directory, `${name}.log`), result.stdout + result.stderr, { flag: 'wx' });
  }

  if (failed) {
    const dump = await execute('docker', ['exec', ownership.postgres, 'pg_dump', '--username', 'gaia', '--dbname', 'gaia', '--format=custom'],
      { windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' });

    await writeFile(join(directory, 'failed-postgres.dump'), dump.stdout, { flag: 'wx' });
    manifest.databaseSha256 = createHash('sha256').update(dump.stdout).digest('hex');
  }

  await writeFile(join(directory, 'usage-postgres-evidence.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
}
