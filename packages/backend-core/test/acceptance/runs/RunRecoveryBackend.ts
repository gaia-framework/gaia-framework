import 'reflect-metadata';
import assert from 'node:assert/strict';
import { durableProvider, durableTool, markWorkspaceReady } from './RunRecoveryFixture.ts';
import type { WorkspaceRunAppService } from '../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { Knex } from 'knex';
import type { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.env.GAIA_RUN_DURABLE_API_ACCEPTANCE, 'true');
assert(process.send, 'Run this fixture through its isolated acceptance parent');

function restrictFixtureFetch(): void {
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const vendorHosts: Record<string, string> = { openai: 'api.openai.com', google: 'generativelanguage.googleapis.com', anthropic: 'api.anthropic.com' };
    const vendorHost = vendorHosts[process.env.GAIA_RUN_DURABLE_API_REAL_PROVIDER ?? ''];
    assert(url.protocol === 'http:' && url.hostname === '127.0.0.1'
      || url.protocol === 'https:' && url.hostname === vendorHost, 'Only isolated loopback and the selected retention provider may be contacted');

    return nativeFetch(input, init);
  };
}

function safeErrorField(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z]\w{0,63}$/.test(value) ? value : 'unknown';
}

async function observeFixtureQueryErrors(): Promise<() => void> {
  const { getActiveContainer } = await import(new URL('../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
  const { default: CoreTypes } = await import(new URL('../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);
  const processor: ToolProcessor = getActiveContainer().get(CoreTypes.ToolProcessor);
  const resultToolNames = ['run_tool_result_list', 'run_tool_result_read'];

  assert.deepEqual(processor.getSchemasForTools(resultToolNames.map(name => ({ name }))).map(schema => schema.name).sort(),
    resultToolNames, 'The isolated recovery fixture must expose the real current-Run result tools');
  const client: Knex = getActiveContainer().get(CoreTypes.KnexClient);
  const listener = (error: unknown): void => {
    const fields = error && typeof error === 'object' ? error as { name?: unknown; code?: unknown } : {};

    console.error(JSON.stringify({
      kind: 'fixture-query-error',
      name: safeErrorField(fields.name),
      code: safeErrorField(fields.code)
    }));
  };

  client.on('query-error', listener);

  return () => {
    client.off('query-error', listener);
  };
}

async function reconcileFixtureWorkspaces(workspaces: WorkspaceRunAppService): Promise<void> {
  // Production maintenance retries lifecycle contention and stale route-owner leases.
  // This fixture's eager readiness gate must allow those same bounded infrastructure retries.
  const signal = AbortSignal.timeout(60_000);
  for (let attempt = 1; ; attempt++) {
    try {
      await workspaces.reconcileDurableRuns?.(signal);
      return;
    } catch (error) {
      signal.throwIfAborted();
      console.error(JSON.stringify({ kind: 'fixture-workspace-reconciliation-retry', attempt,
        name: safeErrorField(error instanceof Error ? error.name : undefined) }));
      await delay(1000, undefined, { signal });
    }
  }
}

async function startFixture(): Promise<() => Promise<void>> {
  const realRetention = process.env.GAIA_RUN_DURABLE_API_REAL_PROVIDER
    ? await import('./RunRetentionFixture.ts') : undefined;
  const providers = realRetention ? [durableProvider, realRetention.retentionProvider] : [durableProvider];
  const tools = realRetention ? [durableTool, realRetention.retentionTool] : [durableTool];
  if (process.env.GAIA_FIXTURE_WORKER === 'true') {
    console.log('Loading isolated Run worker composition');
    const runtime = await import(new URL('../../../build/src/infrastructure/bootstrap/bootstrapGaiaBackend.js', import.meta.url).href);
    const { startRunsWorkerHost } = await import(new URL('../../../build/src/infrastructure/workers/runs/startRunsWorkerHost.js', import.meta.url).href);
    console.log('Initializing isolated Run worker');
    restrictFixtureFetch();
    await runtime.initializeRunWorkerRuntime({ llmProviderFactories: providers, tools });
    const stopObserving = await observeFixtureQueryErrors();
    if (process.env.GAIA_FIXTURE_WORKSPACE_DOCKER === 'true') markWorkspaceReady();
    const worker = await startRunsWorkerHost({ initializeRuntime: false });
    assert(worker, 'BullMQ Run worker must start');

    return async () => {
      try {
        await worker.stop();
        await runtime.shutdownGaiaBackgroundWorkerRuntime();
      } finally {
        stopObserving();
      }
    };
  }

  console.log('Loading isolated API composition');
  const { createGaiaBackend } = await import(new URL('../../../build/src/index.js', import.meta.url).href);
  restrictFixtureFetch();
  const backend = createGaiaBackend().addLLMProviderFactory(durableProvider).addTool(durableTool);
  if (realRetention) backend.addLLMProviderFactory(realRetention.retentionProvider).addTool(realRetention.retentionTool);
  console.log('Initializing isolated API backend');
  await backend.start();
  const stopObserving = await observeFixtureQueryErrors();

  if (process.env.GAIA_FIXTURE_WORKSPACE_DOCKER === 'true') {
    const { getActiveContainer } = await import(new URL('../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
    const { WorkspaceTypes } = await import(new URL('../../../build/src/modules/workspaces/infrastructure/di/types.js', import.meta.url).href);
    const workspaces: WorkspaceRunAppService = getActiveContainer().get(WorkspaceTypes.WorkspaceRunAppService);
    await reconcileFixtureWorkspaces(workspaces);
    markWorkspaceReady();
  }

  return async () => {
    try {
      await backend.shutdown();
    } finally {
      stopObserving();
    }
  };
}

const shutdown = await startFixture();
process.send({ kind: 'ready' });

process.on('message', message => {
  if (message && typeof message === 'object' && 'kind' in message && message.kind === 'seed-retention-history'
    && 'conversationId' in message && typeof message.conversationId === 'string') {
    const conversationId = message.conversationId;
    void import('./RunBuiltinRetentionFixture.ts').then(fixture => fixture.seedBuiltinRetentionHistory(conversationId))
      .then(contextWindowTokens => process.send?.({ kind: 'retention-history-seeded', conversationId, contextWindowTokens }))
      .catch(() => process.send?.({ kind: 'retention-history-seed-failed', conversationId }));
  }
  if (message === 'shutdown') {
    void shutdown().then(() => {
      process.disconnect();
      process.exit(0);
    });
  }
});
