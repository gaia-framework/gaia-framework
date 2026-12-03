import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import type { ToolSpec } from '../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';
import type { WorkspaceRunAppService } from '../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import type { CreateResponsesStreamFn } from '../../../src/core/infrastructure/services/chat/ResponsesApiStreamService.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMExecutionEvent } from '../../../src/core/domain/models/messages/MessageEvent.js';
import { compactionInstructions } from '../../../build/src/core/infrastructure/ai/llm/context/ContextCompactionInstructions.js';
import { AUTONOMOUS_TASK_HISTORY } from './AutonomousWorkspaceTask.ts';
import { AutonomousPaidBudget, AUTONOMOUS_PORTABLE_BUDGET_LIMITS, AUTONOMOUS_SOAK_BUDGET_LIMITS } from './AutonomousPaidBudget.ts';
import { waitForModelRelease } from './AutonomousBackendProcess.ts';
import { autonomousBackendLifetimeMs } from './AutonomousBackendLifetime.ts';
import { autonomousEnvelopeBytes, autonomousProviderPolicy, autonomousRequestDestination, autonomousVendorRequest, type AutonomousVendorRequest } from './AutonomousProviderPolicy.ts';
import { observeAutonomousVendorFetch } from './AutonomousVendorTransport.ts';

assert.equal(process.env.GAIA_AUTONOMOUS_RUN_ACCEPTANCE, 'true');
assert(process.send, 'Only start this isolated entrypoint through its acceptance parent');
const backendLifetimeMs = autonomousBackendLifetimeMs(process.env.GAIA_AUTONOMOUS_BACKEND_LIFETIME_MS);
const workerProcess = process.env.GAIA_AUTONOMOUS_WORKER === 'true';
const soakAcceptance = process.env.GAIA_AUTONOMOUS_SOAK_ACCEPTANCE === 'true';
const providerPolicy = autonomousProviderPolicy(process.env.GAIA_AUTONOMOUS_PROVIDER);
const processRole = workerProcess ? 'worker' : soakAcceptance ? 'api' : 'combined';
// During module loading the backend cannot handle cooperative shutdown yet.
const parentDisconnected = () => process.exit(2);
process.once('disconnect', parentDisconnected);
if (process.env.GAIA_AUTONOMOUS_BLOCK_VENDOR_REQUESTS === 'true') {
  const offlineFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Vendor HTTP is blocked during offline boot diagnosis');
    return offlineFetch(input, init);
  };
}

const bootStartedAt = performance.now();
function bootProgress(stage: string): void {
  const observation = { kind: 'qualification-boot-progress', role: processRole, stage, elapsedMs: Math.round(performance.now() - bootStartedAt),
    memory: process.memoryUsage(), cpu: process.cpuUsage() };
  console.error(JSON.stringify(observation));
  process.send?.(observation);
}
const barriers = new Set((process.env.GAIA_AUTONOMOUS_BARRIERS ?? '').split(',').filter(Boolean).map(Number));
const releases = new Map<number, () => void>();
let requests = 0;
let compactions = 0;
let tokenCounts = 0;
let approvedOperations = 0;

assert(process.env.GAIA_AUTONOMOUS_BUDGET_FILE);
const paidBudget = new AutonomousPaidBudget(process.env.GAIA_AUTONOMOUS_BUDGET_FILE, value => process.send?.(value), {
  file: join(fileURLToPath(new URL('../../../../../out/validation/', import.meta.url)),
    `autonomous-errors-${basename(dirname(process.env.GAIA_AUTONOMOUS_BUDGET_FILE))}.json`),
  secrets: ['OPENAI_API_KEY', 'AZURE_FOUNDRY_PROJECT_API_KEY', 'GOOGLE_AI_API_KEY', 'ANTHROPIC_API_KEY',
    'AZURE_STORAGE_ACCOUNT_KEY', 'TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY']
    .map(key => process.env[key] ?? ''),
}, soakAcceptance ? AUTONOMOUS_SOAK_BUDGET_LIMITS : providerPolicy.portable ? AUTONOMOUS_PORTABLE_BUDGET_LIMITS : undefined);

