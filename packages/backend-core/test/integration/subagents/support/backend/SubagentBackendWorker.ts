import { observeMediaGenerationTransport, withMediaGenerationRun } from '../../../../acceptance/runs/media/RunMediaTransportObservation.ts';
import type { SubagentRunCoordinator } from '../../../../../src/core/domain/ports/services/runs/SubagentRunCoordinator.js';
import type { ToolProcessor } from '../../../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import type { LoggerService } from '../../../../../src/core/domain/ports/services/LoggerService.js';
import type { ToolRegistry } from '../../../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { observeRunCompactionCalibration } from '../../../../acceptance/runs/RunCompactionCalibration.ts';
import { observeRunResultBudget } from '../../../../acceptance/runs/RunResultBudgetObservation.ts';
import { observeRunMediaContext, observeMediaUsage, createMediaChildStartGate, observeMediaTransport } from '../../../../acceptance/runs/media/RunMediaContextObservation.ts';
import { installSubagentLiveVoiceRequestBound } from '../providers/SubagentLiveVoiceRequestBound.ts';
import type { LLMProviderRegistry } from '../../../../../src/core/domain/ports/ai/llm/LLMProviderRegistry.js';
import type { RunExecutionSessionFactory } from '../../../../../src/core/domain/services/runs/RunExecutionSession.js';
import { runLiveBudgetFetch, runLiveBudgetMaximumFromEnvironment } from '../../../../acceptance/runs/RunLiveRequestBudget.ts';
import { runQualificationProvider } from '../../../../acceptance/runs/RunQualificationProvider.ts';
import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunRecoveryService } from '../../../../../src/core/domain/services/runs/RunRecoveryService.js';
import { subagentFixtureProvider } from '../providers/SubagentFixtureProvider.ts';
import { fastSubagentQueueRecoveryTiming } from './SubagentDistributedResources.ts';
import { subagentDurableLongevityProvider } from '../longevity/SubagentLongevityProvider.ts';
import { readLongevityMetadata } from '../longevity/SubagentLongevityDiagnostics.ts';
import { observeLongevityWorkspaceRenewals, cleanupLongevityWorkspaces, readLongevityWorkspaceInventory } from '../longevity/SubagentLongevityWorkspaces.ts';
import { observeLongevityWorkspaceStarts } from '../longevity/SubagentLongevityRunners.ts';
import type { WorkspaceRunnerProviderService } from '../../../../../src/modules/workspaces/domain/ports/providers/WorkspaceRunnerProviderService.js';
import { trackSubagentFixtureWorkspaces } from './SubagentWorkspaceCleanup.ts';
import { admitSubagentFixtureVoiceRun } from '../voice/SubagentVoiceAdmission.ts';
import { subagentFailureLocations } from '../diagnostics/SubagentFailureDiagnostics.ts';
import { installSubagentJoinClaimBarrier } from '../barriers/SubagentJoinClaimBarrier.ts';
import { installSubagentProgressClaimBarrier } from '../barriers/SubagentProgressClaimBarrier.ts';
import { installSubagentReportReplyGate } from '../barriers/SubagentReportReplyGate.ts';
import type { SubagentProgressService } from '../../../../../src/core/application/services/subagents/SubagentProgressService.js';
import type { RunApprovalDao } from '../../../../../src/core/infrastructure/persistence/dao/RunApprovalDao.js';
import type { ConversationRepository } from '../../../../../src/core/domain/ports/repositories/conversations/ConversationRepository.js';
import type { MessageRepository } from '../../../../../src/core/domain/ports/repositories/conversations/MessageRepository.js';
import type { VoiceSessionRepository } from '../../../../../src/core/domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceRunAdmission } from '../../../../../src/core/application/services/voice/runs/VoiceRunAdmission.js';
import type { WorkspaceRunAppService } from '../../../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import { isRecoveryDiagnosticsRequest, readSubagentRecoveryDiagnostics } from '../diagnostics/SubagentRecoveryDiagnostics.ts';
import type { Knex } from 'knex';
import type { ConfigService } from '@gaia-framework/config';
import type { RunSchedulingPolicy } from '../../../../../src/core/domain/services/runs/RunSchedulingPolicy.js';
import type { RunProcessingLeaseService } from '../../../../../src/core/domain/services/runs/RunProcessingLeaseService.js';
import { seedSubagentFixtureUsers } from './SubagentFixtureUsers.ts';
import type { UserRepository } from '../../../../../src/modules/user/domain/ports/repositories/UserRepository.js';
import type { AllowedUserRepository } from '../../../../../src/modules/auth/domain/ports/repositories/AllowedUserRepository.js';
import { installSubagentScriptedVoiceFixture, type ScriptedVoiceCommand } from '../voice/SubagentScriptedVoiceFixture.ts';
import type { VoiceProvider } from '../../../../../src/core/domain/ports/speech/VoiceProvider.js';
import type { RunAppService } from '../../../../../src/core/application/services/runs/RunAppService.js';
import type { ApprovalDemoToolService } from '../../../../../src/core/infrastructure/ai/tools/implementations/approval-demo/ApprovalDemoToolService.js';

