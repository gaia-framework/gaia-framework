import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'mocha';

const entry = fileURLToPath(new URL('../../acceptance/kubernetes/voice-hosting-values.ts', import.meta.url));
const image = 'localhost:5000/gaia-voice-media@sha256:' + 'a'.repeat(64);

describe('Voice hosting fixture values entry point', () => {
    it('emits values for the tracked fixture without accepting filesystem arguments', () => {
        const values = JSON.parse(execFileSync(process.execPath, [entry, image], { encoding: 'utf8', timeout: 5000, windowsHide: true }));
        assert.equal(values.distributed.enabled, true);
        assert.equal(values.voiceMedia.image.repository, 'localhost:5000/gaia-voice-media');
        assert.equal(values.voiceMedia.image.digest, 'sha256:' + 'a'.repeat(64));
        assert.equal(values.autoscaling.enabled, false);
    });

    it('rejects output paths, traversal strings and mutable images before reading or writing', () => {
        for (const args of [[image, '../../outside.json'], ['../../outside.yaml'], ['localhost:5000/gaia-voice-media:latest']]) {
            const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', timeout: 5000, windowsHide: true });
            assert.equal(result.status, 1);
            assert.equal(result.stdout, '');
            assert.match(result.stderr, /one immutable local acceptance image/);
        }
    });
});
