import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalRepository } from '../../../../src/infrastructure/code/workspace/LocalRepository.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Local Agent workspace verification', () => {
  let session: ReturnType<typeof managedSession>;

  beforeEach(() => {
    session = managedSession();
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('checks the edited tree and refuses to attach that check to a later revision', async () => {
    const { row, dir } = session;
    const local = { handle: 'demo', label: 'Test', deviceId: 'pc', keyFile: join(dir, 'key'), revision: '1' };
    writeFileSync(local.keyFile, Buffer.alloc(32));
    let revision = 'initial';
    const checked: string[] = [];
    const service = {
      async invoke(_owner: string, request: { payload: { body: string } }) {
        const { op, args } = JSON.parse(request.payload.body);
        if (op === 'edit') revision = 'edited';
        if (op === 'check') checked.push(args[0]);
        const result = { tree: revision, review: { revision }, check: { name: 'test', output: 'ok', status: 'passed' } };
        return { accepted: true, result: result[op as keyof typeof result] };
      },
    } as unknown as ConstructorParameters<typeof LocalRepository>[2];
    const repo = new LocalRepository(row, local, service, () => {});
    await repo.tree();
    await repo.edit('notes.txt', 'hello', 'new');
    const check = await repo.check(new AbortController().signal);
    assert.deepEqual(checked, ['edited']);
    assert.equal((await repo.review([check])).revision, 'edited');
    revision = 'external-change';
    await assert.rejects(repo.review([check]), { status: 409 });
  });

  it('does not dispatch a shell action to a registered folder without an approved check', async () => {
    const { host, job } = session.groupFixture();
    try {
      const grant = host.authorize(job.row);
      grant.local = { handle: 'demo', label: 'Test', deviceId: 'pc', revision: '1', registeredFolder: true };
      grant.test = '';
      host.authorize = () => grant;
      let count = 0;
      job.repo.tree = () => Promise.resolve('edited');
      job.repo.check = async () => {
        count++;
        return { name: 'Approved check', status: 'passed', output: '' };
      };
      assert.equal(await host['checkTurn'](job), undefined);
      assert.equal(count, 0);
      grant.test = 'Local Agent check';
      assert.equal((await host['checkTurn'](job))?.status, 'passed');
      assert.equal(count, 1);
    } finally {
      host.journal.close();
    }
  });
});
