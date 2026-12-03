import assert from 'node:assert/strict';
import { googleRecoveryLLM, simulatedGoogleGateway } from './GoogleRecoveryAdapters.ts';

assert(process.send && process.env.HOST === '127.0.0.1' && process.env.GAIA_GOOGLE_RECOVERY_FIXTURE === 'true');
const providerBase = process.env.GAIA_GOOGLE_RECOVERY_PROVIDER;
const callback = process.env.GOOGLE_INTEGRATION_OAUTH_REDIRECT_URI;
assert(providerBase && callback);

const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Recovery fixture forbids external HTTP');

  return nativeFetch(input, init);
};

// Phase markers contain no configuration values and survive a startup deadline in private diagnostics.
console.error('Google recovery fixture: validating configuration');

// Validate the isolated configuration before importing the complete provider catalog.
const { createConfigServiceFromFiles } = await import('../../../../src/config/config.js');
createConfigServiceFromFiles();
console.error('Google recovery fixture: importing backend');

const { createGaiaBackend }: typeof import('../../../../src/index.js') =
  await import(new URL('../../../../build/src/index.js', import.meta.url).href);
const { getActiveContainer }: typeof import('../../../../src/infrastructure/runtime/runtimeContext.js') =
  await import(new URL('../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
const { IntegrationTypes }: typeof import('../../../../src/modules/integrations/infrastructure/di/types.js') =
  await import(new URL('../../../../build/src/modules/integrations/infrastructure/di/types.js', import.meta.url).href);
import type { GoogleWorkspaceGateway } from '../../../../src/modules/integrations/application/ports/providers/GoogleWorkspaceGateway.js';

const backend = createGaiaBackend().addLLMProviderFactory(googleRecoveryLLM);
console.error('Google recovery fixture: preparing backend');
await backend.prepare();
console.error('Google recovery fixture: backend prepared');

// Replace only the vendor adapter in this isolated fixture; normal application authority remains intact.
const gateway = getActiveContainer().get<GoogleWorkspaceGateway>(IntegrationTypes.GoogleWorkspaceGateway);
Object.assign(gateway, simulatedGoogleGateway(providerBase, callback));

console.error('Google recovery fixture: starting backend');
await backend.start();
console.error('Google recovery fixture: backend started');
process.send?.({ type: 'ready' });
process.on('message', message => {
  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') {
    void backend.shutdown().then(() => process.exit(0));
  }
});