assert(process.send && process.env.HOST === '127.0.0.1'
  && process.env.GAIA_SUBAGENT_FIXTURE_PROCESS === 'true');

// Fail closed before an accidental vendor request from this disposable fixture.
const nativeFetch = globalThis.fetch;
const budgetProfile = process.env.OPENAI_ACCEPTANCE_CHAT_MODEL ? 'gpt41-mini-chat' : undefined;
const providerFetch = process.env.OPENAI_ACCEPTANCE_BUDGET_PATH
  ? await (await import('../../../../acceptance/providers/support/SubagentOpenAIRequestBudget.ts'))
    .budgetOpenAIAcceptanceFetch(process.env.OPENAI_ACCEPTANCE_BUDGET_PATH, nativeFetch,
      budgetProfile)
  : nativeFetch;
const liveProvider = process.env.GAIA_SUBAGENT_LIVE_PROVIDER;
const officialHosts: Record<string, string[]> = {
  openai: ['api.openai.com'],
  google: ['generativelanguage.googleapis.com'],
  anthropic: ['api.anthropic.com'],
  groq: ['api.groq.com'],
  azure: []
};
const liveProviders = process.env.GAIA_SUBAGENT_LIVE_PROVIDERS?.split(',') ?? (liveProvider ? [liveProvider] : []);
assert(liveProviders.every(provider => Object.hasOwn(officialHosts, provider)));
const providerHosts = new Set(liveProviders.flatMap(provider => officialHosts[provider]));
if (process.env.GAIA_SUBAGENT_VOICE_PROVIDER) {
  assert.equal(process.env.GAIA_SUBAGENT_VOICE_PROVIDER, 'openai');
  const direct = liveProvider === 'openai' && process.env.DEFAULT_MODEL === 'openai/gpt-6.2-sol' && !!process.env.GAIA_SPOKEN_TOOL_TRACE;
  assert(liveProvider === 'azure' || direct);
  assert.equal(process.env.OPENAI_LLM_PROVIDER_ENABLED, String(direct));
  providerHosts.add('api.openai.com');
}
for (const provider of liveProviders) {
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith(`${provider.toUpperCase()}_`) || !value) continue;

    try {
      providerHosts.add(new URL(value).hostname);
    } catch { /* Only explicit endpoint URLs add hosts. */ }
  }
}
const runLiveBudgetPath = process.env.OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH ?? process.env.AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH;
const liveBudgetMaximum = runLiveBudgetMaximumFromEnvironment(process.env, runLiveBudgetPath);
const resultBudgetEvidence = process.env.GAIA_RESULT_BUDGET_EVIDENCE_PATH;
const mediaContextEvidence = process.env.GAIA_MEDIA_CONTEXT_EVIDENCE_PATH;
if (mediaContextEvidence) {
  assert(liveProvider === 'azure' && liveProviders.length === 1 && runLiveBudgetPath && !resultBudgetEvidence
    && process.env.GAIA_DEPLOYMENT_MODE === 'standalone' && !process.env.GAIA_SUBAGENT_VOICE_PROVIDER,
  'Media qualification requires an isolated bounded Azure fixture');
}
if (resultBudgetEvidence) {
  assert(liveProvider === 'azure' && liveProviders.length === 1 && runLiveBudgetPath
    && process.env.GAIA_DEPLOYMENT_MODE === 'standalone' && process.env.GAIA_PROCESS_ROLE === 'combined'
    && !process.env.GAIA_SUBAGENT_VOICE_PROVIDER, 'Result-budget evidence is isolated text-only Azure qualification');
}
const physicalFetch = mediaContextEvidence ? observeMediaGenerationTransport(providerFetch,
  event => appendFile(mediaContextEvidence + '.generations.jsonl', JSON.stringify(event) + '\n')) : providerFetch;
