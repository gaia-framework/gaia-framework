import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@temporalio/')) {
      throw Object.assign(new Error('Temporal is absent in this native-only fixture'), {
        code: 'ERR_MODULE_NOT_FOUND',
      });
    }
    return nextResolve(specifier, context);
  },
});
await assert.rejects(import('@temporalio/client'), { code: 'ERR_MODULE_NOT_FOUND' });
