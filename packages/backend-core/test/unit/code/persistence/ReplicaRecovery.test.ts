import { captureVolume, restoreVolume } from '../../../../src/modules/code/infrastructure/replication/VolumeSnapshot.js';
import { randomBytes, createCipheriv } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { Journal } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Replica Recovery', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('rejects missing or malformed replication settings before creating a local directory', async () => {
    const directory = join(dir, 'new-volume');
    const file = join(dir, 'code.json');
    for (const [settings, reason] of [
      [{ requireSynchronousReplica: 'yes' }, /Invalid Code configuration/],
      [{ requireSynchronousReplica: true }, /requires replicated Code storage/],
      [{ requireSynchronousReplica: true, replicateStorage: true }, /requires a coordinator/],
    ] as const) {
      writeFileSync(file, JSON.stringify({ enabled: true, directory, targets: [], ...settings }));
      await assert.rejects(
        CodeHost.open(file, async () => 'owner'),
        reason,
      );
      assert(!existsSync(directory));
    }
  });

  it('reuses unchanged pack blocks across epochs and rejects missing or substituted blocks', async () => {
    const journal = new Journal(dir);
    const key = randomBytes(32),
      context = Buffer.from('after');
    const chunks = new Map<string, Buffer>();
    const store = {
      put: async (id: string, seal: () => Promise<Buffer>) => {
        if (!chunks.has(id)) chunks.set(id, await seal());
      },
      get: async (id: string) => chunks.get(id)!,
    };
    try {
      mkdirSync(join(dir, 'test.git'));
      const bytes = randomBytes(5 * 1024 * 1024);
      writeFileSync(join(dir, 'test.git', 'test.pack'), bytes);
      await captureVolume(dir, journal.db, Buffer.from('before'), key, 'v', store);
      const first = chunks.size;
      assert.ok(first >= 4);
      journal.save(row);
      const current = await captureVolume(dir, journal.db, context, key, 'v', store);
      assert.equal(chunks.size, first + 1);
      const target = join(dir, 'restored');
      const [id, value] = [...chunks][1];
      const reload = () => restoreVolume(target, current, context, key, 'v', 'next', store);
      chunks.delete(id);
      await assert.rejects(reload());
      chunks.set(id, [...chunks.values()][1]);
      await assert.rejects(reload());
      assert.ok(!existsSync(target));
      chunks.set(id, value);
      await reload();
      assert.ok(readFileSync(join(target, 'test.git', 'test.pack')).equals(bytes));
    } finally {
      journal.close();
    }
  });
  it('restores a bounded v1 checkpoint before upgrading its format', async () => {
    const key = randomBytes(32),
      iv = randomBytes(12),
      context = Buffer.from('legacy');
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(context);
    const journal = new Journal(dir);
    journal.save(row);
    journal.close();
    const records = [['sessions.db', readFileSync(join(dir, 'sessions.db')).toString('base64')]];
    const data = Buffer.concat([
      iv,
      cipher.update(gzipSync(JSON.stringify(records))),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const dest = join(dir, 'old');
    await restoreVolume(dest, data, context, key, 'v', 'e', {
      get: async () => assert.fail('unexpected chunk'),
      put: async () => assert.fail('unexpected write'),
    });
    const restored = new Journal(dest);
    try {
      const interrupted = restored.get('alice', row.id);
      assert.equal(interrupted.state, 'blocked');
      assert.equal(interrupted.version, row.version + 1);
      assert.equal(interrupted.title, row.title);
    } finally {
      restored.close();
    }
  });
  it('binds storage to a volume and generation and restores WAL changes, never adjacent files', async () => {
    const j = new Journal(dir);
    const key = randomBytes(32),
      context = Buffer.from('cluster-volume-epoch');
    try {
      row.state = 'review';
      j.save(row);
      writeFileSync(join(dir, 'private-config.json'), 'excluded');
      const chunks = new Map<string, Buffer>();
      const store = {
        put: async (id: string, create: () => Promise<Buffer>) => {
          chunks.set(id, await create());
        },
        get: async (id: string) => chunks.get(id)!,
      };
      const data = await captureVolume(dir, j.db, context, key, 'v', store);
      const dest = join(dir, 'recovered');
      await assert.rejects(restoreVolume(dest, data, Buffer.from('other'), key, 'v', 'e', store));
      await assert.rejects(restoreVolume(dest, data, context, randomBytes(32), 'v', 'e', store));
      const tampered = Buffer.from(data);
      tampered[15] ^= 1;
      await assert.rejects(restoreVolume(dest, tampered, context, key, 'v', 'e', store));
      const part = [...chunks.values()][0];
      part[15] ^= 1;
      await assert.rejects(restoreVolume(dest, data, context, key, 'v', 'e', store));
      part[15] ^= 1;
      await restoreVolume(dest, data, context, key, 'v', 'e', store);
      const restored = new Journal(dest);
      try {
        assert.deepEqual(restored.get('alice', row.id), row);
        assert.throws(() => restored.get('other', row.id));
        assert.equal((await import('node:fs')).existsSync(join(dest, 'private-config.json')), false);
      } finally {
        restored.close();
      }
    } finally {
      j.close();
    }
  });
});