const selectedFetch = runLiveBudgetPath ? await runLiveBudgetFetch(runLiveBudgetPath, physicalFetch, providerHosts,
  { ...liveBudgetMaximum, ...(resultBudgetEvidence || mediaContextEvidence || process.env.OPENAI_ORDER_DECISION_CATALOG
      ? { maximumInputBytes: 262144 as const } : {}),
    ...(mediaContextEvidence ? { maximumOutputTokens: 8192 as const } : {}) }) : providerFetch;
const observedFetch = mediaContextEvidence ? observeMediaTransport(selectedFetch, `${mediaContextEvidence}.transport.private.jsonl`) : selectedFetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  if (process.env.GAIA_DELEGATION_COMPARISON && process.env.OPENWEATHER_TOOL_ENABLED === 'true'
    && url.origin === 'https://api.openweathermap.org' && url.pathname === '/data/2.5/weather'
    && init?.method === 'GET' && url.searchParams.get('appid') === process.env.OPENWEATHER_API_KEY) {
    const start = Date.now();
    const response = await nativeFetch(input, { ...init, redirect: 'error' });
    if (response.ok) {
      const { z } = await import('zod');
      const observed = z.object({ main: z.object({ temp: z.number() }), weather: z.array(z.object({ main: z.string() })).nonempty() }).parse(await response.clone().json());
      await appendFile(process.env.GAIA_SPOKEN_TOOL_TRACE!, JSON.stringify({stage: 'weather-result', start, at: Date.now(),
        location: url.searchParams.get('q'), temperature: observed.main.temp, unit: url.searchParams.get('units'),
        conditions: observed.weather[0].main, forecast: observed.weather.slice(0, 2).map(item => item.main)}) + '\n');
    }

    return response;
  }
  assert((url.protocol === 'http:' && url.hostname === '127.0.0.1') || (url.protocol === 'https:' && providerHosts.has(url.hostname)), 'Fixture forbids unselected external HTTP');

  return observedFetch(input, init);
};

if (!liveProvider) process.stderr.write('Synthetic fixture loading backend modules.\n');
const telemetry = process.env.OTEL_ENABLED === 'true'
  ? await import(new URL('../../../../../build/src/instrumentation.js', import.meta.url).href) : undefined;
await telemetry?.initializeGaiaTelemetry();
const { createGaiaBackend }: typeof import('../../../../../src/index.js') =
  await import(new URL('../../../../../build/src/index.js', import.meta.url).href);
if (!liveProvider) process.stderr.write('Synthetic fixture loaded backend modules.\n');

