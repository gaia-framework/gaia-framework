import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { watchWorkflow } from '../src/workflow/WatchWorkflow.ts';
import type { CodeWorkflow } from '../src/CodeClient.ts';

class Page extends EventTarget {
  hidden = false;

  show(visible: boolean) {
    this.hidden = !visible;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

const running: CodeWorkflow = { id: 'qa', steps: [], state: 'running' };

test('workflow polling rests while hidden and stops at completion', async ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const page = new Page();
  page.hidden = true;
  const states: string[] = [];
  let reads = 0;
  const stop = watchWorkflow(
    {
      async workflow() {
        reads++;
        return { workflow: reads < 3 ? running : { ...running, state: 'complete' } };
      },
    },
    (workflow) => states.push(workflow!.state),
    () => assert.fail('Unexpected polling failure'),
    page,
  );
  assert.equal(reads, 0);
  page.show(true);
  await Promise.resolve();
  mock.timers.tick(4000);
  await Promise.resolve();
  page.show(false);
  mock.timers.tick(20000);
  assert.equal(reads, 2);
  page.show(true);
  await Promise.resolve();
  mock.timers.tick(20000);
  assert.deepEqual(states, ['running', 'running', 'complete']);
  stop();
  assert.equal(getEventListeners(page, 'visibilitychange').length, 0);
});

test('hidden and removed panels cancel pending reads and ignore late responses', async () => {
  const page = new Page();
  const pending = Array.from({ length: 2 }, () => Promise.withResolvers<{ workflow: CodeWorkflow }>());
  const signals: AbortSignal[] = [];
  const calls: string[] = [];
  const stop = watchWorkflow(
    {
      workflow(input, signal) {
        assert.equal(input, undefined);
        assert.ok(signal);
        signals.push(signal);
        return pending[signals.length - 1].promise;
      },
    },
    () => calls.push('received'),
    () => calls.push('failed'),
    page,
  );
  page.show(false);
  assert.equal(signals[0].aborted, true);
  page.show(true);
  pending[0].resolve({ workflow: running });
  await Promise.resolve();
  assert.equal(signals[1].aborted, false);
  stop();
  assert.equal(signals[1].aborted, true);
  pending[1].reject(new Error('Closed'));
  await Promise.resolve();
  page.show(true);
  assert.equal(signals.length, 2);
  assert.deepEqual(calls, []);
});
