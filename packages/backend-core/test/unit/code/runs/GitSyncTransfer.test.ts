import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalRepository } from '../../../../src/infrastructure/code/workspace/LocalRepository.js';
import { gitDigest } from '@gaia-framework/action-executor-core/checkout';
import { GitTransfers } from '../../../../src/infrastructure/code/workspace/GitTransfers.js';
import { GithubRepositoryReader } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('GitHub sync over the Local Agent command channel', () => {
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const pack = Buffer.alloc(5 * 1024 * 1024 + 1, 0x45);
  const cases = {
    success: 'dispatches only one signed manifest, with no Git bytes',
    mismatch: 'rejects a mismatched final digest',
    interrupted: 'identifies retryable range failures',
    rejected: 'does not treat an agent rejection as a transport interruption',
  };
  for (const [outcome, title] of Object.entries(cases)) {
    it(title, async () => {
      const { row, dir } = managedSession();
      try {
        Object.assign(row, { base, github: true, branch: 'feature/test', baseBranch: 'main' });
        const local = { deviceId: 'pc', handle: 'example', label: 'Computer', revision: '1', keyFile: join(dir, 'key') };
        writeFileSync(local.keyFile, Buffer.alloc(32));
        const grant = { local, id: 'test', name: 'Test', test: 'true', branch: 'main', users: [row.owner],
          github: { account: true, paired: true, repository: 'example/calendar' } };
        const reader = new GithubRepositoryReader(grant, row);
        const path = join(dir, 'source.pack');
        writeFileSync(path, pack);
        reader.withSyncSource = async (_, use) => use({ directory: dir, pack: async () => path });
        let received = 0;
        let runs = 0;
        const service = {
          async invoke(_owner: string, command: { payload: { body: string } }) {
            assert.ok(Buffer.byteLength(JSON.stringify(command)) < 2000);
            const { op, args, task } = JSON.parse(command.payload.body);
            assert.equal(task.review, runs ? base : undefined);
            if (op === 'syncGithub') {
              const status = ++runs === 1 ? 'needs-pack' : 'preview';
              return { accepted: true, result: { source: head, status, revision: base } };
            }
            assert.equal(op, 'syncGithubStream');
            const [manifest] = args;
            assert.equal(manifest.repository, grant.github.repository);
            assert.equal(manifest.source, head);
            assert.equal(manifest.size, pack.length);
            assert.equal(manifest.digest, gitDigest(pack));
            assert.equal(manifest.data, undefined);
            received++;
            if (outcome === 'interrupted') return { accepted: false, transferInterrupted: true };
            if (outcome === 'rejected') return { accepted: false };
            return { accepted: true, result: {
              size: pack.length, digest: outcome === 'mismatch' ? '0'.repeat(64) : manifest.digest,
            } };
          },
        } as unknown as ConstructorParameters<typeof LocalRepository>[2];
        const repo = new LocalRepository(row, local, service, () => {}, { grant, publisher: () => assert.fail(), transfers: new GitTransfers() });
        const preview = repo.sync('pull', {}, async () => {}, { head, reader, signal: new AbortController().signal });
        if (outcome === 'success') assert.equal((await preview).status, 'preview');
        else if (outcome === 'mismatch') await assert.rejects(preview, /Git transfer unavailable/);
        else await assert.rejects(preview, { status: outcome === 'interrupted' ? 503 : 409 });
        assert.equal(received, 1);
        assert.equal(runs, outcome === 'success' ? 2 : 1);
        assert.equal(row.base, base);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('cancels before issuing a transfer command and releases the scratch file', async () => {
    const { dir } = managedSession();
    try {
      const path = join(dir, 'cancel.pack');
      writeFileSync(path, pack);
      const transfers = new GitTransfers();
      await assert.rejects(transfers.exchange(path, 'pull', {
        signal: AbortSignal.abort(), key: Buffer.alloc(32), authorize: () => {}, start: async () => assert.fail(),
      }), { name: 'AbortError' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads large Unicode reviews and branch lists over signed requests and rejects a reordered page', async () => {
    const { row, dir } = managedSession();
    try {
      const local = { deviceId: 'pc', handle: 'example', label: 'Computer', revision: '1', keyFile: join(dir, 'key') };
      writeFileSync(local.keyFile, Buffer.alloc(32));
      const review = { base, revision: head, diff: '週'.repeat(9000), files: [], checks: [], truncated: false };
      const listing = { branches: Array.from({ length: 499 }, (_, i) => 'feature/calendar-recurrence-update-' + i), truncated: false };
      let bytes = Buffer.from(JSON.stringify(review));
      let operation = 'review';
      let id = '';
      let invalid = false;
      const service = {
        async invoke(_owner: string, command: { payload: { body: string } }) {
          const { op, nonce, args, chunkedReply } = JSON.parse(command.payload.body);
          const size = 9 * 1024;
          const count = Math.ceil(bytes.length / size);
          if (op === operation) {
            assert.equal(chunkedReply, true);
            id = nonce;
            return { accepted: true, chunk: { count, index: 0, data: bytes.toString('base64', 0, size) } };
          }
          assert.equal(op, 'readChunk');
          assert.equal(chunkedReply, undefined);
          assert.notEqual(nonce, id);
          assert.deepEqual(args.slice(0, 2), [operation, id]);
          const index = args[2];
          const data = bytes.toString('base64', index * size, (index + 1) * size);
          return { accepted: true, result: { index: invalid ? 0 : index, count, data } };
        },
      } as unknown as ConstructorParameters<typeof LocalRepository>[2];
      const repo = new LocalRepository(row, local, service, () => {});
      assert.deepEqual(await repo.review(), review);
      invalid = true;
      await assert.rejects(repo.review(), { status: 409 });

      invalid = false;
      operation = 'branches';
      bytes = Buffer.from(JSON.stringify(listing));
      assert.ok(bytes.length > 16384);
      assert.deepEqual(await repo.branches(), listing);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
