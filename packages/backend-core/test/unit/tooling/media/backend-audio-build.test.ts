import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it as test } from 'mocha';
test('the CI backend job provides FFmpeg before running the full conversion test suite', () => {
    const workflow = readFileSync(new URL('../../../../../../.github/workflows/main.yml', import.meta.url), 'utf8');
    const build = workflow.split(/^ {2}build:\r?$/m)[1]?.split(/^ {2}[\w-]+:\r?$/m)[0];
    assert.ok(build, 'Expected backend build job');
    const install = build.indexOf('sudo apt-get install --yes --no-install-recommends ffmpeg');
    const verify = build.indexOf('ffmpeg -version');
    const tests = build.indexOf('yarn workspace @gaia-framework/backend-core coverage');
    assert.ok(install >= 0 && verify > install, 'The test runner must install and verify FFmpeg');
    assert.ok(tests > verify, 'Full unit and integration coverage must run after FFmpeg verification');
});

test('the final backend image inherits FFmpeg and verifies the installed executable', () => {
    const base = readFileSync(new URL('../../../../../../docker/Dockerfile.base', import.meta.url), 'utf8');
    const dockerfile = readFileSync(new URL('../../../../../../apps/backend/Dockerfile', import.meta.url), 'utf8');
    const checker = readFileSync(new URL('../../../../../../apps/backend/scripts/check-runtime-image.mjs', import.meta.url), 'utf8');
    assert.match(base, /^\s+ffmpeg\s+\\$/m, 'The runtime base must install FFmpeg');
    const final = dockerfile.split(/^FROM /m).find(stage => /^\$\{BASE_IMAGE\} AS final\s*$/m.test(stage));
    assert.ok(final, 'The backend runtime must inherit the base image');
    assert.ok(final.includes('/app/check-runtime-image.mjs backend'), 'The final image must run backend executable checks');
    assert.ok(checker.includes("['/usr/bin/ffmpeg', '-version']"), 'The image check must execute FFmpeg');
});