const isWorker = process.env.GAIA_PROCESS_ROLE === 'worker';
if (process.env.OPENAI_ACCEPTANCE_CHAT_MODEL) {
  const { installSubagentFixtureOpenAIChatModel } = await import('../providers/SubagentLiveProviderConfiguration.ts');
  const { openaiModelInfo } = await import(new URL('../../../../../build/src/core/infrastructure/ai/llm/providers/openai/OpenAIConfig.js', import.meta.url).href);

  installSubagentFixtureOpenAIChatModel(process.env, openaiModelInfo);
}
const comparison = Boolean(process.env.GAIA_DELEGATION_COMPARISON);
let comparisonEntry: URL | undefined;
if (comparison) {
  const { writeFile } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  comparisonEntry = pathToFileURL(join(process.env.GAIA_DELEGATION_COMPARISON!, 'comparison-worker.mjs'));
  const worker = new URL('../../../../acceptance/voice/fixtures/ComparisonMediaWorker.ts', import.meta.url).href;
  await writeFile(comparisonEntry, 'import { tsImport } from ' + JSON.stringify(import.meta.resolve('tsx/esm/api'))
    + '; await tsImport(' + JSON.stringify(worker) + ', import.meta.url);');
}
const backend = createGaiaBackend(comparisonEntry ? { voiceMedia: { workerEntrypoint: comparisonEntry } } : undefined);
const cartQuantities = new Map<string, number>();
const hostedCart = process.env.GAIA_TEST_RESPONSES_CART === 'true';
if (hostedCart || comparison) {
  assert(!isWorker && (!liveProvider || comparison && liveProvider === 'openai'));
  const { hostedCartRun } = await import('../../../../acceptance/voice/fixtures/HostedCartRun.ts');
  backend.addLLMProviderFactory(hostedCartRun);
}
if (hostedCart || process.env.GAIA_TEST_DRIVE_THROUGH === 'true') {
  assert(process.env.GAIA_SPOKEN_TOOL_TRACE && (hostedCart || liveProvider) && !isWorker);
  const { driveThroughCart } = await import('../../../../acceptance/voice/fixtures/DriveThroughCart.ts');
  const store = comparison ? (await import('../../../../acceptance/voice/fixtures/ComparisonCartStore.ts'))
    .openComparisonCartStore(process.env.GAIA_DELEGATION_COMPARISON!) : undefined;
  if (store) process.once('exit', () => store.close());
  backend.addTool(driveThroughCart(process.env.GAIA_SPOKEN_TOOL_TRACE, cartQuantities, store));
}
if (process.env.GAIA_COORDINATION_QUALIFICATION_DIRECTORY) {
  assert(liveProvider === 'azure' && !isWorker && runLiveBudgetPath);
  const { createCoordinationWorkspaceTool } = await import('../../../../acceptance/providers/support/CoordinationWorkspace.ts');

  backend.addTool(await createCoordinationWorkspaceTool(process.env.GAIA_COORDINATION_QUALIFICATION_DIRECTORY));
}
if (process.env.GAIA_WORKFLOW_REVIEW_FIXTURE) {
  assert(!isWorker && !liveProvider);
  const { fixtureReviewTool, reviewProvider } = await import('../../../../acceptance/workflows/GitHubReviewFixture.ts');
  backend.addTool(await fixtureReviewTool(process.env.GAIA_WORKFLOW_REVIEW_FIXTURE));
  backend.addLLMProviderFactory(reviewProvider);
}
if (process.env.GAIA_WORKFLOW_AUTHORING_FIXTURE) {
  assert(!isWorker && !liveProvider);
  const { authoringProvider, createInventoryTool } = await import('../../../../acceptance/workflows/WorkflowAuthoringFixture.ts');
  backend.addTool(await createInventoryTool(process.env.GAIA_WORKFLOW_AUTHORING_FIXTURE));
  backend.addLLMProviderFactory(authoringProvider);
}
if (!liveProvider) backend.addLLMProviderFactory(subagentFixtureProvider);
const unified = process.env.GAIA_UNIFIED_QUALIFICATION_DIRECTORY !== undefined;
assert(!unified || !liveProvider);
if (unified) backend.addLLMProviderFactory(runQualificationProvider);
const longevity = process.env.GAIA_SUBAGENT_LONGEVITY_DIRECTORY !== undefined;
assert(!longevity || !liveProvider, 'Longevity never enables paid providers');
if (longevity) backend.addLLMProviderFactory(subagentDurableLongevityProvider);
const bootstrap = await import(new URL('../../../../../build/src/infrastructure/bootstrap/bootstrapGaiaBackend.js', import.meta.url).href);
if (isWorker) {
  await bootstrap.initializeRunWorkerRuntime({
    llmProviderFactories: liveProvider ? []
      : [subagentFixtureProvider, ...(longevity ? [subagentDurableLongevityProvider] : []), ...(unified ? [runQualificationProvider] : [])]
  });
} else {
  if (!liveProvider) process.stderr.write('Synthetic fixture preparing API.\n');

  await backend.prepare();
}
if (!liveProvider) process.stderr.write('Synthetic fixture prepared runtime.\n');

