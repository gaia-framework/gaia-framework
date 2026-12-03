import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { acceptanceImageExtension } from '../../../acceptance/providers/support/DecodedImageFormat.ts';

test('acceptance outputs use only validated image extensions', () => {
    for (const [format, extension] of [['png', 'png'], ['jpeg', 'jpg'], ['webp', 'webp'], ['gif', 'gif']]) {
        assert.equal(acceptanceImageExtension(format), extension);
    }
    for (const invalid of [undefined, null, '', 'svg', 'toString', '../png']) {
        assert.throws(() => acceptanceImageExtension(invalid), /unsupported or missing decoded format/);
    }
});
