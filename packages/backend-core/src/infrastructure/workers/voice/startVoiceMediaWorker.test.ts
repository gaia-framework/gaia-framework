import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function observeBootstrap(failure: 'none' | 'run' | 'import') {
  const entrypoint = new URL('./startVoiceMediaWorker.ts', import.meta.url).href;
  const script = `
    import { registerHooks } from 'node:module';
    globalThis.events = [];
    const failure = ${JSON.stringify(failure)};
    const sources = {
      '../../../config/env.js': "globalThis.events.push('environment');",
      '../../../config/VoiceMediaWorkerConfiguration.js':
        "export function createVoiceMediaWorkerConfigService() { globalThis.events.push('configuration'); return { identity: 'worker' }; }",
      '../../telemetry/instrumentation.js':
        "export async function initializeGaiaTelemetry(config) { if (config.identity !== 'worker') throw Error('Wrong config'); globalThis.events.push('telemetry'); } export async function shutdownGaiaTelemetry() { globalThis.events.push('telemetry-stop'); }",
      './runVoiceMediaProcess.js': failure === 'import'
        ? "throw new Error('Bootstrap import failed');"
        : "export async function runVoiceMediaProcess(config) { if (config.identity !== 'worker') throw Error('Wrong config'); globalThis.events.push('media'); " + (failure === 'run' ? "throw Error('Media failed');" : "") + " }",
    };
    registerHooks({
      resolve(specifier, context, next) {
        return specifier in sources ? { url: 'fixture:' + specifier, shortCircuit: true } : next(specifier, context);
      },
      load(url, context, next) {
        return url.startsWith('fixture:') ? { format: 'module', source: sources[url.slice(8)], shortCircuit: true } : next(url, context);
      },
    });
    const { startVoiceMediaWorker } = await import(${JSON.stringify(entrypoint)});
    if (globalThis.events.length) throw Error('Import started the worker');
    let error;
    try { await startVoiceMediaWorker(); } catch (failure) { error = failure.message; }
    console.log(JSON.stringify({ events: globalThis.events, error }));
  `;
  const { stdout } = await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    windowsHide: true,
    timeout: 30_000,
  });

  return JSON.parse(stdout.trim()) as { events: string[]; error?: string };
}

describe('startVoiceMediaWorker', () => {
  it('defers startup until called and initializes configuration and telemetry before media', async () => {
    const result = await observeBootstrap('none');
    assert.deepEqual(result, { events: ['environment', 'configuration', 'telemetry', 'media'] });
  });

  it('flushes telemetry and preserves media startup failures', async () => {
    const result = await observeBootstrap('run');
    assert.deepEqual(result.events, ['environment', 'configuration', 'telemetry', 'media', 'telemetry-stop']);
    assert.equal(result.error, 'Media failed');
  });

  it('flushes telemetry if loading the process bootstrap fails', async () => {
    const result = await observeBootstrap('import');
    assert.deepEqual(result.events, ['environment', 'configuration', 'telemetry', 'telemetry-stop']);
    assert.equal(result.error, 'Bootstrap import failed');
  });
});