const { getActiveContainer } = await import(
  new URL('../../../../../build/src/infrastructure/runtime/runtimeContext.js', import.meta.url).href
);
const { default: types } = await import(
  new URL('../../../../../build/src/core/infrastructure/di/types.js', import.meta.url).href
);
const engine = getActiveContainer().get(types.RunEngine);
let expectedDecisionCatalog: string[] | undefined;
if (process.env.GAIA_TEST_DRIVE_THROUGH === 'true' && process.env.OPENAI_ORDER_DECISION_CATALOG) {
  const { installCartBenchmarkCatalog } = await import('../../../../acceptance/voice/fixtures/CartDecisions.ts');
  expectedDecisionCatalog = await installCartBenchmarkCatalog(getActiveContainer().get(types.ToolRegistry) as ToolRegistry,
    process.env.OPENAI_ORDER_DECISION_CATALOG);
}
if (process.env.GAIA_SPOKEN_TOOL_TRACE && !hostedCart) {
  assert(['azure', 'openai'].includes(liveProvider ?? '') && !isWorker);
  if (process.env.GAIA_TEST_SUPPRESS_CART_HANDOFF === 'true') {
    const { omitCartCorrectionHandoff } = await import('../../../../acceptance/voice/fixtures/DriveThroughCart.ts');
    omitCartCorrectionHandoff(getActiveContainer().get(types.VoiceDelegationCoordinator), cartQuantities, process.env.GAIA_SPOKEN_TOOL_TRACE);
  }
  const { observeSpokenTools } = await import('../../../../acceptance/voice/support/SpokenToolObservation.ts');
  const { latencyEnabled } = await import('../../../../../src/shared/utils/diagnostics/LatencyDiagnostics.ts');
  const logger = getActiveContainer().get(types.LoggerService) as LoggerService;
  observeSpokenTools(getActiveContainer().get(types.VoiceTaskIntentResolver),
    getActiveContainer().get(types.ApprovalDemoToolService), getActiveContainer().get(types.ToolInvocationService), process.env.GAIA_SPOKEN_TOOL_TRACE,
    process.env.GAIA_TEST_DRIVE_THROUGH === 'true' || latencyEnabled(logger) ? {
      expectedDecisionCatalog,
      logger,
      sessions: getActiveContainer().get(types.VoiceSessionRepository),
      provider: await (getActiveContainer().get(types.LLMProviderRegistry) as LLMProviderRegistry)
        .getLlmProviderForModel(process.env.DEFAULT_MODEL!)
    } : undefined);
}
if (process.env.OPENAI_ORDER_DECISION_REPORT) {
  assert(liveProvider === 'openai' && !isWorker);
  const { benchmarkCartDecisions } = await import('../../../../acceptance/voice/fixtures/CartDecisions.ts');
  const { writeFile } = await import('node:fs/promises');
  const points = await benchmarkCartDecisions(getActiveContainer().get(types.LLMProviderRegistry));
  await writeFile(process.env.OPENAI_ORDER_DECISION_REPORT, JSON.stringify(points));
}

