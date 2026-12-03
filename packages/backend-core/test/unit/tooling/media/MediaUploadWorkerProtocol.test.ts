import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { completedWorkerOutput } from '../../../integration/storage/support/MediaUploadWorkerProtocol.ts';

describe('Upload crash worker stdout framing', () => {
    it('does not expose split or unterminated JSON records to the recovery parser', () => {
        const partial = 'GAIA_RESULT:{"status":"rea';
        assert.equal(completedWorkerOutput(partial, 'GAIA_RESULT:'), undefined);
        const complete = partial + 'dy"}';
        assert.equal(completedWorkerOutput(complete, 'GAIA_RESULT:'), undefined);
        assert.deepEqual(JSON.parse(completedWorkerOutput(complete + '\n', 'GAIA_RESULT:') ?? ''), { status: 'ready' });
    });
    it('retains a partial record after unrelated complete log lines', () => {
        const buffer = 'other log\nGAIA_RESULT:{"status":"ready"';
        assert.equal(completedWorkerOutput(buffer, 'GAIA_RESULT:'), undefined);
        assert.equal(completedWorkerOutput(buffer + '}\r\n', 'GAIA_RESULT:'), '{"status":"ready"}');
    });
    it('accepts a newline-terminated crash boundary with an empty suffix', () => {
        assert.equal(completedWorkerOutput('GAIA_BOUNDARY:after-intent', 'GAIA_BOUNDARY:after-intent'), undefined);
        assert.equal(completedWorkerOutput('GAIA_BOUNDARY:after-intent\n', 'GAIA_BOUNDARY:after-intent'), '');
    });
});
