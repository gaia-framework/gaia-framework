import type { Client } from 'pg';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { requireCode } from '../../domain/Session.js';
import { captureVolume, replicaKey, restoreVolume } from './VolumeSnapshot.js';

const mismatch = 'Replica generation does not match this Code volume';
const missing = 'Latest Code changes require the original volume. Refusing stale recovery.';

export class StorageReplica {
  private readonly key = replicaKey();
  private readonly path: string;
  private epoch = '';
  private dirty = false;
  private writers = 0;
  private queue: Promise<void> = Promise.resolve();
  private db?: DatabaseSync;

  private constructor(
    private readonly client: Client,
    private readonly cluster: string,
    private readonly dir: string,
    private readonly volume: string,
    private readonly active: () => void,
  ) {
    this.path = join(dir, 'replica.epoch');
  }

  private aad(epoch: string) {
    return Buffer.from(JSON.stringify(['gaia-code-v1', this.cluster, this.volume, epoch]));
  }
  private uncertain = false;

  // Leave a recoverable intent before changing the authoritative generation.
  // After a crash only the value matching PostgreSQL may complete admission.
  private prepare(next: string) {
    const temp = this.path + '.' + randomUUID();
    writeFileSync(temp, next, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temp, this.path + '.pending');
    this.uncertain = true;
  }

  private commitMarker(next: string) {
    renameSync(this.path + '.pending', this.path);
    this.epoch = next;
    this.uncertain = false;
  }

  static async mount(
    client: Client,
    cluster: string,
    dir: string,
    volume: string,
    enabled: boolean,
    active: () => void,
  ) {
    await client.query(
      'CREATE TABLE IF NOT EXISTS gaia_code_replicas (cluster text PRIMARY KEY, volume uuid NOT NULL, epoch uuid NOT NULL, dirty boolean NOT NULL, key_id text NOT NULL, snapshot bytea, saved_at timestamptz)',
    );
    const current = (
      await client.query('SELECT volume,epoch,dirty,key_id FROM gaia_code_replicas WHERE cluster=$1', [
        cluster,
      ])
    ).rows[0];
    if (!enabled) {
      requireCode(
        !current && !existsSync(join(dir, 'replica.epoch')),
        'Storage replication is required',
        503,
      );
      return;
    }
    await client.query(
      'CREATE TABLE IF NOT EXISTS gaia_code_replica_chunks (cluster text NOT NULL, id text NOT NULL, content bytea NOT NULL, PRIMARY KEY(cluster,id))',
    );
    const replica = new StorageReplica(client, cluster, dir, volume, active);
    const keyId = createHmac('sha256', replica.key).update(replica.aad('binding')).digest('hex');
    if (!current) {
      requireCode(existsSync(join(dir, 'coordinator.id')) && !existsSync(replica.path), mismatch, 503);
      replica.epoch = randomUUID();
      replica.prepare(replica.epoch);
      await client.query(
        'INSERT INTO gaia_code_replicas(cluster,volume,epoch,dirty,key_id) VALUES($1,$2,$3,true,$4)',
        [cluster, volume, replica.epoch, keyId],
      );
      replica.dirty = true;
      replica.commitMarker(replica.epoch);
    } else {
      requireCode(current.volume === volume && current.key_id === keyId, mismatch, 503);
      replica.epoch = current.epoch;
      replica.dirty = current.dirty;
      if (!existsSync(dir)) {
        requireCode(!current.dirty, missing, 503);
        const row = (
          await client.query(
            'SELECT snapshot FROM gaia_code_replicas WHERE cluster=$1 AND epoch=$2 AND NOT dirty',
            [cluster, current.epoch],
          )
        ).rows[0];
        await restoreVolume(
          dir,
          row?.snapshot,
          replica.aad(current.epoch),
          replica.key,
          volume,
          current.epoch,
          replica.chunks(new Set()),
        );
      }
      const pending = replica.path + '.pending';
      if (existsSync(pending) && readFileSync(pending, 'utf8') === current.epoch)
        replica.commitMarker(current.epoch);
      requireCode(
        existsSync(replica.path) && readFileSync(replica.path, 'utf8') === replica.epoch,
        mismatch,
        503,
      );
    }
    return replica;
  }

