import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reproduce, fixturePatch, repair } from './fixtures/calendar.ts';

test(
  'managed Git discovery is read-only and repair refuses an intervening edit',
  {
    skip: process.env.GAIA_RUN_WORKSPACE_DOCKER_ACCEPTANCE !== 'true',
  },
  () => {
    const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
    assert(image);
    const probe = `set -eu
    cd /tmp
    (${reproduce}
    ) > /tmp/reproduction
    grep -q '^CHECK=failed$' /tmp/reproduction
    cd calendar
    git --version
    base=$(git rev-parse HEAD)
    git ls-files
    git --no-optional-locks status --short
    test -z "$(git status --porcelain)"
    test -z "$(git remote)"
    printf 'intervening edit' > calendar.js
    cd ..
    set +e
    (${repair(fixturePatch)}
    ) >/tmp/attempt 2>&1
    result=$?
    set -e
    test "$result" -ne 0
    grep -q 'sha256sum' /tmp/attempt
    test "$(cat calendar/calendar.js)" = 'intervening edit'
    test "$base" = "$(git -C calendar rev-parse HEAD)"
    echo preserved`;
    const output = execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,size=32m',
        '--entrypoint',
        '/bin/sh',
        image,
        '-c',
        probe,
      ],
      { encoding: 'utf8', timeout: 60_000, windowsHide: true },
    );
    assert.match(output, /git version/);
    assert.match(output, /calendar\.test\.js/);
    assert.match(output, /preserved/);
  },
);
