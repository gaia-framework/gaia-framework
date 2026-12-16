import assert from 'node:assert/strict';
import { gitBlobId } from './GitBlob.js';

describe('Git blob identifiers', () => {
  it('matches git hash-object for empty and newline-terminated files', () => {
    assert.equal(gitBlobId(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    assert.equal(gitBlobId('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
    assert.equal(gitBlobId('résumé'), gitBlobId(Buffer.from('résumé')));
  });
});