if (process.env.GAIA_COORDINATION_QUALIFICATION_DIRECTORY) {
  const processor = getActiveContainer().get(types.ToolProcessor) as ToolProcessor;
  const schemas = processor.getSchemasForTools([{ name: 'coordination_workspace' }]);

  assert.deepEqual(schemas.map(schema => schema.name).sort((left, right) => left.localeCompare(right)),
    ['coordination_read', 'coordination_validate', 'coordination_write'],
    'All coordination scratch tools must be exposed before any inference');
}
const scriptedVoice = process.env.GAIA_SUBAGENT_SCRIPTED_VOICE === 'true' ? await (async () => {
  assert(!liveProvider && !isWorker, 'Scripted voice is confined to the provider-free combined fixture');
  const container = getActiveContainer();

  const liveProviders = container.getAll(types.LiveVoiceProvider) as VoiceProvider[];
  const provider = liveProviders
    .find(candidate => candidate.model().id === 'openai:gpt-live-1.1');
  assert(provider, 'The scripted voice fixture requires the GPT-Live provider');

  return installSubagentScriptedVoiceFixture({
    provider,
    providers: container.get(types.LLMProviderRegistry) as LLMProviderRegistry,
    runs: container.get(types.RunAppService) as RunAppService,
    database: container.get(types.KnexClient) as Knex,
    calculator: container.get(types.ApprovalDemoToolService) as ApprovalDemoToolService
  });
})() : undefined;
if (process.env.GAIA_SUBAGENT_VOICE_PROVIDER === 'openai' && runLiveBudgetPath) {
  assert(liveProvider === 'azure' || liveProvider === 'openai' && process.env.GAIA_SPOKEN_TOOL_TRACE,
    'Internal voice qualification requires the selected accounted fixture');
  await installSubagentLiveVoiceRequestBound(getActiveContainer().get(types.LLMProviderRegistry) as LLMProviderRegistry,
    process.env.DEFAULT_MODEL!);
}
if (process.env.GAIA_UNIFIED_COMPACTION_CALIBRATION_PATH) {
  assert(liveProvider === 'azure' && process.env.DEFAULT_MODEL === 'azure/gpt-6.1-sol');
  observeRunCompactionCalibration(getActiveContainer().get(types.RunExecutionSessionFactory) as RunExecutionSessionFactory,
    process.env.GAIA_UNIFIED_COMPACTION_CALIBRATION_PATH);
}
if (resultBudgetEvidence) {
  const processor = getActiveContainer().get(types.ToolProcessor) as ToolProcessor;
  const schemas = processor.getSchemasForTools([{ name: 'run_tool_result_read' }, { name: 'run_tool_result_list' }]);
  assert.deepEqual(schemas.map(schema => schema.name).sort((left, right) => left.localeCompare(right)), ['run_tool_result_list', 'run_tool_result_read'],
    'Result-budget qualification requires actual retained-result tool schemas before inference');
  observeRunResultBudget(getActiveContainer().get(types.RunExecutionSessionFactory) as RunExecutionSessionFactory,
    resultBudgetEvidence);
}
if (mediaContextEvidence) {
  const processor = getActiveContainer().get(types.ToolProcessor) as ToolProcessor;
  const schemas = processor.getSchemasForTools([{ name: 'run_media_read' }, { name: 'run_media_list' }]);

  assert.deepEqual(schemas.map(schema => schema.name).sort((left, right) => left.localeCompare(right)),
    ['run_media_list', 'run_media_read']);
  observeRunMediaContext(getActiveContainer().get(types.RunExecutionSessionFactory) as RunExecutionSessionFactory, mediaContextEvidence);
  observeMediaUsage(getActiveContainer().get(types.SubagentRunCoordinator) as SubagentRunCoordinator,
    `${mediaContextEvidence}.usage`, createMediaChildStartGate(async runId => {
      const db = getActiveContainer().get(types.KnexClient) as Knex;
      const row = await db('subagent_admissions').where({ runId }).first('rootRunId') as { rootRunId: string } | undefined;
      return row?.rootRunId;
    }));
}
const stopReportReplyGate = process.env.GAIA_SUBAGENT_FIXTURE_REPORT_REPLY_GATE
  ? installSubagentReportReplyGate(getActiveContainer().get(types.SubagentProgressService) as SubagentProgressService,
    process.env.GAIA_SUBAGENT_FIXTURE_REPORT_REPLY_GATE) : () => { };
if (process.env.GAIA_SUBAGENT_FIXTURE_USERS_SECRET && !isWorker) {
  assert(!liveProvider, 'Additional users require the synthetic fixture');
  await seedSubagentFixtureUsers(JSON.parse(process.env.GAIA_SUBAGENT_FIXTURE_USERS_SECRET),
    getActiveContainer().get(Symbol.for('UserRepository')) as UserRepository,
    getActiveContainer().get(Symbol.for('AllowedUserRepository')) as AllowedUserRepository);
}
if (process.env.GAIA_SUBAGENT_JOIN_CLAIM_BARRIER) {
  assert(!liveProvider, 'Join crash injection is synthetic only');
  installSubagentJoinClaimBarrier(getActiveContainer().get(types.RunApprovalDao) as RunApprovalDao,
    process.env.GAIA_SUBAGENT_JOIN_CLAIM_BARRIER);
}
if (process.env.GAIA_SUBAGENT_PROGRESS_CLAIM_BARRIER) {
  assert(!liveProvider, 'Progress crash injection is synthetic only');
  installSubagentProgressClaimBarrier(getActiveContainer().get(types.RunApprovalDao) as RunApprovalDao,
    process.env.GAIA_SUBAGENT_PROGRESS_CLAIM_BARRIER);
}
let finishOwnedWorkspaces = async () => { };
if (process.env.WORKSPACE_EXECUTOR_ENABLED === 'true') {
  const { WorkspaceTypes } = await import(new URL('../../../../../build/src/modules/workspaces/infrastructure/di/types.js', import.meta.url).href);
  const workspaceService = getActiveContainer().get(WorkspaceTypes.WorkspaceRunAppService) as WorkspaceRunAppService;

  finishOwnedWorkspaces = longevity
    ? async () => {
      await cleanupLongevityWorkspaces(getActiveContainer().get(types.KnexClient) as Knex, workspaceService, true);
    }
    : trackSubagentFixtureWorkspaces(workspaceService);

  if (longevity) {
    observeLongevityWorkspaceRenewals(workspaceService, process.env.GAIA_SUBAGENT_LONGEVITY_DIRECTORY!);
    observeLongevityWorkspaceStarts(getActiveContainer().get(WorkspaceTypes.WorkspaceRunnerProviderService) as WorkspaceRunnerProviderService,
      process.env.GAIA_SUBAGENT_LONGEVITY_DIRECTORY!);
  }
}
const startRun = engine.startRun.bind(engine);
engine.startRun = async (input: unknown) => {
  try {
    if (mediaContextEvidence) {
      assert(input && typeof input === 'object' && 'runId' in input && typeof input.runId === 'string');
      await withMediaGenerationRun(input.runId, () => startRun(input));
    } else await startRun(input);
  } catch (error) {
    if (liveProvider) {
      process.stderr.write(`Live execution failure locations: ${JSON.stringify(subagentFailureLocations(error))}\n`);
    }

    if (!liveProvider) {
      process.stderr.write(`Synthetic execution failure: ${error instanceof Error ? error.stack : String(error)}\n`);

      if (error instanceof Error && error.cause instanceof Error)
        process.stderr.write(`Synthetic cause: ${error.cause.stack}\n`);
    }

    throw error;
  }
};

