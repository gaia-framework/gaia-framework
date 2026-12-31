import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CallArchive } from '../../../../../src/infrastructure/code/speech/archive/CallArchive.js';
import type { Recording } from '../../../../../src/infrastructure/code/speech/VoiceCall.js';

function line(id: string, speaker: 'user' | 'assistant', pcm?: Buffer): Recording {
  return {
    message: { id, speaker, text: 'Reply ' + id, at: '2026-01-01T00:00:00Z', clip: !!pcm },
    pcm,
  };
}

describe('Code voice archive', () => {
  let db: DatabaseSync;
  let archive: CallArchive;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL);
      INSERT INTO jobs VALUES ('one', 'owner'), ('two', 'owner'), ('three', 'guest');
    `);
    archive = new CallArchive(db);
  });

  afterEach(() => db.close());

  it('opens an earlier archive without inventing groups and persists new call boundaries', () => {
    db.exec(`
      DROP TABLE code_voice_messages;
      CREATE TABLE code_voice_messages (
        id TEXT PRIMARY KEY, job TEXT, owner TEXT, speaker TEXT, text TEXT, created TEXT, audio BLOB
      );
      INSERT INTO code_voice_messages VALUES ('old','one','owner','user','Earlier','2026-01-01',NULL);
    `);
    const migrated = new CallArchive(db);
    const first = line('first', 'assistant');
    const second = line('second', 'assistant', Buffer.from([1, 2]));
    Object.assign(first.message, { callId: 'a', kind: 'status' });
    Object.assign(second.message, { callId: 'b', kind: 'speech' });
    migrated.save('owner', 'one', [first, second]);

    const restored = new CallArchive(db).history('owner', 'one').messages;
    assert.equal(restored.length, 3);
    assert.equal('callId' in restored[0], false);
    assert.deepEqual(restored.slice(1), [first.message, second.message]);
  });

  it('keeps unknown optional metadata out of the transcript and rejects an invalid speaker', () => {
    archive.save('owner', 'one', [line('test', 'user')]);
    db.exec("UPDATE code_voice_messages SET kind='unknown',call_id='' WHERE id='test'");
    assert.deepEqual(archive.history('owner', 'one').messages, [line('test', 'user').message]);

    db.exec("UPDATE code_voice_messages SET speaker='unknown' WHERE id='test'");
    assert.throws(() => archive.history('owner', 'one'), { status: 500 });
  });

  it('preserves order and replays only the original assistant audio as mono PCM16 WAV', () => {
    const pcm = Buffer.from([4, 3, 2, 1]);
    archive.save('owner', 'one', [
      line('z', 'user', Buffer.from([7, 8])),
      line('b', 'assistant', pcm),
      line('a', 'assistant'),
    ]);
    assert.deepEqual(
      archive.history('owner', 'one').messages.map(({ id, clip }) => [id, clip]),
      [
        ['z', false],
        ['b', true],
        ['a', false],
      ],
    );
    const raw = db.prepare('SELECT audio FROM code_voice_messages WHERE id=?').get('z');
    assert.equal(raw?.audio, null);
    for (const id of ['a', 'z']) assert.throws(() => archive.replay('owner', 'one', id), { status: 404 });

    const clip = archive.replay('owner', 'one', 'b');
    assert.equal(clip.mimeType, 'audio/wav');
    assert.equal(clip.parts, 1);
    const wav = Buffer.from(clip.audio, 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 24_000);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.readUInt32LE(40), pcm.length);
    assert.deepEqual(wav.subarray(44), pcm);
  });

  it('pages across timestamp ties with a task-scoped cursor and no duplicate clips', () => {
    archive.save(
      'owner',
      'one',
      Array.from({ length: 181 }, (_, i) => line(String(i), 'user')),
    );
    const page = archive.history('owner', 'one');
    assert.equal(page.before, '101');
    assert.equal(page.messages.length, 80);
    const middle = archive.history('owner', 'one', { before: page.before });
    assert.equal(middle.before, '21');
    assert.equal(middle.after, '100');
    const first = archive.history('owner', 'one', { before: middle.before });
    assert.equal(first.messages.length, 21);
    assert.equal(first.before, undefined);
    assert.deepEqual(archive.history('owner', 'one', { after: first.after }), middle);
    assert.throws(() => archive.history('owner', 'two', { before: middle.before }), { status: 404 });
    assert.throws(() => archive.history('guest', 'one', { before: middle.before }), { status: 404 });
    assert.throws(() => archive.history('owner', 'one', { limit: '100000' }), { status: 400 });
  });

  it('keeps recordings scoped to their owner and task, and removes only the deleted task', () => {
    const pcm = Buffer.from([0, 1]);
    archive.save('owner', 'one', [line('original', 'assistant', pcm)]);
    archive.save('owner', 'two', [line('other', 'assistant', pcm)]);
    archive.save('guest', 'three', [line('guest', 'assistant', pcm)]);
    assert.deepEqual(archive.history('guest', 'one').messages, []);
    assert.throws(() => archive.replay('guest', 'one', 'original'), { status: 404 });
    assert.throws(() => archive.replay('owner', 'two', 'original'), { status: 404 });

    db.prepare('DELETE FROM jobs WHERE id=?').run('one');
    assert.deepEqual(archive.history('owner', 'one').messages, []);
    assert.throws(() => archive.replay('owner', 'one', 'original'), { status: 404 });
    assert.deepEqual(
      archive.history('owner', 'two').messages.map(({ id }) => id),
      ['other'],
    );
    assert.deepEqual(
      archive.history('guest', 'three').messages.map(({ id }) => id),
      ['guest'],
    );
  });
});