  private async exclusive<T>(work: () => T | Promise<T>) {
    const step = this.queue.then(work);
    this.queue = step.then(
      () => {},
      () => {},
    );
    return step;
  }

  private async mark() {
    this.active();
    requireCode(!this.uncertain, 'Restart the Code coordinator to confirm the volume generation', 503);
    if (this.dirty) return;
    const next = randomUUID();
    this.prepare(next);
    const updated = await this.client.query(
      'UPDATE gaia_code_replicas SET epoch=$1,dirty=true WHERE cluster=$2 AND epoch=$3 AND NOT dirty',
      [next, this.cluster, this.epoch],
    );
    requireCode(updated.rowCount === 1, mismatch, 503);
    this.active();
    this.commitMarker(next);
    this.dirty = true;
  }

  async attach(db: DatabaseSync) {
    this.db = db;
    await this.exclusive(async () => {
      await this.mark();
      await this.checkpoint();
    });
  }

  private chunks(used: Set<string>) {
    const db = this.client,
      cluster = this.cluster;
    return {
      put: async (id: string, encrypted: () => Promise<Buffer>) => {
        this.active();
        if (used.has(id)) return;
        const stored = await db.query('SELECT 1 FROM gaia_code_replica_chunks WHERE cluster=$1 AND id=$2', [
          cluster,
          id,
        ]);
        if (!stored.rowCount) {
          const data = await encrypted();
          this.active();
          await db.query('INSERT INTO gaia_code_replica_chunks(cluster,id,content) VALUES($1,$2,$3)', [
            cluster,
            id,
            data,
          ]);
        }
        used.add(id);
      },
      get: async (id: string): Promise<Buffer> => {
        const row = (
          await db.query(
            'SELECT content FROM gaia_code_replica_chunks WHERE cluster=$1 AND id=$2 AND octet_length(content)<=$3',
            [cluster, id, 3 * 1024 * 1024],
          )
        ).rows[0];
        requireCode(row?.content, 'Code recovery chunk is missing or invalid', 503);
        return row.content;
      },
    };
  }

  private async checkpoint() {
    this.active();
    requireCode(this.db && this.dirty, 'Replica is not writable', 503);
    // Admission must stay closed on any failed seal, even a local capture error.
    this.uncertain = true;
    const next = randomUUID();
    const used = new Set<string>();
    const data = await captureVolume(
      this.dir,
      this.db,
      this.aad(next),
      this.key,
      this.volume,
      this.chunks(used),
    );
    this.active();
    this.prepare(next);
    const saved = await this.client.query(
      'UPDATE gaia_code_replicas SET snapshot=$1,epoch=$4,dirty=false,saved_at=now() WHERE cluster=$2 AND epoch=$3 AND dirty',
      [data, this.cluster, this.epoch, next],
    );
    requireCode(saved.rowCount === 1, mismatch, 503);
    this.commitMarker(next);
    this.dirty = false;
    // Reclaim only after publishing the complete new generation. An interrupted
    // collection leaves unreachable chunks until the next successful checkpoint.
    await this.client
      .query('DELETE FROM gaia_code_replica_chunks WHERE cluster=$1 AND NOT (id=ANY($2::text[]))', [
        this.cluster,
        [...used],
      ])
      .catch(() => console.warn('Code checkpoint cleanup deferred'));
  }

  // A background model turn inherits the admitted request's write generation.
  retain() {
    requireCode(this.writers > 0 && this.dirty, 'Code operation requires replica admission', 503);
    this.writers++;
    return () => this.leave();
  }

  private leave() {
    return this.exclusive(async () => {
      if (--this.writers === 0) await this.checkpoint();
    });
  }

  // A partial upload is a local retry cursor, not a completed attachment.
  // Serialize staging with checkpoints. A new host may ask the client to
  // resend from zero. Only the final part returns a durable file receipt.
  async stagePartialUpload<T>(append: () => T) {
    return this.exclusive(() => {
      this.active();
      requireCode(!this.uncertain, 'Restart the Code coordinator to confirm the volume generation', 503);
      return append();
    });
  }

  async write<T>(work: () => T | Promise<T>) {
    await this.exclusive(async () => {
      await this.mark();
      this.writers++;
    });
    try {
      this.active();
      return await work();
    } finally {
      await this.leave();
    }
  }
}