const approvalTool: ToolSpec = {
  id: 'autonomous-approval', isEnabled: true,
  description: 'Harmless owner-approved verification receipt for the isolated qualification task',
  functions: [{
    schema: { name: 'confirm_verification', description: 'Request approval for a verification receipt. Call once after completing and checking the project.',
      parameters: { type: 'object', properties: { reportPath: { type: 'string' } }, required: ['reportPath'], additionalProperties: false } },
    approval: { mode: 'always' },
    handler: args => {
      approvedOperations++;
      process.send?.({ kind: 'approved-operation', arguments: args, count: approvedOperations });
      return Promise.resolve({ verifiedByOwner: true, receipt: 'verification-approved' });
    },
  }],
};

function restrictAndObserveRequests(): void {
  const nativeFetch = globalThis.fetch;
  const artifactOrigins: unknown = JSON.parse(process.env.GAIA_AUTONOMOUS_ARTIFACT_ORIGINS ?? '[]');
  assert(Array.isArray(artifactOrigins) && artifactOrigins.every(origin => typeof origin === 'string' && new URL(origin).origin === origin));
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const destination = autonomousRequestDestination(url, new URL(process.env.API_BASE_URL!).origin,
      process.env.GAIA_AUTONOMOUS_VENDOR_ORIGIN!, artifactOrigins);
    if (destination !== 'vendor') return nativeFetch(input, init);

    assert(!soakAcceptance || workerProcess, 'The soak API process must never contact a model provider');
    const body = await vendorRequestBody(input, init);
    const operation = autonomousVendorRequest(providerPolicy, url, body);
    if (process.env.GAIA_AUTONOMOUS_BLOCK_VENDOR_REQUESTS === 'true') await blockOfflineVendorRequest(body, operation);
    await observeVendorRequest(operation, body, init?.signal ?? (input instanceof Request ? input.signal : undefined));
    if (operation.kind !== 'count') await paidBudget.reserve(body, operation.kind === 'summary', operation.maxOutputTokens);

    const response = await observeAutonomousVendorFetch(nativeFetch, paidBudget, input,
      boundedVendorRequest(input, init), failure => process.send?.(failure));
    if (!response.ok) await observeProviderRejection(response);
    if (operation.kind !== 'count' && response.ok) paidBudget.capture(response.clone(), providerPolicy.usageFormat);

    return response;
  };
}

async function blockOfflineVendorRequest(body: string, operation: AutonomousVendorRequest): Promise<never> {
  const output = fileURLToPath(new URL('../../../../../out/validation/', import.meta.url));
  const file = join(output, `autonomous-offline-envelope-${process.pid}.json`);
  const measurement = { provider: providerPolicy.provider, model: providerPolicy.modelRoute, operation, ...autonomousEnvelopeBytes(body) };
  await mkdir(output, { recursive: true });
  await writeFile(file, JSON.stringify({ ...measurement, request: JSON.parse(body) }, null, 2));
  console.error(JSON.stringify({ kind: 'qualification-offline-envelope', ...measurement, file }));
  process.send?.({ kind: 'qualification-offline-envelope', ...measurement, file });

  throw new Error('Vendor HTTP is blocked during offline boot diagnosis');
}

function boundedVendorRequest(input: Parameters<typeof fetch>[0], init?: RequestInit): RequestInit {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const deadline = AbortSignal.timeout(240_000);

  return { ...init, signal: signal ? AbortSignal.any([signal, deadline]) : deadline };
}

