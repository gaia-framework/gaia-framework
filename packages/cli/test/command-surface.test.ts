import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

test('gaia exposes user-plane commands and no admin command', () => {
    const result = spawnSync(process.execPath, ['build/cli.js', '--help'], { cwd: new URL('..', import.meta.url), encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    for (const name of ['chat', 'runs', 'conversations', 'assistants', 'media', 'agent', 'computers'])
        assert.match(result.stdout, new RegExp(`\\b${name}\\b`));
    assert.doesNotMatch(result.stdout, /^\s+admin\b/m);
});
