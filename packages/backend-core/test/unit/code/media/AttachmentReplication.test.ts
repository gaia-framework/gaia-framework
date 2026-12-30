import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CodeMedia } from '../../../../src/infrastructure/code/media/CodeMedia.js';
import { chunkSize } from '../../../../src/modules/code/domain/Attachments.js';

describe('Replicated Code media', () => {
  it('stages offsets locally and uses the replica writer before completing an upload', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const media = new CodeMedia(db, { modelInfo: async () => undefined }, () => true);
      const operations: string[] = [];
      const replica = {
        async stagePartialUpload<T>(work: () => T) {
          operations.push('stage');
          return work();
        },
        async write<T>(work: () => Promise<T>) {
          operations.push('commit');
          return work();
        },
      };
      const file = { id: randomUUID(), name: 'clip.mp4', mimeType: 'video/mp4', size: chunkSize * 2 + 1 };
      const data = Buffer.alloc(chunkSize).toString('base64');
      const upload = (offset: number, bytes: string) =>
        media.upload('owner', { ...file, offset, data: bytes }, replica);

      const first = await upload(0, data);
      assert.equal(first.attachment, undefined);
      assert.throws(() => media.store.select('owner', [file.id]));
      const second = await upload(first.offset, data);
      assert.equal(second.offset, chunkSize * 2);
      const complete = await upload(second.offset, 'AA==');
      assert.deepEqual(complete.attachment, file);
      assert.deepEqual(operations, ['stage', 'stage', 'commit']);
      assert.deepEqual(media.store.select('owner', [file.id]), [file]);
    } finally {
      db.close();
    }
  });
});
