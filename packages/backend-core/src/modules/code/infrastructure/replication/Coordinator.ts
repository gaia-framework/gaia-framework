import { StorageReplica } from './StorageReplica.js';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { CodeError, requireCode } from '../../domain/Session.js';

// PostgreSQL can acknowledge locally after a promotion with no standby policy.
// Require a physical priority standby for this mode, then let remote_apply wait
// for replay of each transaction. A logical subscription is not a recovery host.
const replayReady = `NOT pg_is_in_recovery()
  AND current_setting('synchronous_commit') = 'remote_apply'
  AND current_setting('synchronous_standby_names') <> ''
  AND EXISTS (
    SELECT 1 FROM pg_stat_replication r
    JOIN pg_stat_activity a ON a.pid = r.pid
    WHERE r.state = 'streaming' AND r.sync_state = 'sync'
      AND r.replay_lsn IS NOT NULL AND a.datid IS NULL AND a.backend_type = 'walsender'
  )`;

/**
 * Active/passive only. A supervisor reattaches the retained block volume before
 * promotion. PostgreSQL arbitrates admission, the journal holds the volume lock.
 * An unavailable coordinator never falls back to local ownership.
 */
export class Coordinator {
  replica?: StorageReplica;
  private healthy = false;
  private timer?: NodeJS.Timeout;
  private lastCheck = 0;

  private constructor(
    private readonly client: Client,
    private readonly lost: () => void,
    private readonly key: string,
    readonly requireSynchronousReplica: boolean,
  ) {}

  static async acquire(
    cluster: string,
    directory: string,
    lost: () => void,
    replicate = false,
    requireSynchronousReplica = false,
  ) {
    requireCode(!requireSynchronousReplica || replicate, 'Synchronous replay requires replication', 503);
    requireCode(
      isAbsolute(directory) && typeof cluster === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(cluster),
      'Invalid coordinator configuration',
    );
    const url = new URL(process.env.GAIA_CODE_COORDINATOR_URL ?? '');
    requireCode(
      ['postgresql:', 'postgres:'].includes(url.protocol) && !url.search && !url.hash,
      'Invalid coordinator URL',
    );
    const client = new Client({
      connectionString: url.href,
      ssl: ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? false : { rejectUnauthorized: true },
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
      keepAlive: true,
    });
    const coordinator = new Coordinator(client, lost, 'gaia.code.' + cluster, requireSynchronousReplica);
    client.on('error', () => coordinator.fence());
    client.on('end', () => coordinator.fence());
    try {
      await client.connect();
      if (requireSynchronousReplica) {
        const ready = await client.query('SELECT 1 WHERE ' + replayReady);
        requireCode(
          ready.rowCount === 1,
          'Code requires a synchronous physical standby with remote_apply',
          503,
        );
      }
      const result = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [
        'gaia.code.' + cluster,
      ]);
      requireCode(result.rows[0]?.acquired === true, 'Another Code coordinator is active', 503);
      await client.query(
        'CREATE TABLE IF NOT EXISTS gaia_code_coordinators (cluster text PRIMARY KEY, volume uuid UNIQUE NOT NULL)',
      );
      const expected = await client.query('SELECT volume FROM gaia_code_coordinators WHERE cluster=$1', [
        cluster,
      ]);
      const marker = join(directory, 'coordinator.id');
      const registered = expected.rows[0]?.volume;
      if (registered && existsSync(directory)) {
        requireCode(
          existsSync(marker) &&
            readFileSync(marker, 'utf8') === registered &&
            existsSync(join(directory, 'sessions.db')),
          'Wrong or incomplete Code volume',
          503,
        );
      }
      if (registered)
        coordinator.replica = await StorageReplica.mount(
          client,
          cluster,
          directory,
          registered,
          replicate,
          () => coordinator.assertActive(),
        );
      if (!existsSync(marker)) {
        requireCode(!expected.rowCount, 'Retained Code volume is missing', 503);
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        writeFileSync(marker, randomUUID(), { flag: 'wx', mode: 0o600 });
      }
      const volume = readFileSync(marker, 'utf8');
      if (!expected.rowCount)
        await client.query('INSERT INTO gaia_code_coordinators(cluster,volume) VALUES($1,$2)', [
          cluster,
          volume,
        ]);
      else
        requireCode(
          expected.rows[0]?.volume === volume && existsSync(join(directory, 'sessions.db')),
          'Wrong or incomplete Code volume',
          503,
        );
      if (!registered)
        coordinator.replica = await StorageReplica.mount(client, cluster, directory, volume, replicate, () =>
          coordinator.assertActive(),
        );
      coordinator.healthy = true;
      coordinator.lastCheck = performance.now();
      coordinator.schedule();
      return coordinator;
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
  }

  assertActive() {
    if (performance.now() - this.lastCheck > 12000) this.fence();
    requireCode(this.healthy, 'Code coordinator unavailable', 503);
  }

  private fence() {
    if (!this.healthy) return;
    this.healthy = false;
    clearTimeout(this.timer);
    this.lost();
    void this.client.end().catch(() => {});
  }

  // Never authorize a new write or a publication using only a cached heartbeat.
  async verifyLeadership() {
    this.assertActive();
    try {
      const result = await this.client.query(
        `SELECT 1 FROM pg_locks
           WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND objsubid=1
             AND classid::bigint=((hashtextextended($1,0) >> 32) & 4294967295)
             AND objid::bigint=(hashtextextended($1,0) & 4294967295)
             ${this.requireSynchronousReplica ? 'AND ' + replayReady : ''}`,
        [this.key],
      );
      if (result.rowCount !== 1) this.fence();
      this.assertActive();
      this.lastCheck = performance.now();
    } catch {
      this.fence();
      throw new CodeError(503, 'Code coordinator unavailable');
    }
  }

  private schedule() {
    this.timer = setTimeout(async () => {
      try {
        await this.verifyLeadership();
        if (this.healthy) this.schedule();
      } catch {
        // verifyLeadership already cancelled work. Only a fresh acquisition can resume.
      }
    }, 3000);
    this.timer.unref();
  }

  async close() {
    this.healthy = false;
    clearTimeout(this.timer);
    await this.client.end();
  }
}