if (longevity) {
  const recovery = getActiveContainer().get(types.RunRecoveryService) as RunRecoveryService;
  const recover = recovery.recoverStaleRuns.bind(recovery);

  recovery.recoverStaleRuns = async () => {
    const count = await recover();

    await appendFile(join(process.env.GAIA_SUBAGENT_LONGEVITY_DIRECTORY!, `longevity-recovery-scans-${process.pid}.jsonl`),
      JSON.stringify({
        pid: process.pid,
        at: new Date().toISOString(),
        recoveredCount: count,
        role: process.env.GAIA_PROCESS_ROLE
      }) + '\n');

    return count;
  };
}
const workerHost = isWorker ? await (await import(new URL(
  '../../../../../build/src/infrastructure/workers/runs/startRunsWorkerHost.js', import.meta.url
).href)).startRunsWorkerHost({
  initializeRuntime: false,
  queueRecoveryTiming: process.env.GAIA_SUBAGENT_FIXTURE_FAST_QUEUE_RECOVERY === 'true'
    ? fastSubagentQueueRecoveryTiming : undefined
}) : undefined;
const workerHealth = isWorker ? await (await import(new URL('../../../../../build/src/infrastructure/server/startWorkerHealthServer.js', import.meta.url).href))
  .startWorkerHealthServer(Number(process.env.GAIA_WORKER_HEALTH_PORT), getActiveContainer().get(types.LoggerService)) : undefined;
if (!isWorker) await backend.start();
if (!liveProvider) process.stderr.write('Synthetic fixture runtime ready.\n');

