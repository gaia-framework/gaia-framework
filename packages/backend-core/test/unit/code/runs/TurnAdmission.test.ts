import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMInfo } from '../../../../src/core/domain/models/llms/LLMInfo.js';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';

const owner = 'alice';
const targetId = 'demo';
const model = { id: 'fixture', inputModalities: ['image'] } as LLMInfo;

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

describe('Code turn admission', () => {
  let directory: string;
  let host: CodeHost;
  let launches: number;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'gaia-code-admission-'));
    const path = join(directory, 'settings.json');
    const target = { id: targetId, name: 'Demo', users: [owner], branch: 'main', source: directory };
    writeFileSync(
      path,
      JSON.stringify({
        enabled: true,
        directory,
        image: 'test@sha256:' + 'a'.repeat(64),
        model: model.id,
        targets: [target],
      }),
    );

    host = new CodeHost(path);
    host.reasoning.modelInfo = async () => model;
    Object.defineProperty(host.media, 'enabled', { value: () => true });
    launches = 0;
    host['perform'] = async () => {
      launches++;
    };
  });

  afterEach(() => {
    host.journal.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function upload() {
    const id = randomUUID();
    host.media.upload(owner, {
      id,
      name: 'map.png',
      size: 1,
      mimeType: 'image/png',
      offset: 0,
      data: 'YQ==',
    });
    return id;
  }

  async function request(kind: 'create' | 'turns' | 'queue') {
    const attachmentIds = [upload(), upload()];
    const body = { attachmentIds, requestId: 'with-files', prompt: 'Compare these images' };
    if (kind === 'create') {
      return { id: undefined, body: { ...body, targetId } };
    }

    const initial = { requestId: 'seed', targetId, prompt: 'Start' };
    const seed = await host.mutate(owner, undefined, 'create', initial, true);
    if (kind === 'queue') return { id: seed.id, body: { ...body, attempt: seed.attempt } };

    host['jobs'].delete(seed.id);
    const row = host.read(owner, seed.id);
    row.state = 'review';
    host.journal.save(row);
    return { id: row.id, body: { ...body, version: row.version } };
  }

  for (const kind of ['create', 'turns', 'queue'] as const) {
    it(kind + ' rolls back the files, receipt and job, then accepts one retry', async () => {
      const { id, body } = await request(kind);
      const submit = () => host.mutate(owner, id, kind, body, true);
      const previous = id ? host.read(owner, id) : undefined;
      const before = launches;

      // Events are written after files, receipts, archive rows and the job snapshot.
      host.journal.db.exec(`
        CREATE TEMP TRIGGER fail_admission BEFORE INSERT ON events
        BEGIN SELECT RAISE(ABORT, 'Cannot save event'); END;
      `);
      await assert.rejects(submit(), /Cannot save event/);
      host.journal.db.exec('DROP TRIGGER fail_admission');

      assert.equal(launches, before);
      assert.equal(host['jobs'].size, kind === 'queue' ? 1 : 0);
      if (id) assert.deepEqual(host.read(owner, id), previous);
      if (id && kind === 'queue') assert.equal(host['jobs'].get(id)!.row.queuedPrompt, undefined);
      assert.equal(host.journal.prior(owner, body.requestId, ''), undefined);
      assert.equal(host.media.store.select(owner, body.attachmentIds).length, 2);

      const saved = await submit();
      const retry = await submit();
      assert.equal(retry.id, saved.id);
      assert.equal(retry.version, saved.version);
      assert.equal(launches, before + (kind === 'queue' ? 0 : 1));
      const task = host.read(owner, saved.id);
      const files = kind === 'queue' ? task.queuedAttachments : task.history.at(-1)?.attachments;
      assert.deepEqual(files?.map((file) => file.id), body.attachmentIds);
      for (const file of body.attachmentIds) {
        assert.equal(host.media.store.find(owner, task.id, file).task, task.id);
      }
    });

    it(kind + ' replays if another request binds the files during model lookup', async () => {
      const { id, body } = await request(kind);
      const before = launches;
      const first = barrier();
      const entered = barrier();
      host.reasoning.modelInfo = async () => {
        entered.release();
        await first.wait;
        return model;
      };

      const slow = host.mutate(owner, id, kind, body, true);
      await entered.wait;
      host.reasoning.modelInfo = async () => model;
      const saved = await host.mutate(owner, id, kind, body, true);
      first.release();
      const replay = await slow;

      assert.equal(replay.id, saved.id);
      assert.equal(replay.version, saved.version);
      assert.equal(launches, before + (kind === 'queue' ? 0 : 1));
      const changed = { ...body, prompt: 'Different' };
      await assert.rejects(host.mutate(owner, id, kind, changed, true), { status: 409 });
    });
  }

  it('rechecks the receipt after permissions are verified for concurrent follow-ups', async () => {
    const { id, body } = await request('turns');
    const data = { ...body, permissions: { autoApprove: true, debug: false } };
    host.sessionTools = () => ['code_workspace'];
    const submit = () => host.mutate(owner, id, 'turns', data, true, undefined, { verifySession: async () => {} });
    const [first, second] = await Promise.all([submit(), submit()]);
    assert.equal(first.attempt, second.attempt);
    assert.equal(launches, 2);
    assert.equal(host.read(owner, first.id).history.length, 2);
  });

  it('does not reserve a queue slot or consume uploads when authorization changes during lookup', async () => {
    const { id, body } = await request('queue');
    const revalidate = async () => {
      throw new Error('Authorization changed');
    };

    await assert.rejects(
      host.mutate(owner, id, 'queue', body, true, undefined, { revalidate }),
      /Authorization changed/,
    );
    assert.equal(host.journal.prior(owner, body.requestId, ''), undefined);
    assert.equal(host.media.store.select(owner, body.attachmentIds).length, 2);
    assert.ok(id);
    assert.equal(host.read(owner, id).queuedPrompt, undefined);
    const saved = await host.mutate(owner, id, 'queue', body, true);
    assert.equal(saved.queuedPrompt, body.prompt);
  });
});
