import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

describe('optional telemetry startup integration', () => {
  it('initializes and shuts down through the compiled builder lifecycle without resolving the SDK adapter', async function () {
    this.timeout(120_000);
    const instrumentation = new URL('../../../build/src/infrastructure/telemetry/instrumentation.js', import.meta.url).href;
    const builder = new URL('../../../build/src/infrastructure/builders/GaiaBackendBuilder.js', import.meta.url).href;
    const backendLifecycle = new URL('../../../build/src/infrastructure/bootstrap/gaiaBackendLifecycle.js', import.meta.url).href;
    const source = `
      import 'reflect-metadata';
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier.includes('createGaiaTelemetrySdk') ||
          (specifier.startsWith('@opentelemetry/') && specifier !== '@opentelemetry/api' && specifier !== '@opentelemetry/api-logs')) {
          throw new Error('Disabled telemetry eagerly loaded ' + specifier);
        }
        return nextResolve(specifier, context);
      } });
      globalThis.fetch = async () => { throw new Error('Network is forbidden in the disabled telemetry fixture'); };
      try {
        const telemetry = await import(${JSON.stringify(instrumentation)});
        let configReads = 0;
        const config = { getBoolean(key) { assert.equal(key, 'logging.providers.otel.enabled'); configReads++; return false; } };
        await telemetry.initializeGaiaTelemetry(config);
        await telemetry.shutdownGaiaTelemetry();
        const { createGaiaBackend } = await import(${JSON.stringify(builder)});
        const backend = createGaiaBackend();
        await backend.shutdown();
        const { createGaiaBackendHandle } = await import(${JSON.stringify(backendLifecycle)});
        let disconnected = 0;
        const handle = createGaiaBackendHandle({
          configService: config, loggerService: { warn() {} },
          databaseClient: { async disconnect() { disconnected++; } }, workerHosts: [],
        });
        await Promise.all([handle.shutdown(), handle.shutdown()]);
        assert.equal(disconnected, 1);
        assert.equal(configReads, 1);
      } finally { hooks.deregister(); }
    `;
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', source], {
      timeout: 120_000, windowsHide: true, maxBuffer: 65_536,
    });
  });
});
