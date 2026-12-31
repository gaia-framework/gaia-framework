import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { LLMInfo } from '../../../../src/core/domain/models/llms/LLMInfo.js';
import { CodeMedia } from '../../../../src/infrastructure/code/media/CodeMedia.js';
import { chunkSize, checkAttachments, uploadPart } from '../../../../src/modules/code/domain/Attachments.js';
import { CodeError, type Task } from '../../../../src/modules/code/domain/Session.js';
import { AttachmentStore } from '../../../../src/modules/code/infrastructure/persistence/AttachmentStore.js';

const model = { id: 'example', inputModalities: ['image'] } as LLMInfo;

function part(bytes: Buffer, offset = 0, id = randomUUID(), size = bytes.length) {
  return { id, name: 'answer.png', mimeType: 'image/png', size, offset, data: bytes.toString('base64') };
}

describe('Code attachment journal', () => {
  let db: DatabaseSync;
  let store: AttachmentStore;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    store = new AttachmentStore(db);
  });

  afterEach(() => db.close());

  it('restores an interrupted transfer, checks duplicate bytes and binds it once', () => {
    const first = part(Buffer.alloc(chunkSize), 0, randomUUID(), chunkSize + 1);
    const last = part(Buffer.from('X'), chunkSize, first.id, first.size);
    const receipt = store.append('owner', first);
    assert.equal(receipt.offset, chunkSize);
    assert.equal(receipt.attachment, undefined);
    assert.deepEqual(store.append('owner', first), receipt);
    assert.throws(
      () => store.append('owner', { ...first, data: Buffer.alloc(chunkSize, 1).toString('base64') }),
      CodeError,
    );
    assert.throws(() => store.select('owner', [first.id]), CodeError);
    assert.throws(() => store.append('other', last), CodeError);
    const restored = new AttachmentStore(db);
    const finished = restored.append('owner', last);
    const files = restored.select('owner', [first.id]);
    assert.deepEqual(files, [finished.attachment]);
    assert.throws(() => store.select('other', [first.id]), CodeError);
    assert.throws(() => store.select('owner', [first.id, first.id]), CodeError);
    store.bind('owner', 'task', files);
    assert.throws(() => store.bind('owner', 'another', files), CodeError);
    assert.throws(() => store.find('owner', 'another', first.id), CodeError);
    assert.equal(store.part('owner', first.id, chunkSize).toString(), 'X');
    store.complete('owner', 'task', first.id, 'media-id');
    assert.throws(() => store.part('owner', first.id, 0), CodeError);
    assert.deepEqual(store.append('owner', last), finished);
    store.discardPending('owner', 'task');
    assert.equal(store.find('owner', 'task', first.id).media, 'media-id');
  });

  it('removes abandoned and cancelled staging data without erasing another task', () => {
    const files = Array.from({ length: 3 }, () => part(Buffer.from('data')));
    for (const file of files) store.append('owner', file);
    for (const [i, file] of files.slice(0, 2).entries())
      store.bind('owner', String(i), store.select('owner', [file.id]));
    db.exec('UPDATE code_uploads SET changed=0');
    store.append('owner', part(Buffer.from('next')));
    store.discardPending('owner', '0');
    assert.throws(() => store.part('owner', files[0].id, 0), CodeError);
    assert.throws(() => store.part('owner', files[2].id, 0), CodeError);
    assert.equal(store.part('owner', files[1].id, 0).toString(), 'data');
  });

  it('never recycles a discarded turn attachment, even after reopening the journal', () => {
    const original = part(Buffer.from('file A'));
    store.append('owner', original);
    store.bind('owner', 'task', store.select('owner', [original.id]));
    store.discardPending('owner', 'task');
    store.discardPending('owner', 'task');

    const restored = new AttachmentStore(db);
    const replacement = part(Buffer.from('file B'), 0, original.id);
    assert.throws(() => restored.find('owner', 'task', original.id), { status: 404 });
    assert.throws(() => restored.append('owner', replacement), { status: 409 });
    assert.throws(() => restored.complete('owner', 'task', original.id, 'late'), { status: 409 });
    assert.throws(() => restored.select('owner', [original.id]), { status: 409 });

    restored.append('other', replacement);
    restored.bind('other', 'task', restored.select('other', [original.id]));
    assert.equal(restored.part('other', original.id, 0).toString(), 'file B');
  });

  it('retires legacy missing IDs in both visible and archived turns on upgrade', () => {
    const latest = part(Buffer.from('latest'));
    const old = part(Buffer.from('older'));
    const ready = part(Buffer.from('ready'));
    store.append('owner', ready);
    store.bind('owner', 'task', store.select('owner', [ready.id]));
    store.complete('owner', 'task', ready.id, 'saved-media');

    // Simulate an upload that reused an old ID before the upgrade but has
    // not yet been claimed by a new task.
    store.append('owner', latest);
    db.exec(`
      DROP TRIGGER code_upload_remove;
      DROP TABLE code_retired_uploads;
      CREATE TABLE jobs(owner TEXT,id TEXT,data TEXT);
      CREATE TABLE code_turns(job TEXT,body TEXT);
    `);
    const history = [{ attachments: [{ id: latest.id }, { id: ready.id }] }];
    db.prepare('INSERT INTO jobs VALUES(?,?,?)').run('owner', 'task', JSON.stringify({ history }));
    db.prepare('INSERT INTO code_turns VALUES(?,?)').run(
      'task',
      JSON.stringify({ attachments: [{ id: old.id }] }),
    );

    const restored = new AttachmentStore(db);
    assert.throws(() => restored.append('owner', latest), { status: 409 });
    assert.throws(() => restored.append('owner', old), { status: 409 });
    assert.throws(() => restored.part('owner', latest.id, 0), { status: 404 });
    assert.equal(restored.find('owner', 'task', ready.id).media, 'saved-media');
    assert.ok(restored.append('other', latest).attachment);
  });

  it('rolls back a partial bind and respects the enclosing job transaction', () => {
    const first = part(Buffer.from('one'));
    const second = part(Buffer.from('two'));
    store.append('owner', first);
    store.append('owner', second);
    const files = store.select('owner', [first.id, second.id]);
    const stale = { ...files[1], name: 'different.png' };
    assert.throws(() => store.bind('owner', 'task', [files[0], stale]), { status: 409 });
    assert.deepEqual(store.select('owner', [first.id, second.id]), files);

    db.exec('BEGIN IMMEDIATE');
    store.bind('owner', 'task', files);
    assert.equal(store.find('owner', 'task', first.id).task, 'task');
    db.exec('ROLLBACK');
    assert.deepEqual(store.select('owner', [first.id, second.id]), files);
  });

  it('keeps selected bytes stable during session revalidation and expiry sweeps', () => {
    const original = part(Buffer.from('file A'));
    store.append('owner', original);
    db.exec('UPDATE code_uploads SET changed=0');

    const selection = store.select('owner', [original.id]);
    store.append('owner', part(Buffer.from('sweep')));
    const replacement = part(Buffer.from('file B'), 0, original.id);
    assert.throws(() => store.append('owner', replacement), { status: 409 });

    store.bind('owner', 'task', selection);
    assert.equal(store.part('owner', original.id, 0).toString(), 'file A');
  });

  it('publishes the Media reference and releases bytes in a single transaction', () => {
    const file = part(Buffer.from('actual'));
    const receipt = store.append('owner', file);
    store.bind('owner', 'task', store.select('owner', [file.id]));
    assert.throws(() => store.complete('owner', 'wrong-task', file.id, 'media'), { status: 409 });
    assert.equal(store.part('owner', file.id, 0).toString(), 'actual');

    db.exec(`CREATE TRIGGER interrupt_cleanup BEFORE UPDATE OF bytes ON code_parts
             BEGIN SELECT RAISE(FAIL, 'cleanup interrupted'); END`);
    assert.throws(() => store.complete('owner', 'task', file.id, 'media'), /cleanup interrupted/);
    assert.equal(store.find('owner', 'task', file.id).media, null);
    assert.equal(store.part('owner', file.id, 0).toString(), 'actual');
    db.exec('DROP TRIGGER interrupt_cleanup');

    store.complete('owner', 'task', file.id, 'media');
    store.complete('owner', 'task', file.id, 'media');
    assert.throws(() => store.complete('owner', 'task', file.id, 'replacement'), { status: 409 });
    assert.equal(store.find('owner', 'task', file.id).media, 'media');
    assert.throws(() => store.part('owner', file.id, 0), { status: 404 });
    assert.deepEqual(store.append('owner', file), receipt);
  });

  it('repairs abandoned payloads from older journals without deleting resumable data or retry hashes', () => {
    const completed = part(Buffer.from('saved'));
    const pending = part(Buffer.from('pending'));
    const receipt = store.append('owner', completed);
    store.bind('owner', 'task', store.select('owner', [completed.id]));
    store.complete('owner', 'task', completed.id, 'media');
    store.append('owner', pending);

    db.prepare('UPDATE code_parts SET bytes=? WHERE id=?').run(Buffer.from('saved'), completed.id);
    db.prepare('INSERT INTO code_parts(owner,id,position,digest,bytes) VALUES(?,?,?,?,?)').run(
      'other',
      completed.id,
      0,
      'orphan',
      Buffer.from('orphan'),
    );

    const restored = new AttachmentStore(db);
    assert.throws(() => restored.part('other', completed.id, 0), { status: 404 });
    assert.throws(() => restored.part('owner', completed.id, 0), { status: 404 });
    assert.deepEqual(restored.append('owner', completed), receipt);
    assert.equal(restored.part('owner', pending.id, 0).toString(), 'pending');
  });

  it('counts bound reservations and commits expiry even if the next file still exceeds quota', () => {
    // Reserve four video uploads without allocating their full 512 MiB.
    const maximum = 128 * 1024 * 1024;
    for (let index = 0; index < 4; index++) {
      store.append('owner', {
        ...part(Buffer.alloc(4096), 0, randomUUID(), index === 0 ? maximum - 128 : maximum),
        name: 'clip.mp4',
        mimeType: 'video/mp4',
      });
    }
    const queued = part(Buffer.alloc(64));
    store.append('owner', queued);
    store.bind('owner', 'queued', store.select('owner', [queued.id]));
    for (let i = 0; i < 40; i++) store.append('owner', part(Buffer.from('X')));
    db.exec('UPDATE code_uploads SET changed=0 WHERE size=1');

    const extra = part(Buffer.alloc(128));
    assert.throws(() => store.append('owner', extra), { status: 413 });
    assert.equal(db.prepare('SELECT count(*) AS n FROM code_uploads WHERE size=1').get()?.n, 0);
    assert.equal(store.part('owner', queued.id, 0).length, 64);
    assert.ok(store.append('other', extra).attachment);
    store.discardPending('owner', 'queued');
    assert.ok(store.append('owner', extra).attachment);
  });

  it('applies the file-count limit across waiting tasks and frees each completed reservation', () => {
    const waiting = Array.from({ length: 200 }, () => part(Buffer.from('Y')));
    for (const file of waiting) {
      store.append('owner', file);
      store.bind('owner', 'task', store.select('owner', [file.id]));
    }
    const next = part(Buffer.from('Z'));
    assert.throws(() => store.append('owner', next), { status: 413 });
    store.complete('owner', 'task', waiting[0].id, 'media');
    assert.ok(store.append('owner', next).attachment);
  });

  it('validates format, data, names, offsets and provider limits before run admission', () => {
    const input = part(Buffer.from('X'));
    for (const change of [
      { name: '../image.png' },
      { mimeType: 'image/svg+xml' },
      { size: 0 },
      { size: 2 },
      { size: 30_000_000 },
      { data: 'bad==' },
      { data: '' },
      { id: 'bad' },
      { offset: -1 },
    ])
      assert.throws(() => uploadPart({ ...input, ...change }), CodeError);
    const { attachment } = uploadPart(input);
    assert.throws(() => checkAttachments([attachment]), CodeError);
    assert.throws(() => checkAttachments([attachment], { ...model, disabled: true }), CodeError);
    assert.throws(() => checkAttachments([{ ...attachment, mimeType: 'video/mp4' }], model), CodeError);
    assert.throws(
      () => checkAttachments([attachment], { ...model, inputLimits: { maxImages: 0 } }),
      CodeError,
    );
    checkAttachments([attachment], model);
  });

  it('advertises only enabled models, rejects disabled storage and isolates staged content', async () => {
    const catalog = { modelInfo: async (name: string) => (name === model.id ? model : undefined) };
    let enabled = false;
    const media = new CodeMedia(db, catalog, () => enabled);
    const file = part(Buffer.from('X'));
    assert.deepEqual(await media.capabilities([model.id]), {});
    assert.throws(() => media.upload('owner', file), CodeError);
    enabled = true;
    assert.deepEqual(await media.capabilities([model.id, 'unknown']), { example: ['image'] });
    media.upload('owner', file);
    await assert.rejects(media.prepare('owner', [file.id], 'unknown'), CodeError);
    const files = await media.prepare('owner', [file.id], model.id);
    store.bind('owner', 'task', files);
    const task = { id: 'task', owner: 'owner', actor: 'actor' } as Task;
    await assert.rejects(media.read(task, file.id, '0'), { status: 409 });
    await assert.rejects(media.read(task, file.id, '1'), { status: 416 });
    await assert.rejects(media.read({ ...task, owner: 'other' }, file.id, '0'), { status: 404 });
  });
});
