import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

type Scenario = 'starting' | 'ready' | 'failure' | 'empty' | 'stop-failure';

async function observeShutdown(scenario: Scenario): Promise<{ code: number | null; events: string[] }> {
  const entrypoint = new URL('./runWorkerEntrypoint.ts', import.meta.url).href;
  const script = `
    import { registerHooks } from 'node:module';
    const events = globalThis.events = [];
    registerHooks({
      resolve(specifier, context, next) {
        return specifier.endsWith('/telemetry/instrumentation.js')
          ? { url: 'fixture:telemetry', shortCircuit: true } : next(specifier, context);
      },
      load(url, context, next) {
        return url === 'fixture:telemetry'
          ? { format: 'module', source: "export async function shutdownGaiaTelemetry() { globalThis.events.push('telemetry'); }", shortCircuit: true }
          : next(url, context);
      },
    });
    const { runWorkerEntrypoint } = await import(${JSON.stringify(entrypoint)});
    const scenario = ${JSON.stringify(scenario)};
    process.on('exit', () => console.log(JSON.stringify(events)));
    const signal = () => { process.emit('SIGTERM'); process.emit('SIGINT'); };
    await runWorkerEntrypoint({
      logger: { info: () => events.push('shutdown'), warn: () => {} },
      initErrorMessage: 'Startup failed', shutdownMessage: 'Stopping worker',
      cleanup: async () => { events.push('cleanup'); },
      start: async () => {
        events.push('starting');
        if (scenario !== 'ready' && scenario !== 'stop-failure') signal();
        await new Promise(resolve => setTimeout(resolve, 20));
        events.push('settled');
        if (scenario === 'failure') throw new Error('Startup failure');
        if (scenario === 'empty') return null;
        return { stop: async () => {
          events.push('stop');
          signal();
          await new Promise(resolve => setTimeout(resolve, 20));
          if (scenario === 'stop-failure') throw new Error('Stop failure');
          events.push('stopped');
        } };
      },
    });
    signal();
  `;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      try { resolve({ code, events: JSON.parse(stdout.trim()) as string[] }); }
      catch { reject(new Error(`Worker observation failed: ${stderr}`)); }
    });
  });
}

describe('runWorkerEntrypoint shutdown', function () {
  // The fixture owns a 30s process timeout; Mocha must await its exit rather than
  // abandon a still-running child while loading tsx under full-suite contention.
  this.timeout(35_000);

  for (const scenario of ['starting', 'ready'] as const) {
    it(`waits for startup and drains once when signalled while ${scenario}`, async () => {
      assert.deepEqual(await observeShutdown(scenario), {
        code: 0, events: ['starting', 'settled', 'shutdown', 'stop', 'stopped', 'cleanup', 'telemetry'],
      });
    });
  }

  it('preserves startup failure and cleans up once after an early signal', async () => {
    assert.deepEqual(await observeShutdown('failure'), {
      code: 1, events: ['starting', 'settled', 'cleanup', 'telemetry'],
    });
  });

  it('cleans up a disabled worker after an early signal', async () => {
    assert.deepEqual(await observeShutdown('empty'), {
      code: 0, events: ['starting', 'settled', 'cleanup', 'telemetry'],
    });
  });

  it('reports a failed stop without repeating shutdown', async () => {
    assert.deepEqual(await observeShutdown('stop-failure'), {
      code: 1, events: ['starting', 'settled', 'shutdown', 'stop', 'telemetry'],
    });
  });
});
