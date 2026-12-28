import type { DatabaseSync } from 'node:sqlite';
import type { Recording } from '../VoiceCall.js';
import { requireCode } from '../../../../modules/code/domain/Session.js';
import { type ClipMessage, wave } from './CallEvents.js';

export class CallArchive {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS code_voice_messages (
        id TEXT PRIMARY KEY,
        job TEXT NOT NULL,
        owner TEXT NOT NULL,
        speaker TEXT NOT NULL,
        text TEXT NOT NULL,
        created TEXT NOT NULL,
        audio BLOB,
        call_id TEXT,
        kind TEXT
      );
      CREATE INDEX IF NOT EXISTS code_voice_order ON code_voice_messages(owner,job,created);
      CREATE TRIGGER IF NOT EXISTS code_voice_cleanup AFTER DELETE ON jobs
        BEGIN DELETE FROM code_voice_messages WHERE job=OLD.id AND owner=OLD.owner; END;
    `);

    // Earlier archives contain no reliable call boundaries. Preserve them
    // as ungrouped history instead of guessing from timestamps.
    const columns = db.prepare('PRAGMA table_info(code_voice_messages)').all();
    if (!columns.some((column) => column.name === 'call_id')) {
      db.exec('ALTER TABLE code_voice_messages ADD COLUMN call_id TEXT');
    }
    if (!columns.some((column) => column.name === 'kind')) {
      db.exec('ALTER TABLE code_voice_messages ADD COLUMN kind TEXT');
    }
  }

  save(owner: string, task: string, rows: Recording[]) {
    const insert = this.db.prepare(`INSERT INTO code_voice_messages
      (id,job,owner,speaker,text,created,audio,call_id,kind) VALUES(?,?,?,?,?,?,?,?,?)`);
    for (const { message, pcm } of rows) {
      insert.run(
        message.id,
        task,
        owner,
        message.speaker,
        message.text,
        message.at,
        message.speaker === 'assistant' && pcm ? pcm : null,
        message.callId ?? null,
        message.kind ?? null,
      );
    }
  }

  history(owner: string, task: string, query: { before?: unknown; limit?: unknown; after?: unknown } = {}) {
    const { before, after, limit = '80' } = query;
    requireCode(typeof limit === 'string' && /^[1-9]\d?$/.test(limit) && Number(limit) <= 80);
    requireCode(after === undefined || before === undefined);
    const cursor = after === undefined ? before : after;
    const params: (string | number)[] = [owner, task];
    let bounds = '';
    if (cursor !== undefined) {
      requireCode(typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 64);
      const marker = this.db
        .prepare('SELECT created,rowid FROM code_voice_messages WHERE id=? AND owner=? AND job=?')
        .get(cursor, owner, task);
      requireCode(marker, 'Recording position unavailable', 404);
      bounds = after === undefined ? 'AND (created,rowid)<(?,?)' : 'AND (created,rowid)>(?,?)';
      params.push(String(marker.created), Number(marker.rowid));
    }
    const order = after === undefined ? 'created DESC,rowid DESC' : 'created,rowid';
    const rows = this.db
      .prepare(
        `SELECT id,speaker,text,created as at,audio IS NOT NULL as clip,call_id as callId,kind
       FROM code_voice_messages WHERE owner=? AND job=? ${bounds} ORDER BY ${order} LIMIT ?`,
      )
      .all(...params, Number(limit) + 1);
    const more = rows.length > Number(limit);
    if (more) rows.pop();
    if (after === undefined) rows.reverse();
    const messages = rows.map(({ id, speaker, text, at, clip, callId, kind }): ClipMessage => {
      requireCode(
        typeof id === 'string' &&
          (speaker === 'user' || speaker === 'assistant') &&
          typeof text === 'string' &&
          typeof at === 'string',
        'Invalid saved transcript',
        500,
      );
      return {
        id,
        speaker,
        text,
        at,
        clip: !!clip,
        ...(typeof callId === 'string' && callId && { callId }),
        ...((kind === 'speech' || kind === 'status') && { kind }),
      };
    });
    return {
      messages,
      ...(rows.length && (after !== undefined || more) ? { before: String(rows[0].id) } : {}),
      ...(rows.length && (before !== undefined || (more && after !== undefined))
        ? { after: String(rows.at(-1)!.id) }
        : {}),
    };
  }

  replay(owner: string, task: string, id: string) {
    const row = this.db
      .prepare(
        `SELECT audio FROM code_voice_messages
      WHERE owner=? AND job=? AND id=? AND speaker='assistant'`,
      )
      .get(owner, task, id);
    requireCode(row?.audio instanceof Uint8Array, 'No recording available for this reply.', 404);
    return { mimeType: 'audio/wav', audio: wave(Buffer.from(row.audio)).toString('base64'), parts: 1 };
  }
}
