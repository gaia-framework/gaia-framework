import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { atNativeWriterStage, markNativeWriterStage, nativeWriterRefusal, tagNativeWriterCause, withNativeWriterDiagnostics } from './NativeWriterDiagnostics.js';

test('native writer failure keeps first fixed stage/status and original error without exposing payloads', async () => {
  const events: string[] = [], original = nativeWriterRefusal('docker_status', 500);
  original.message = 'private command /private/payload and container-id';
  original.stack = 'private stack';
  const outer = new AggregateError([original], 'private outer');
  await assert.rejects(withNativeWriterDiagnostics('start', 'workload', performance.now() + 90000, async () => {
    try { await atNativeWriterStage('docker-response', async () => { throw original; }); }
    catch { markNativeWriterStage('retained-scope-verification'); throw outer; }
  }, text => { events.push(text); }), error => error === outer);
  assert.equal(events.length, 1);
  const event = JSON.parse(events[0]!);
  assert.deepEqual(Object.keys(event).sort(), ['event', 'phase', 'role', 'stage', 'causeCode', 'httpStatus',
    'failedAtMs', 'elapsedMs', 'budgetRemainingMs', 'budget'].sort());
  assert.equal(event.event, 'machine-native-writer-failed'); assert.equal(event.stage, 'docker-response');
  assert.equal(event.causeCode, 'docker_status'); assert.equal(event.httpStatus, 500); assert.equal(event.budget, 'open');
  assert(event.failedAtMs >= 0 && event.elapsedMs >= event.failedAtMs && event.budgetRemainingMs <= 90000);
  assert(!events[0]!.includes('private')); assert(!events[0]!.includes('container-id'));
});

test('native writer diagnostics whitelist own syscall codes and preserve errors if formatting/output fails', async () => {
  for (const [error, expected] of [
    [Object.assign(new Error('secret'), { code: 'ENOENT', path: '/secret' }), 'ENOENT'],
    [Object.assign(new Error('secret'), { code: 'secret-id' }), 'validation_refused'],
    [Object.defineProperty(new Error('secret'), 'code', { get() { throw new Error('must not invoke'); } }), 'validation_refused'],
    [new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('must preserve thrown proxy'); } }), 'validation_refused'],
  ] as const) {
    const events: string[] = [];
    await assert.rejects(withNativeWriterDiagnostics('create', 'supervisor', performance.now() - 1, async () => { throw error; },
      text => { events.push(text); }), actual => actual === error);
    const event = JSON.parse(events[0]!); assert.equal(event.causeCode, expected); assert.equal(event.budget, 'elapsed');
    assert.equal(event.budgetRemainingMs, 0); assert(!events[0]!.includes('secret'));
    await assert.rejects(withNativeWriterDiagnostics('start', 'workload', performance.now() + 1000,
      async () => { throw error; }, () => { throw new Error('logger unavailable'); }), actual => actual === error);
  }
});

test('native writer stages stay isolated across concurrent actors and successful work emits nothing', async () => {
  const events: string[] = []; let release!: () => void, entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), blocked = new Promise<void>(resolve => { release = resolve; });
  const first = withNativeWriterDiagnostics('start', 'workload', performance.now() + 90000, async () => {
    return atNativeWriterStage('scope-tasks', async () => { entered(); await blocked; throw nativeWriterRefusal('scope_membership'); });
  }, text => { events.push(text); });
  const refused = assert.rejects(first); await ready;
  await assert.rejects(withNativeWriterDiagnostics('create', 'supervisor', performance.now() + 90000, async () => {
    markNativeWriterStage('created-identity'); throw nativeWriterRefusal('actor_identity');
  }, text => { events.push(text); }));
  release(); await refused;
  assert.deepEqual(events.map(text => { const e = JSON.parse(text); return [e.phase, e.role, e.stage, e.causeCode]; }),
    [['create', 'supervisor', 'created-identity', 'actor_identity'], ['start', 'workload', 'scope-tasks', 'scope_membership']]);
  events.length = 0;
  assert.equal(await withNativeWriterDiagnostics('create', 'workload', performance.now() + 90000,
    () => atNativeWriterStage('created-inspect', async () => 7), text => { events.push(text); }), 7);
  assert.deepEqual(events, []);
});

test('response-decode classification tags the original error without serializing or replacing it', async () => {
  const error = new SyntaxError('private JSON body'), events: string[] = [];
  assert.equal(tagNativeWriterCause(error, 'docker_response_decode'), error);
  await assert.rejects(withNativeWriterDiagnostics('create', 'workload', performance.now() + 1000,
    async () => { throw error; }, text => { events.push(text); }), actual => actual === error);
  assert.equal(JSON.parse(events[0]!).causeCode, 'docker_response_decode'); assert(!events[0]!.includes('private'));
});
