import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { attachmentId, type CodeAttachment, uploadPart } from '../../domain/Attachments.js';
import { requireCode } from '../../domain/Session.js';

type Entry = CodeAttachment & {
  changed: number;
  received: number;
  task: string | null;
  media: string | null;
};

const retention = 24 * 60 * 60 * 1000;
const stagingLimit = 512 * 1024 * 1024;

// Stage individual pieces in the Code journal, never in a task's JSON or
// repository. Once the actor owns a Media item, only retry hashes remain.
export class AttachmentStore {
  constructor(private readonly db: DatabaseSync) {
    this.transaction(() => this.initialize());
    this.expire();
  }

  private initialize() {
    const db = this.db;
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
        .all()
        .map((row) => row.name),
    );
    db.exec(`
      CREATE TABLE IF NOT EXISTS code_uploads (
        owner TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, mimeType TEXT NOT NULL,
        size INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0, changed INTEGER NOT NULL,
        task TEXT, media TEXT, PRIMARY KEY(owner,id)
      );
      CREATE INDEX IF NOT EXISTS code_upload_expiry ON code_uploads(changed) WHERE task IS NULL;
      CREATE INDEX IF NOT EXISTS code_upload_pending ON code_uploads(owner,task) WHERE media IS NULL;
      CREATE TABLE IF NOT EXISTS code_parts (
        owner TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, digest TEXT NOT NULL,
        bytes BLOB, PRIMARY KEY(owner,id,position)
      );
      CREATE INDEX IF NOT EXISTS code_part_staged ON code_parts(owner,id) WHERE bytes IS NOT NULL;
      CREATE TABLE IF NOT EXISTS code_retired_uploads (
        owner TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(owner,id)
      ) WITHOUT ROWID;
      CREATE TRIGGER IF NOT EXISTS code_upload_remove AFTER DELETE ON code_uploads
      BEGIN
        INSERT OR IGNORE INTO code_retired_uploads(owner,id)
          SELECT OLD.owner,OLD.id WHERE OLD.task IS NOT NULL;
        DELETE FROM code_parts WHERE owner=OLD.owner AND id=OLD.id;
      END;
    `);

    // Before retirement records existed, cancellation removed both the
    // upload and its ID. Backfill once from current and archived turns.
    if (tables.has('code_uploads') && !tables.has('code_retired_uploads') && tables.has('jobs')) {
      this.retireMissing(tables.has('code_turns'));
    }