process.send?.({ type: 'ready' });
process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'runSnapshot') return;

  assert(!liveProvider && 'runId' in message && typeof message.runId === 'string' && 'requestId' in message);
  const database = getActiveContainer().get(types.KnexClient) as Knex;

  void database('run_execution_snapshots').where({ runId: message.runId }).first('payload')
    .then(row => {
      assert(row, 'Fixture Run snapshot must exist');
      const result: unknown = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;

      process.send?.({ requestId: message.requestId, result });
    })
    .catch(() => process.send?.({ requestId: message.requestId, error: 'Fixture Run snapshot unavailable' }));
});
process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'scriptedVoice') return;

  assert(scriptedVoice && 'requestId' in message && 'command' in message);
  void scriptedVoice(message.command as ScriptedVoiceCommand)
    .then(result => process.send?.({ requestId: message.requestId, result }))
    .catch(error => process.send?.({
      requestId: message.requestId,
      error: error instanceof Error ? error.message : 'Synthetic voice control failed'
    }));
});
process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'longevityWorkspaceInventory') return;

  assert(longevity && !liveProvider && !isWorker && 'requestId' in message);
  void readLongevityWorkspaceInventory(getActiveContainer().get(types.KnexClient) as Knex)
    .then(result => process.send?.({ requestId: message.requestId, result }))
    .catch(() => process.send?.({ requestId: message.requestId, error: 'Owned workspace inventory unavailable' }));
});
process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'longevityWorkspaceCleanup') return;

  assert(longevity && !liveProvider && !isWorker && 'preserveArtifacts' in message
    && typeof message.preserveArtifacts === 'boolean' && 'requestId' in message);
  const preserveArtifacts = message.preserveArtifacts;

  void (async () => {
    const { WorkspaceTypes } = await import(new URL('../../../../../build/src/modules/workspaces/infrastructure/di/types.js', import.meta.url).href);

    return cleanupLongevityWorkspaces(getActiveContainer().get(types.KnexClient) as Knex,
      getActiveContainer().get(WorkspaceTypes.WorkspaceRunAppService) as WorkspaceRunAppService, preserveArtifacts);
  })().then(result => process.send?.({ requestId: message.requestId, result }))
    .catch(() => process.send?.({ requestId: message.requestId, error: 'Owned workspace cleanup failed' }));
});
process.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'longevityMetadata') return;

  assert(longevity && !liveProvider && 'runId' in message && typeof message.runId === 'string' && 'requestId' in message);
  void readLongevityMetadata(getActiveContainer().get(types.KnexClient) as Knex, message.runId)
    .then(result => process.send?.({ requestId: message.requestId, result }))
    .catch(() => process.send?.({ requestId: message.requestId, error: 'Owned longevity metadata unavailable' }));
});
process.on('message', message => {
  if (!isRecoveryDiagnosticsRequest(message)) return;

  assert(!liveProvider, 'Recovery diagnostics are synthetic only');
  const container = getActiveContainer();

  void readSubagentRecoveryDiagnostics(message.runId, {
    database: container.get(types.KnexClient) as Knex,
    config: container.get(types.ConfigService) as ConfigService,
    scheduling: container.get(types.RunSchedulingPolicy) as RunSchedulingPolicy,
    leaseService: container.get(types.RunProcessingLeaseService) as RunProcessingLeaseService,
  }, message.includeQueues, message.repeatDispatch).then(result => process.send?.({ requestId: message.requestId, result }))
    .catch(error => {
      let safe = error instanceof Error ? error.message : 'Recovery diagnostics unavailable';

      for (const [name, value] of Object.entries(process.env))
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(name) && value && value.length > 8) safe = safe.replaceAll(value, '[redacted]');

      process.send?.({ requestId: message.requestId, error: safe.slice(0, 300) });
    });
});
process.on('message', message => {
  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'voiceAdmission') {
    assert(!liveProvider && !isWorker, 'Voice boundary fixture requires the synthetic API process');
    assert('requestId' in message && typeof message.requestId === 'string');
    assert('conversationId' in message && typeof message.conversationId === 'string');
    const requestId = message.requestId;
    const supportsSubagents = 'supportsSubagents' in message ? message.supportsSubagents : undefined;

    const supportsAgentTeams = 'supportsAgentTeams' in message ? message.supportsAgentTeams : undefined;
    assert(supportsSubagents === undefined || typeof supportsSubagents === 'boolean');
    assert(supportsAgentTeams === undefined || typeof supportsAgentTeams === 'boolean');
    const container = getActiveContainer();

    void admitSubagentFixtureVoiceRun(message.conversationId, supportsSubagents, supportsAgentTeams, {
      conversations: container.get(types.ConversationRepository) as ConversationRepository,
      messages: container.get(types.MessageRepository) as MessageRepository,
      sessions: container.get(types.VoiceSessionRepository) as VoiceSessionRepository,
      admission: container.get(types.RunAppService) as VoiceRunAdmission,
    }).then(result => process.send?.({ type: 'voiceAdmissionResult', requestId, result }))
      .catch(error => process.send?.({
        type: 'voiceAdmissionResult',
        requestId,
        error: error instanceof Error ? error.message : 'Fixture voice admission failed'
      }));
  }

  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') {
    void (async () => {
      stopReportReplyGate();
      await finishOwnedWorkspaces();

      if (isWorker) {
        await workerHealth?.stop();
        await workerHost?.stop();
        await bootstrap.shutdownGaiaBackgroundWorkerRuntime();
      }
      else await backend.shutdown();

      await telemetry?.shutdownGaiaTelemetry();
      process.exit(0);
    })();
  }
});
