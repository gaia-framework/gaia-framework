import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { readVoiceRecordingConsent, verifyVoiceRecordingConsent } from '../../../acceptance/voice/support/RecordingConsentEvidence.js';

test('combines separate worker epochs without weakening consent boundaries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-consent-observation-'));
    const file = join(directory, 'consent.json');
    try {
        await writeFile(file, JSON.stringify({ observations: [] }));
        for (const epoch of [1, 2]) {
            await writeFile(`${file}.${epoch}.json`, JSON.stringify({ observations: [
                    { sessionId: 'owned', epoch, enabled: true, atMs: epoch === 1 ? 25 : 0 }
                ] }));
        }
        await writeFile(file + '.2.json.tmp', 'incomplete atomic write');
        const observations = await readVoiceRecordingConsent(file);
        assert.equal(observations.length, 2);
        const segments = [
            { kind: 'full_call', epoch: 1, index: 0, startMs: 25 },
            { kind: 'full_call', epoch: 2, index: 0, startMs: 0 }
        ];
        assert.equal(verifyVoiceRecordingConsent(segments, observations, 'owned').segments, 2);
        assert.throws(() => verifyVoiceRecordingConsent(segments, observations.slice(0, 1), 'owned'));
        assert.throws(() => verifyVoiceRecordingConsent(segments, observations, 'another-session'));
        assert.throws(() => verifyVoiceRecordingConsent([{ ...segments[0], startMs: 24 }], observations, 'owned'));
    }
    finally {
        const target = resolve(directory);
        assert.equal(dirname(target), resolve(tmpdir()));
        assert(basename(target).startsWith('gaia-consent-observation-'));
        await rm(target, { recursive: true, force: true });
    }
});