    // Repair journals left between the two writes in older versions. Keep
    // completed part hashes for retries and leave resumable uploads intact.
    db.exec(`
      DELETE FROM code_parts WHERE bytes IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM code_uploads u WHERE u.owner=code_parts.owner AND u.id=code_parts.id
      );
      UPDATE code_parts SET bytes=NULL WHERE bytes IS NOT NULL AND EXISTS (
        SELECT 1 FROM code_uploads u WHERE u.owner=code_parts.owner AND u.id=code_parts.id AND u.media IS NOT NULL
      );
    `);
  }

  private retireMissing(archived: boolean) {
    const olderTurns = archived
      ? `UNION ALL
         SELECT j.owner,t.body FROM code_turns t JOIN jobs j ON j.id=t.job
         WHERE instr(t.body,'"attachments"') > 0`
      : '';
    this.db.exec(`
      WITH turns(owner,body) AS (
        SELECT j.owner,t.value FROM jobs j, json_each(j.data,'$.history') t
        WHERE instr(j.data,'"attachments"') > 0
        ${olderTurns}
      )
      INSERT OR IGNORE INTO code_retired_uploads(owner,id)
      SELECT t.owner,json_extract(a.value,'$.id') FROM turns t, json_each(t.body,'$.attachments') a
      WHERE NOT EXISTS (
        SELECT 1 FROM code_uploads u WHERE u.owner=t.owner AND u.id=json_extract(a.value,'$.id')
          AND u.task IS NOT NULL
      );
      DELETE FROM code_uploads WHERE task IS NULL AND (owner,id) IN (SELECT owner,id FROM code_retired_uploads);
    `);
  }

  private lookup(owner: string, id: string) {
    return this.db.prepare('SELECT * FROM code_uploads WHERE owner=? AND id=?').get(owner, id) as
      Entry | undefined;
  }

  private expire(owner?: string) {
    const cutoff = Date.now() - retention;
    // Finish cleanup independently of admitting the next file. A quota
    // refusal must never roll back the sweep and strand expired reservations.
    if (owner !== undefined) {
      this.db
        .prepare('DELETE FROM code_uploads WHERE owner=? AND task IS NULL AND media IS NULL AND changed<?')
        .run(owner, cutoff);
    }
    this.db
      .prepare(
        `DELETE FROM code_uploads WHERE rowid IN (
          SELECT rowid FROM code_uploads WHERE task IS NULL AND changed<? ORDER BY changed LIMIT 32
        )`,
      )
      .run(cutoff);
  }

  private transaction(write: () => void) {
    // Binding can run inside the session journal's transaction.
    this.db.exec('SAVEPOINT code_upload');
    try {
      write();
      this.db.exec('RELEASE code_upload');
    } catch (error) {
      this.db.exec('ROLLBACK TO code_upload; RELEASE code_upload');
      throw error;
    }
  }

  append(owner: string, input: Record<string, unknown>) {
    const { attachment, bytes, offset } = uploadPart(input);
    const { id, name, mimeType, size } = attachment;
    const hash = createHash('sha256').update(bytes).digest('hex');
    const end = offset + bytes.length;
    const row = this.lookup(owner, id);
    if (row) {
      requireCode(row.size === size && row.mimeType === mimeType && row.name === name, 'File changed.', 409);
      if (offset < row.received) {
        const part = this.db
          .prepare('SELECT digest FROM code_parts WHERE owner=? AND id=? AND position=?')
          .get(owner, id, offset);
        requireCode(part?.digest === hash, 'File contents changed. Attach the file again.', 409);
        return { offset: end, attachment: end === size ? attachment : undefined };
      }
    }

    requireCode(offset === (row?.received ?? 0), 'Upload position changed. Retry the upload.', 409);
    if (!row) this.expire(owner);

    this.transaction(() => {
      if (!row) {
        // A cancelled turn can still name this ID in its historical
        // attachments. Never let it resolve to new content in the same task.
        const retired = this.db
          .prepare('SELECT 1 FROM code_retired_uploads WHERE owner=? AND id=?')
          .get(owner, id);
        requireCode(!retired, 'Attachment is no longer available. Attach the file again.', 409);

        // A task reservation does not release bytes. Count queued and
        // in-flight media until persistence or cancellation frees them.
        const usage = this.db
          .prepare(
            `SELECT COALESCE(SUM(size),0) AS bytes, COUNT(*) AS files FROM code_uploads
             WHERE owner=? AND media IS NULL`,
          )
          .get(owner)!;
        requireCode(
          Number(usage.bytes) + size <= stagingLimit && Number(usage.files) < 200,
          'Too many unfinished uploads. Finish or retry later.',
          413,
        );
        this.db
          .prepare('INSERT INTO code_uploads(owner,id,name,mimeType,size,changed) VALUES(?,?,?,?,?,?)')
          .run(owner, id, name, mimeType, size, Date.now());
      }
      this.db
        .prepare('INSERT INTO code_parts(owner,id,position,digest,bytes) VALUES(?,?,?,?,?)')
        .run(owner, id, offset, hash, bytes);
      this.db
        .prepare('UPDATE code_uploads SET received=?,changed=? WHERE owner=? AND id=?')
        .run(end, Date.now(), owner, id);
    });

    return { offset: end, attachment: end === size ? attachment : undefined };
  }

  select(owner: string, ids: unknown) {
    requireCode(
      Array.isArray(ids) && ids.length <= 20 && new Set(ids).size === ids.length,
      'Select up to 20 different files.',
    );
    return ids.map((value): CodeAttachment => {
      const row = this.lookup(owner, attachmentId(value));
      requireCode(
        row && row.received === row.size && row.task === null && row.media === null,
        'Attach the file again.',
        409,
      );
      const { id, name, size, mimeType } = row;

      // Reauthorizing a session can yield before bind. Renew older drafts
      // so a concurrent sweep cannot expire and replace the selected bytes.
      const now = Date.now();
      if (row.changed < now - retention / 2) {
        this.db
          .prepare('UPDATE code_uploads SET changed=? WHERE owner=? AND id=? AND task IS NULL')
          .run(now, owner, id);
      }

      return { id, name, size, mimeType };
    });
  }

  bind(owner: string, task: string, files: CodeAttachment[]) {
    if (!files.length) return;
    this.transaction(() => {
      const update = this.db.prepare(
        `UPDATE code_uploads SET task=? WHERE owner=? AND id=? AND task IS NULL AND media IS NULL
          AND received=size AND size=? AND mimeType=? AND name=?`,
      );
      for (const file of files) {
        const result = update.run(task, owner, file.id, file.size, file.mimeType, file.name);
        requireCode(result.changes === 1, 'Attachment is already in use.', 409);
      }
    });
  }

  find(owner: string, task: string, id: string) {
    const row = this.lookup(owner, attachmentId(id));
    requireCode(row && row.task === task && row.size === row.received, 'Attachment unavailable.', 404);
    return row;
  }

  part(owner: string, id: string, position: number) {
    const data = this.db
      .prepare('SELECT bytes FROM code_parts WHERE owner=? AND id=? AND position=?')
      .get(owner, id, position)?.bytes;
    requireCode(data instanceof Uint8Array, 'Attachment data unavailable.', 404);
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }

  // Called after the final job for this checkout, including a queued turn.
  // A cancellation or invalid format must not leave unprocessed bytes behind.
  discardPending(owner: string, task: string) {
    this.db.prepare('DELETE FROM code_uploads WHERE owner=? AND task=? AND media IS NULL').run(owner, task);
  }

  complete(owner: string, task: string, id: string, media: string) {
    requireCode(media.length > 0, 'Invalid attachment.');
    this.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE code_uploads SET media=? WHERE owner=? AND task=? AND id=?
            AND received=size AND (media IS NULL OR media=?)`,
        )
        .run(media, owner, task, id, media);
      requireCode(result.changes === 1, 'Attachment is no longer pending.', 409);
      this.db
        .prepare('UPDATE code_parts SET bytes=NULL WHERE owner=? AND id=? AND bytes IS NOT NULL')
        .run(owner, id);
    });
  }
}