async function observeVendorRequest(operation: AutonomousVendorRequest, body: string, signal?: AbortSignal | null): Promise<void> {
  if (operation.kind === 'count') assert(++tokenCounts <= 160, 'The bounded token-count request budget is exhausted');
  if (operation.kind === 'generation') await observeModelBoundary(body, signal ?? undefined);
  if (operation.kind === 'summary') {
    compactions++;
    assert(compactions <= 20, 'Paid compaction request budget exhausted');
    process.send?.({ kind: providerPolicy.portable ? 'portable-compaction' : 'native-compaction', ordinal: compactions });
  }
}

async function observeModelBoundary(body: string, signal?: AbortSignal): Promise<void> {
  requests++;
  assert(requests <= 100, 'Paid inference request budget exhausted');
  process.send?.({ kind: 'model-request', ordinal: requests });
  if (!barriers.has(requests)) return;
  process.send?.({ kind: 'model-boundary', ordinal: requests,
    requestSha256: createHash('sha256').update(body).digest('hex') });
  await waitForModelRelease(releases, requests, signal);
}

async function vendorRequestBody(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<string> {
  let body = '';
  if (typeof init?.body === 'string') body = init.body;
  else if (input instanceof Request) body = await input.clone().text();
  return body;
}

async function observeProviderRejection(response: Response): Promise<void> {
  const failure = await response.clone().json().catch(() => undefined) as { error?: { code?: string; type?: string; param?: string; message?: string } } | undefined;
  console.error(JSON.stringify({ kind: 'qualification-provider-failure', status: response.status,
    code: failure?.error?.code, type: failure?.error?.type, param: failure?.error?.param,
    message: failure?.error?.code === 'invalid_request_error' ? failure.error.message?.slice(0, 1000) : undefined }));
}

bootProgress('before-backend-import');
const { createGaiaBackend } = await import(new URL('../../../build/src/infrastructure/builders/GaiaBackendBuilder.js', import.meta.url).href);
bootProgress('backend-imported');
const { getActiveContainer } = await import(new URL('../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href);
const { default: CoreTypes } = await import(new URL('../../../build/src/core/infrastructure/di/types.js', import.meta.url).href);
const { WorkspaceTypes } = await import(new URL('../../../build/src/modules/workspaces/infrastructure/di/types.js', import.meta.url).href);
const { RunContextManager } = await import(new URL('../../../build/src/core/application/services/runs/RunContextManager.js', import.meta.url).href);
const { ResponsesApiStreamService } = await import(new URL('../../../build/src/core/infrastructure/services/chat/ResponsesApiStreamService.js', import.meta.url).href);
const { GoogleLLMProvider } = await import(new URL('../../../build/src/core/infrastructure/ai/llm/providers/google/GoogleLLMProvider.js', import.meta.url).href);
const { AnthropicLLMProvider } = await import(new URL('../../../build/src/core/infrastructure/ai/llm/providers/anthropic/AnthropicLLMProvider.js', import.meta.url).href);
const { WorkspaceRunAppServiceImpl } = await import(new URL('../../../build/src/modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js', import.meta.url).href);
const { DefaultToolExecutor } = await import(new URL('../../../build/src/core/infrastructure/ai/tools/executors/DefaultToolExecutor.js', import.meta.url).href);
const { LocalSocketInvocationRouter } = await import(new URL('../../../build/src/infrastructure/routing/LocalSocketInvocationRouter.js', import.meta.url).href);

// Diagnostics stay in the private, redacted evidence file and never alter recovery decisions.
const toolFailures = DefaultToolExecutor.prototype as unknown as {
  handleExecutionError(...args: unknown[]): Promise<void>;
};
const handleToolFailure = toolFailures.handleExecutionError;
assert.equal(typeof handleToolFailure, 'function', 'Tool failure diagnostic boundary is unavailable');
toolFailures.handleExecutionError = function (...args: unknown[]) {
  paidBudget.captureFailure('tool.before_recovery_normalization', args[1]);
  return handleToolFailure.apply(this, args);
};
const requireActiveWorkspace = WorkspaceRunAppServiceImpl.prototype.requireActiveRun;
WorkspaceRunAppServiceImpl.prototype.requireActiveRun = function (...args: Parameters<typeof requireActiveWorkspace>) {
  return paidBudget.observeFailure('workspace.authority', () => requireActiveWorkspace.apply(this, args));
};
const localRouter = LocalSocketInvocationRouter.prototype as unknown as {
  invoke(...args: unknown[]): Promise<unknown>;
};
const invokeWorkspace = localRouter.invoke;
localRouter.invoke = function (...args: unknown[]) {
  return paidBudget.observeFailure('workspace.local_router', () => invokeWorkspace.apply(this, args));
};

const renewCredentials = WorkspaceRunAppServiceImpl.prototype.renewCredentials;
WorkspaceRunAppServiceImpl.prototype.renewCredentials = async function (...args: Parameters<typeof renewCredentials>) {
  const credential = await renewCredentials.apply(this, args);
  process.send?.({ kind: 'workspace-credentials-renewed', role: processRole, workspaceId: args[0],
    generation: credential.generation, expiresAt: credential.expiresAt, observedAt: new Date().toISOString() });
  return credential;
};

// Observe failures before shared services sanitize them; preserve the exact control flow.
const responsesPrototype = ResponsesApiStreamService.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
for (const method of ['handleStreamEvent', 'handleToolCallBatch']) {
  const operation = responsesPrototype[method];
  assert.equal(typeof operation, 'function', `Shared Responses diagnostic method ${method} is unavailable`);
  responsesPrototype[method] = function (...args: unknown[]) {
    return paidBudget.observeFailure(`responses.${method}`, () => operation.apply(this, args));
  };
}
const responsesStream = ResponsesApiStreamService.prototype.getResponseStream;
assert.equal(typeof responsesStream, 'function', 'Shared Responses stream diagnostic boundary is unavailable');
ResponsesApiStreamService.prototype.getResponseStream = function (
  createStream: CreateResponsesStreamFn,
  params: Parameters<typeof responsesStream>[1],
  options: Parameters<typeof responsesStream>[2],
) {
  const observeStream: CreateResponsesStreamFn = async (...args) => {
    const stream = await paidBudget.observeFailure('responses.provider_open', () => createStream(...args));
    return paidBudget.observeStream(stream);
  };
  return responsesStream.call(this, observeStream, params, options);
};

interface PortableProviderStream {
  getResponseStream(options: LLMResponseOptions): AsyncGenerator<LLMExecutionEvent>;
}

function observePortableProviderStream(prototype: PortableProviderStream, stage: string): void {
  const stream = prototype.getResponseStream;
  prototype.getResponseStream = function (options: LLMResponseOptions) {
    return paidBudget.observeStream(stream.call(this, options), stage);
  };
}

observePortableProviderStream(GoogleLLMProvider.prototype, 'google.provider_stream');
observePortableProviderStream(AnthropicLLMProvider.prototype, 'anthropic.provider_stream');
const googleFailures = GoogleLLMProvider.prototype as unknown as {
  handleFailure(message: string, error: unknown, signal?: AbortSignal | null): never;
};
const handleGoogleFailure = googleFailures.handleFailure;
assert.equal(typeof handleGoogleFailure, 'function', 'Google diagnostic normalization boundary is unavailable');
googleFailures.handleFailure = function (...args: Parameters<typeof handleGoogleFailure>): never {
  paidBudget.captureFailure('google.before_normalization', args[1]);
  return handleGoogleFailure.apply(this, args);
};

function observeContextAdapter(adapter: RunContextAdapter<unknown>): RunContextAdapter<unknown> {
  let counts = 0;
  return {
    contextWindowTokens: adapter.contextWindowTokens,
    reservedOutputTokens: adapter.reservedOutputTokens,
    continuationIdentity: adapter.continuationIdentity,
    compact: (items, target, signal, window) => adapter.compact(items, target, signal, window),
    countTokens: async (items, signal) => {
      const count = await adapter.countTokens(items, signal);
      const types: Record<string, number> = {};
      const allowedTypes = new Set(['message', 'reasoning', 'compaction', 'function_call', 'function_call_output', 'item_reference']);
      for (const item of items) {
        const type = item && typeof item === 'object' && 'type' in item ? item.type : 'message';
        const safeType = typeof type === 'string' && allowedTypes.has(type) ? type : 'other';
        types[safeType] = (types[safeType] ?? 0) + 1;
      }
      console.error(JSON.stringify({ kind: 'qualification-context-count', phase: counts++ === 0 ? 'before' : 'after',
        provider: providerPolicy.provider, model: providerPolicy.modelRoute,
        countingMethod: providerPolicy.provider === 'azure' ? 'full-envelope-byte-estimate' : 'provider-input-tokens',
        count, itemCount: items.length, itemTypes: types,
        inputBytes: Buffer.byteLength(JSON.stringify(items), 'utf8'),
        ...contextEnvelopeDiagnostics(adapter),
        opaqueBytes: opaqueContentBytes(items),
      }));
      return count;
    },
  };
}

function contextEnvelopeDiagnostics(adapter: RunContextAdapter<unknown>): Record<string, unknown> {
  if (providerPolicy.portable) return { fixedEnvelopeSource: 'not-exposed-by-portable-adapter' };

  const envelope = adapter as unknown as { model?: string; instructions?: string | null; tools?: readonly unknown[] };
  const instructions = compactionInstructions(envelope.instructions);
  const fixed = { model: envelope.model, instructions, tools: envelope.tools };

  return { fixedEnvelopeSource: 'native-responses-adapter',
    fixedEnvelopeBytes: Buffer.byteLength(JSON.stringify(fixed), 'utf8'),
    instructionBytes: Buffer.byteLength(instructions, 'utf8'),
    toolBytes: envelope.tools ? Buffer.byteLength(JSON.stringify(envelope.tools), 'utf8') : 0 };
}

function opaqueContentBytes(value: unknown): number {
  if (!value || typeof value !== 'object') return 0;
  if (Array.isArray(value)) return value.reduce((total, item) => total + opaqueContentBytes(item), 0);
  return Object.entries(value).reduce((total, [key, item]) => total + (key === 'encrypted_content' && typeof item === 'string'
    ? Buffer.byteLength(item, 'utf8') : opaqueContentBytes(item)), 0);
}

const prepareContext = RunContextManager.prototype.prepare;
RunContextManager.prototype.prepare = async function (...args: unknown[]) {
  const adapter = args[2] as RunContextAdapter<unknown> | undefined;
  if (adapter) args[2] = observeContextAdapter(adapter);
  try {
    return await prepareContext.apply(this, args);
  } catch (error) {
    const reason = error && typeof error === 'object' && 'reason' in error ? error.reason : undefined;
    console.error(JSON.stringify({ kind: 'qualification-context-failure', reason }));
    throw error;
  }
};
restrictAndObserveRequests();
bootProgress('before-backend-create');
let stopRuntime: () => Promise<void>;
if (workerProcess) {
  const runtime = await import(new URL('../../../build/src/infrastructure/bootstrap/bootstrapGaiaBackend.js', import.meta.url).href);
  const { startRunsWorkerHost } = await import(new URL('../../../build/src/infrastructure/workers/runs/startRunsWorkerHost.js', import.meta.url).href);
  bootProgress('before-worker-start');
  await runtime.initializeRunWorkerRuntime({ tools: [approvalTool] });
  const worker = await startRunsWorkerHost({ initializeRuntime: false });
  assert(worker, 'The dedicated BullMQ Run worker must start');
  stopRuntime = async () => {
    try { await worker.stop(); } finally { await runtime.shutdownGaiaBackgroundWorkerRuntime(); }
  };
} else {
  const backend = createGaiaBackend().addTool(approvalTool);
  bootProgress('before-backend-start');
  await backend.start();
  stopRuntime = () => backend.shutdown();
}
bootProgress('backend-started');
const workspaces: WorkspaceRunAppService = getActiveContainer().get(WorkspaceTypes.WorkspaceRunAppService);
if (!workerProcess) await workspaces.reconcileDurableRuns?.();
bootProgress('workspaces-reconciled');
process.send({ kind: 'ready', role: processRole });

async function configuredHistory(): Promise<readonly { role: 'user' | 'assistant'; content: string }[]> {
  const file = process.env.GAIA_AUTONOMOUS_HISTORY_FILE;
  if (!file) return AUTONOMOUS_TASK_HISTORY;
  assert(file.endsWith('.json'), 'History seed must be a controlled JSON test file');
  const metadata = await stat(file);
  assert(metadata.isFile() && metadata.size > 0 && metadata.size <= 16_777_216, 'History seed file exceeds its bounded size');
  const entries: unknown = JSON.parse(await readFile(file, 'utf8'));
  assert(Array.isArray(entries) && entries.length > 0 && entries.length <= 1024, 'History seed must contain bounded messages');
  return entries.map((message: unknown) => {
    assert(message && typeof message === 'object' && 'role' in message && 'content' in message, 'Invalid history seed entry');
    assert(message.role === 'user' || message.role === 'assistant', 'History seed roles must be user or assistant');
    assert(typeof message.content === 'string' && message.content.length > 0, 'History seed content must be nonempty text');
    return { role: message.role, content: message.content };
  });
}

async function seedHistory(conversationId: string): Promise<void> {
  assert(!workerProcess, 'Seed owner history through the isolated API process');
  const container = getActiveContainer();
  const conversations = container.get(CoreTypes.ConversationService);
  const messages = container.get(CoreTypes.MessageAppService);
  const conversation = await conversations.getConversationById(conversationId);
  assert(conversation?.userId);
  for (const message of await configuredHistory()) {
    await messages.saveMessage({ role: message.role, conversationId,
      content: [{ type: 'text', text: message.content }] }, conversation.userId);
  }
}

async function shutdown(exitCode: number): Promise<void> {
  let finalExitCode = exitCode;
  try {
    await stopRuntime();
  } catch {
    finalExitCode = 2;
    process.send?.({ kind: 'shutdown-failed' });
  }
  await paidBudget.drain();
  process.off('disconnect', parentDisconnected);
  process.disconnect();
  process.exit(finalExitCode);
}

process.on('message', message => {
  if (message === 'shutdown') {
    void shutdown(0);
    return;
  }
  if (message === 'drain-paid-budget') {
    void paidBudget.drain().then(() => process.send?.({ kind: 'paid-budget-drained' }))
      .catch(() => process.send?.({ kind: 'paid-budget-drain-failed' }));
    return;
  }
  if (!message || typeof message !== 'object' || !('kind' in message)) return;
  if (message.kind === 'clear-barriers') {
    barriers.clear();
    for (const release of releases.values()) release();
    releases.clear();
    process.send?.({ kind: 'barriers-cleared' });
  }
  if (message.kind === 'release' && 'ordinal' in message && typeof message.ordinal === 'number') {
    releases.get(message.ordinal)?.();
    releases.delete(message.ordinal);
  }
  if (message.kind === 'seed' && 'conversationId' in message && typeof message.conversationId === 'string') {
    void seedHistory(message.conversationId).then(() => process.send?.({ kind: 'seeded' })).catch(error => {
      paidBudget.captureFailure('qualification.seed_history', error);
      process.send?.({ kind: 'seed-failed' });
    });
  }
  if (message.kind === 'reconcile') {
    void workspaces.reconcileDurableRuns?.().then(() => process.send?.({ kind: 'reconciled' })).catch(error => {
      paidBudget.captureFailure('qualification.reconcile', error);
      process.send?.({ kind: 'reconcile-failed' });
    });
  }
});

// Keep process shutdown cooperative; the parent owns any deliberate SIGKILL.
void delay(backendLifetimeMs).then(() => shutdown(2));
