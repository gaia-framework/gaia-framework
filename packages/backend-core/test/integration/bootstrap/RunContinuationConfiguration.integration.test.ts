import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const probe = fileURLToPath(new URL('./support/RunContinuationPrerequisiteProbe.ts', import.meta.url));

describe('Run continuation bootstrap prerequisite', () => {
  for (const entrypoint of ['api', 'runs'] as const) {
    it(`rejects missing ${entrypoint} key before storage or external provider factory startup`, async function () {
      this.timeout(90_000);
      // A fresh process proves initial startup independently from another test's
      // already-initialized background worker singleton or active runtime context.
      const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', probe, entrypoint], {
        windowsHide: true, timeout: 60_000, maxBuffer: 65_536,
      });

      assert.deepEqual(JSON.parse(result.stdout.trim()), { entrypoint, rejectedBeforeSideEffects: true });
    });
  }
});
