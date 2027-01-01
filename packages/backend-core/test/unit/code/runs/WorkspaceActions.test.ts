import { startActivity } from '../../../../src/modules/code/domain/Activity.js';
import { SharedEdits } from '../../../../src/infrastructure/code/agents/SharedEdits.js';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalRepository } from '../../../../src/infrastructure/code/workspace/LocalRepository.js';
import { CodeError } from '../../../../src/modules/code/domain/Session.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Workspace Actions', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let row: typeof session.row;
  let conversationHost: typeof session.conversationHost;
  let groupFixture: typeof session.groupFixture;

  beforeEach(() => {
    session = managedSession();
    ({ row, conversationHost, groupFixture } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('recovers only a confirmed Local Agent file miss after rechecking permission', async () => {
    const local = { handle: 'test', label: 'QA', deviceId: 'test', keyFile: join(session.dir, 'key'), revision: '1' };
    writeFileSync(local.keyFile, Buffer.alloc(32));
    let unavailable = true;
    let authorized = true;
    let revoke = false;
    const service = {
      async invoke() {
        if (revoke) authorized = false;
        return { accepted: false, fileUnavailable: unavailable };
      },
    } as unknown as ConstructorParameters<typeof LocalRepository>[2];
    const repository = new LocalRepository(row, local, service, () => {
      if (!authorized) throw new CodeError(403, 'Revoked');
    });
    const read = () => repository.file('schedule.txt');
    await assert.rejects(read(), { status: 404, message: 'File unavailable' });
    await assert.rejects(repository.entries(), { status: 409 });
    unavailable = false;
    await assert.rejects(read(), { status: 409 });
    unavailable = true;
    revoke = true;
    await assert.rejects(read(), { status: 403, message: 'Revoked' });
  });

  it('guides the lead past empty searches and rejects a duplicate worker create without replaying the write', async () => {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    row.history[0].activity = startActivity('attempt');
    const repo = host.repository(row);
    const writes: string[] = [];
    repo.page = async () => ({ files: writes.length ? ['sunrise.txt'] : [] });
    repo.edit = async (_path, content) => {
      writes.push(content);
    };
    repo.file = async (path) => ({ path, content: 'Morning', revision: 'first' });
    const edits = new SharedEdits(row, repo, () => {}, {}, async () => true, () => {});
    const job = { row, repo, abort: new AbortController(), side: false, edits };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);

    const tool = (action: string, path: string, revision = '') =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId: 'run',
        args: { action, path, content: '', revision },
      });
    try {
      const empty = await tool('list', 'sun');
      assert.match(JSON.stringify(empty), /No matching files.*assign the workers/);
      await edits.draft('worker', { action: 'write', path: 'sunrise.txt', content: 'Morning', revision: 'new' });
      assert.deepEqual(await tool('list', 'sun'), ['sunrise.txt']);
      for (const revision of ['new', '1', '', 'first']) {
        const duplicate = await tool('write', 'sunrise.txt', revision);
        assert.match(JSON.stringify(duplicate), /already applied/);
      }
      assert.deepEqual(writes, ['Morning']);
      assert.equal(edits.hasApplied('unrelated.txt'), false);

      await tool('read', 'sunrise.txt');
      assert.deepEqual(await tool('write', 'sunrise.txt', 'first'), { saved: true });
      assert.deepEqual(writes, ['Morning', '']);
      assert.match(JSON.stringify(await tool('write', 'sunrise.txt', 'first')), /already applied/);
      assert.equal(writes.length, 2);
    } finally {
      await edits.close();
      host.journal.close();
    }
  });

  it('can recover from a dictated filename without reading another file under the same approval', async () => {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    const repo = host.repository(row);
    const job = { row, repo, abort: new AbortController(), side: false };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    const reads: string[] = [];
    repo.file = async (path) => {
      reads.push(path);
      if (path === 'movie.mp4') throw new CodeError(422, 'Binary or large file');
      if (path === 'hello dot js') throw new CodeError(404, 'File unavailable');
      throw new CodeError(403, 'Access denied');
    };
    const read = (path: string) =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId: 'run',
        args: { action: 'read', content: '', path, revision: '' },
      });
    try {
      row.history[0].activity = startActivity('attempt');
      const feedback = await read('hello dot js');
      assert.match(JSON.stringify(feedback), /Use list/);
      assert.deepEqual(reads, ['hello dot js']);
      assert.match(JSON.stringify(await read('movie.mp4')), /256 KiB/);
      const refusedWrite = (path: string) => host['executeWorkspace']({
        actor: 'agent', conversation: 'conversation', runId: 'run',
        args: { action: 'write', content: 'do not create', path, revision: '' },
      });
      assert.partialDeepStrictEqual(await refusedWrite('hello dot js'), { saved: false });
      assert.match(JSON.stringify(await refusedWrite('movie.mp4')), /256 KiB/);
      await assert.rejects(refusedWrite('hello.js'), /Access denied/);
      await assert.rejects(read('hello.js'), /Access denied/);
    } finally {
      host.journal.close();
    }
  });

  it('allows a corrected report after a provider omits content without changing the active run', async () => {
    const { host, tool } = groupFixture();
    const job = host['jobs'].get('conversation')!;
    const activity = startActivity('attempt');
    row.history[0].activity = activity;
    const report = (runId: string) =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId,
        args: JSON.parse('{"action":"report","path":"","revision":""}'),
      });
    try {
      await assert.rejects(report('stale'), /Run mismatch/);
      assert.equal(activity.entries.length, 0);
      const feedback = await report('run');
      assert.partialDeepStrictEqual(feedback, { received: false, status: 'invalid' });
      assert.match(JSON.stringify(feedback), /Retry report.*content/);
      assert.equal(job.summary, undefined);
      assert.equal(activity.entries.at(-1)?.state, 'failed');
      assert.deepEqual(await tool('report', 'Corrected answer'), { received: true });
      assert.equal(job.summary, 'Corrected answer');
      assert.equal(activity.entries.at(-1)?.state, 'completed');
      assert.equal(row.state, 'running');
      assert.equal(row.history.length, 1);
    } finally {
      host.journal.close();
    }
  });

  it('keeps the previous summary when a later report is blank or too long', async () => {
    const { host, tool } = groupFixture();
    const job = host['jobs'].get('conversation')!;
    const answer = 'a'.repeat(4000);
    try {
      assert.deepEqual(await tool('report', answer), { received: true });
      for (const invalid of ['', ' \n\t', answer + 'x']) {
        assert.partialDeepStrictEqual(await tool('report', invalid), { received: false, status: 'invalid' });
        assert.equal(job.summary, answer);
      }
    } finally {
      host.journal.close();
    }
  });

  it('serializes concurrent workspace calls and settles a failed call independently', async () => {
    const { host, tool, job } = groupFixture();
    const order: string[] = [];
    job.repo.file = async (path) => {
      order.push('start ' + path);
      await new Promise<void>((resolve) => setImmediate(resolve));
      order.push('finish ' + path);
      if (path === 'denied') throw new CodeError(403, 'Access denied');
      return { path, content: path, revision: '1' };
    };
    try {
      const results = await Promise.all([
        tool('read', '', 'one'),
        assert.rejects(tool('read', '', 'denied'), /Access denied/),
        tool('read', '', 'two'),
      ]);
      assert.deepEqual(order, [
        'start one',
        'finish one',
        'start denied',
        'finish denied',
        'start two',
        'finish two',
      ]);
      assert.deepEqual(results[0], { path: 'one', content: 'one', revision: '1' });
      assert.deepEqual(results[2], { path: 'two', content: 'two', revision: '1' });
    } finally {
      host.journal.close();
    }
  });

  for (const change of ['abort', 'attempt', 'permissions', 'replacement'] as const) {
    it('rejects a waiting workspace call after ' + change, async () => {
      const { host, tool, job } = groupFixture();
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reading = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const reads: string[] = [];
      job.repo.file = async (path) => {
        reads.push(path);
        entered();
        await held;
        return { path, content: path, revision: '1' };
      };
      const active = tool('read', '', 'active');
      try {
        await reading;
        const waiting = tool('read', '', 'waiting');
        if (change === 'abort') {
          job.abort.abort();
          // A stopped job must not wait on a slow first tool to cancel the rest.
          await assert.rejects(waiting, { name: 'AbortError' });
        } else {
          if (change === 'attempt') job.row.attempt = 'next';
          if (change === 'permissions') Object.assign(job, { authority: 'expired' });
          if (change === 'replacement') host['jobs'].set('conversation', { ...job });
          release();
          await assert.rejects(
            waiting,
            change === 'permissions' ? /Account permissions changed/ : /Code run ended/,
          );
        }
        assert.deepEqual(reads, ['active']);
      } finally {
        release();
        await active;
        host.journal.close();
      }
    });
  }
});
