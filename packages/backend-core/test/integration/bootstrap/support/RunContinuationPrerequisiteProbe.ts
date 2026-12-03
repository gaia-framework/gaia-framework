import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { Container } from 'inversify';
import { createConfigService } from '../../../../src/config/config.js';
import {
  initializeRunWorkerRuntime,
  prepareGaiaBackendHandle,
} from '../../../../src/infrastructure/bootstrap/bootstrapGaiaBackend.js';
import { clearActiveRuntimeContext, setActiveRuntimeContext } from '../../../../src/infrastructure/runtime/runtimeContext.js';
import { RootTypes } from '../../../../src/infrastructure/di/types.js';
import CoreTypes from '../../../../src/core/infrastructure/di/types.js';
import { resolveGaiaPromptTemplates } from '../../../../src/core/infrastructure/prompts/GaiaPromptTemplateLoader.js';

const entrypoint = process.argv[2];
assert(entrypoint === 'api' || entrypoint === 'runs', 'Only an API or Run bootstrap probe is supported');
const config = createConfigService({
  nodeEnv: 'test',
  database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
  runtime: { processRole: 'combined' },
  knowledgeGraph: { enabled: false },
  mcp: { enabled: false },
  objectStorage: { enabled: false },
  toolApprovals: { enabled: false },
});
const connect = sinon.stub().resolves();
const disconnect = sinon.stub().resolves();
const create = sinon.stub();
const container = new Container();
container.bind(CoreTypes.ConfigService).toConstantValue(config);
container.bind(RootTypes.DatabaseClient).toConstantValue({ connect, disconnect });
container.bind(CoreTypes.LoggerService).toConstantValue({ info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() });
setActiveRuntimeContext({ container, configService: config, promptTemplates: resolveGaiaPromptTemplates() });
const options = {
  llmProviderFactories: [{
    id: 'test-provider',
    toolApprovals: { continuationCodec: { version: 1, encode: () => [], decode: () => null } },
    create,
  }],
};

try {
  await assert.rejects(entrypoint === 'runs' ? initializeRunWorkerRuntime(options) : prepareGaiaBackendHandle(options),
    /Before starting API or Run workers, set TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY/);
  sinon.assert.notCalled(connect);
  sinon.assert.notCalled(create);
  assert.equal(config.getString('toolApprovals.providerContinuationEncryptionKey'), '');
  process.stdout.write(JSON.stringify({ entrypoint, rejectedBeforeSideEffects: true }));
}
finally {
  clearActiveRuntimeContext();
  sinon.restore();
}
