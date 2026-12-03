import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startWorkspaceAuthorityHarness } from './WorkspaceAuthorityHarness.js';
import { recoverWorkspaceCommandResponse } from '../../../src/shared/runtime/workspaces/readWorkspaceCommandJournal.js';

const suite = process.env.RUN_REDIS_ROUTING_INTEGRATION === '1' ? describe : describe.skip;
suite('Workspace command authority across native API replacements', function () {
  this.timeout(180_000);
  it('survives real authority DAO locks, repeated native API deaths, lost replies and a real short-lived credential renewal with one effect per ID', async () => {
    const harness = await startWorkspaceAuthorityHarness(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:16379', 170_000, 60, 120_000);
    const started = Date.now();
    try {
      for (let index = 0; index < 4; index++) {
        if (index > 0) await harness.restart();
        const lock = await harness.lockAuthority(1200);
        const payload = { command: `"${process.execPath}" append.cjs ${index}` };
        const request = { targetId: 'workspace', action: 'exec', payload, timeoutMs: 8_000,
          idempotencyKey: `authority-effect-${index}`, replayOnReconnect: true };
        const response = await harness.caller.invoke<{ exitCode: number }>(request);
        await lock.released;
        assert.equal(response.exitCode, 0);
        assert.deepEqual(await harness.caller.invoke(request), response);
      }
      await harness.dropNextReply();
      const payload = { command: `"${process.execPath}" append.cjs recovered` };
      await assert.rejects(harness.caller.invoke({ targetId: 'workspace', action: 'exec', payload, timeoutMs: 500,
        idempotencyKey: 'completed-lost-reply', replayOnReconnect: true }));
      assert.equal((await harness.journal.inspect('completed-lost-reply')).status, 'completed');
      const lock = await harness.lockAuthority(1200);
      const recovered = await recoverWorkspaceCommandResponse(harness.caller, 'workspace', 'completed-lost-reply', 'exec', payload);
      await lock.released;
      assert.equal(recovered?.success, true);
      while (!harness.events.some(event => event.kind === 'renewed')) {
        assert(Date.now() - started < 80_000, 'Production RunnerConnection must renew its real 60-second JWT');
        await delay(250);
      }
      // Force production backoff beyond the short fixture's former 20s wait.
      // Startup and reconnect still share one absolute 120s readiness deadline.
      await harness.restart(31_000);
      const result = await harness.caller.invoke<{ status: string }>({ targetId: 'workspace', action: 'command_status',
        payload: { commandId: 'completed-lost-reply' }, timeoutMs: 5_000 });
      assert.equal(result.status, 'completed');
      assert.deepEqual(await harness.effectLines(), ['0', '1', '2', '3', 'recovered']);
    } finally {
      await harness.stop();
      // This fresh temporary directory belongs only to this fixture.
      assert.equal(path.dirname(path.resolve(harness.directory)), path.resolve(tmpdir()));
      assert(path.basename(harness.directory).startsWith('gaia-workspace-authority-'));
      await rm(harness.directory, { recursive: true, force: true });
    }
  });
});
