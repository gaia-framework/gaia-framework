import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalRepository } from '../../../../src/infrastructure/code/workspace/LocalRepository.js';
import { publicationChunks, sendGithubPack } from '../../../../src/infrastructure/code/workspace/GithubTransfer.js';
import { GithubRepositoryReader } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('GitHub sync over the Local Agent command channel', () => {
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const pack = Buffer.alloc(5 * 1024 * 1024 + 1, 0x45);
  for (const interrupted of [false, true]) {
    it(interrupted ? 'stops on an out-of-sequence acknowledgement' : 'fits large updates into the default event budget', async () => {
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
        const received: Buffer[] = [];
        let runs = 0;
        const service = {
          async invoke(_owner: string, command: { payload: { body: string } }) {
            assert.ok(Buffer.byteLength(JSON.stringify(command)) < 16384);
            const { op, args } = JSON.parse(command.payload.body);
            if (op === 'tree') return { accepted: true, result: base };
            if (op === 'syncGithub') {
              const status = ++runs === 1 ? 'needs-pack' : 'preview';
              return { accepted: true, result: { source: head, status } };
            }
            assert.equal(op, 'syncGithubPack');
            const [chunk] = args;
            assert.equal(chunk.index, received.length);
            assert.equal(chunk.repository, grant.github.repository);
            assert.equal(chunk.source, head);
            received.push(Buffer.from(chunk.data, 'base64'));
            return { accepted: true, result: {
              received: interrupted ? 0 : received.length, complete: received.length === chunk.count,
            } };
          },
        } as unknown as ConstructorParameters<typeof LocalRepository>[2];
        const repo = new LocalRepository(row, local, service, () => {}, { grant, publisher: () => assert.fail() });
        const preview = repo.sync('pull', {}, async () => {}, { head, reader, signal: new AbortController().signal });
        if (interrupted) {
          await assert.rejects(preview, /update interrupted/);
          assert.equal(received.length, 1);
          assert.equal(runs, 1);
        } else {
          assert.equal((await preview).status, 'preview');
          assert.ok(received.length > 512);
          assert.deepEqual(Buffer.concat(received), pack);
          assert.equal(runs, 2);
        }
        assert.equal(row.base, base);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('stops reading the disk pack on cancellation and releases the file', async () => {
    const { dir } = managedSession();
    try {
      const path = join(dir, 'cancel.pack');
      writeFileSync(path, pack);
      const abort = new AbortController();
      await assert.rejects(sendGithubPack(path, abort.signal, async part => {
        assert.equal(part.index, 0);
        abort.abort();
        return { received: 1, complete: false };
      }), { name: 'AbortError' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects reordered or malformed publication packets and midstream downgrades', async () => {
    const first = { index: 0, count: 2, data: Buffer.alloc(9 * 1024).toString('base64') };
    for (const invalid of [first, { ...first, index: 1, count: 3 }, { ...first, index: 1, data: '!' }, first.data]) {
      const chunks = publicationChunks(async request => request.index ? invalid : first);
      assert.equal((await chunks.next()).done, false);
      await assert.rejects(chunks.next(), { status: 409 });
    }
  });

  it('cancels publication without requesting another packet', async () => {
    const abort = new AbortController();
    const chunks = publicationChunks(async ({ index }) => {
      assert.equal(index, 0);
      return { index, count: 10, data: Buffer.alloc(9 * 1024).toString('base64') };
    }, abort.signal);
    assert.equal((await chunks.next()).done, false);
    abort.abort();
    await assert.rejects(chunks.next(), { name: 'AbortError' });
  });

  it('reads one immutable Unicode review over multiple signed requests and rejects a reordered page', async () => {
    const { row, dir } = managedSession();
    try {
      const local = { deviceId: 'pc', handle: 'example', label: 'Computer', revision: '1', keyFile: join(dir, 'key') };
      writeFileSync(local.keyFile, Buffer.alloc(32));
      const review = { base, revision: head, diff: '週'.repeat(9000), files: [], checks: [], truncated: false };
      const bytes = Buffer.from(JSON.stringify(review));
      let id = '';
      let invalid = false;
      const service = {
        async invoke(_owner: string, command: { payload: { body: string } }) {
          const { op, nonce, args, chunkedReply } = JSON.parse(command.payload.body);
          const size = 9 * 1024;
          const count = Math.ceil(bytes.length / size);
          if (op === 'review') {
            assert.equal(chunkedReply, true);
            id = nonce;
            return { accepted: true, chunk: { count, index: 0, data: bytes.toString('base64', 0, size) } };
          }
          assert.equal(op, 'readChunk');
          assert.equal(chunkedReply, undefined);
          assert.notEqual(nonce, id);
          assert.deepEqual(args.slice(0, 2), ['review', id]);
          const index = args[2];
          const data = bytes.toString('base64', index * size, (index + 1) * size);
          return { accepted: true, result: { index: invalid ? 0 : index, count, data } };
        },
      } as unknown as ConstructorParameters<typeof LocalRepository>[2];
      const repo = new LocalRepository(row, local, service, () => {});
      assert.deepEqual(await repo.review(), review);
      invalid = true;
      await assert.rejects(repo.review(), { status: 409 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
