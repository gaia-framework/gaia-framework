import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createAcceptanceAuthEnvironment } from '../../../../acceptance/approvals/support/acceptanceAuthEnvironment.ts';
import { startSubagentDistributedResources, subagentRunLeaseEnvironment } from './SubagentDistributedResources.ts';
import { configureSubagentLiveProviders, configureSubagentLiveVoice, type SubagentLiveProviderSelection, type SubagentLiveVoiceConfiguration } from '../providers/SubagentLiveProviderConfiguration.ts';
import { configureSubagentFixturePolicy, type SubagentFixturePolicy } from './SubagentFixturePolicy.ts';
import type { SubagentVoiceAdmissionResult } from '../voice/SubagentVoiceAdmission.ts';
import { subagentFixtureApiUrl } from './SubagentFixtureApiUrl.ts';
import type { SubagentJoinClaim } from '../barriers/SubagentJoinClaimBarrier.ts';
import { requestSubagentRecoveryDiagnostics } from '../diagnostics/SubagentRecoveryDiagnostics.ts';
import { validateSubagentFixtureUsers, type SubagentFixtureUser } from './SubagentFixtureUsers.ts';
import { SubagentReportReplyGate } from '../barriers/SubagentReportReplyGate.ts';
import { readSubagentEventSnapshot } from '../diagnostics/SubagentEventSnapshot.ts';
import { requestLongevityMetadata, requestLongevityIpc } from '../longevity/SubagentLongevityDiagnostics.ts';
import type { ScriptedVoiceCommand, ScriptedVoiceSnapshot } from '../voice/SubagentScriptedVoiceFixture.ts';
import { durableLongevityProfile, validateLongevityFixtureConfiguration } from '../../../../acceptance/deployment/SubagentLongevityPolicy.ts';
import { runQualificationHoldEnvironment } from '../../../../acceptance/runs/RunEndurancePolicy.ts';
import type { readLongevityWorkspaceInventory } from '../longevity/SubagentLongevityWorkspaces.ts';
import { runLiveBudgetMaximumEnvironment, type RunLiveRequestBudgetMaximum } from '../../../../acceptance/runs/RunLiveRequestBudget.ts';

export interface FixtureReply {
  status: number;
  value: Record<string, unknown>;
}

export interface SubagentBackendFixtureOptions {
  workflowAuthoringQualification?: boolean;
  workflowReviewQualification?: boolean;
  workflowReviewProfile?: 'native' | 'temporal-self-hosted' | 'temporal-cloud';
  scriptedVoice?: boolean;
  agentTeams?: boolean;
  /** Include saved facts from this disposable owner's database in live voice context. */
  liveVoiceSavedMemory?: boolean;
  spokenToolEffort?: 'low' | 'high';
  driveThroughCart?: boolean;
  responsesCart?: boolean;
  delegationComparison?: 'cart' | 'weather' | 'calculator';
  suppressCartCorrectionHandoff?: boolean;
  singleDecisionTools?: boolean;
  spokenReceiptWord?: string;
  profile?: 'standalone' | 'distributed';
  frontendBaseUrl?: string;
  liveProvider?: 'azure' | 'openai' | 'google' | 'anthropic' | 'groq';
  model?: string;
  providerEnvironment?: Record<string, string>;
  additionalLiveProviders?: SubagentLiveProviderSelection[];
  liveVoice?: SubagentLiveVoiceConfiguration;
  pauseAfterJoinClaim?: boolean;
  pauseActiveForStartupRecovery?: boolean;
  parallelProviderBarrier?: boolean;
  progressProviderBarrier?: boolean;
  pauseAfterProgressUpdate?: boolean;
  reportReplyGate?: boolean;
  progressProviderTimeoutMs?: number;
  parallelProviderTimeoutMs?: number;
  runWorkerConcurrency?: number;
  workspaceImage?: string;
  modelRequestLimit?: number;
  subagentPolicy?: SubagentFixturePolicy;
  startupTimeoutMs?: number;
  additionalUsers?: SubagentFixtureUser[];
  workerReplicas?: number;
  telemetryEndpoint?: string;
  runLeaseTiming?: 'fast' | 'production';
  fastQueueRecovery?: boolean;
  durableLongevity?: { pacingMs: number };
  executionQualification?: boolean;
  qualificationHoldMs?: number;
  preserveFailureArtifacts?: boolean;
  liveCompactionQualification?: boolean;
  resultBudgetQualification?: boolean;
  mediaContextQualification?: boolean;
  coordinationQualification?: boolean;
  liveRequestBudgetMaximum?: RunLiveRequestBudgetMaximum;
}

export async function startSubagentBackendFixture(options: SubagentBackendFixtureOptions = {}) {
  const startupTimeoutMs = options.startupTimeoutMs ?? 180_000;

  const standaloneLeaseEnvironment = subagentRunLeaseEnvironment(options.runLeaseTiming ?? 'production');
  assert(!options.fastQueueRecovery || options.profile === 'distributed' && !options.liveProvider && options.runLeaseTiming !== 'production',
    'Fast queue recovery requires a synthetic distributed fixture with fast Run leases');
  assert(Number.isSafeInteger(startupTimeoutMs) && startupTimeoutMs >= 1000 && startupTimeoutMs <= 300_000);
  const workerReplicas = options.workerReplicas ?? 1;

  assert(Number.isSafeInteger(workerReplicas) && workerReplicas >= 1 && workerReplicas <= 5
    && (workerReplicas === 1 || options.profile === 'distributed'), 'Bounded distributed worker replicas required');
  validateLongevityFixtureConfiguration(options);
  const liveBudgetMaximumEnvironment = runLiveBudgetMaximumEnvironment(options);
  const directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-integration-'));
  let child: ChildProcess | undefined;
  let apiChild: ChildProcess | undefined;
  const workers: Array<{ process: ChildProcess; environment: Record<string, string> }> = [];
  let disposeResources = async () => { };
  let preserveResources = async () => { };
  let logs = '';

  async function close(options: { preserveDirectory?: boolean } = {}): Promise<void> {
    if (gate) await gate.release();

    for (const ownedProcess of new Set([child, apiChild, ...workers.map(worker => worker.process)])) {
      if (!ownedProcess || ownedProcess.exitCode !== null || ownedProcess.signalCode !== null) continue;

      const exited = new Promise<void>((done) => ownedProcess.once('exit', () => done()));
      const timer = setTimeout(() => ownedProcess.kill(), 10_000);

      if (ownedProcess.connected) ownedProcess.send({ type: 'shutdown' });
      else ownedProcess.kill();

      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }

    if (options.preserveDirectory) {
      await writeFile(join(directory, 'fixture-process.log'), logs);
      // A failed export intentionally retains the owned containers rather than losing evidence.
      await preserveResources();
    } else {
      await disposeResources();
    }

    const owned = resolve(directory);

    assert.equal(dirname(owned), resolve(tmpdir()));
    assert(owned.split(/[\\/]/).at(-1)?.startsWith('gaia-subagent-integration-'));

    if (!options.preserveDirectory) await rm(owned, { recursive: true, force: true });
  }

  const gate = options.reportReplyGate ? new SubagentReportReplyGate(directory) : undefined;

  try {
    const base = `http://127.0.0.1:${await freePort()}`;
    const root = fileURLToPath(new URL('../../../../../../../', import.meta.url));
    const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
    const env = fixtureEnvironment(template, root, directory, base);
    if (options.agentTeams) {
      assert(!options.liveProvider && !options.liveVoice && options.profile !== 'distributed',
        'Team admission tests require the provider-free standalone fixture');
      env.AGENT_TEAMS_ENABLED = 'true';
    }
    if (options.liveVoice && options.liveVoiceSavedMemory) env.MEMORY_CONTEXT_ENABLED = 'true';

    if (options.profile === 'distributed') {
      const resources = await startSubagentDistributedResources(options.runLeaseTiming, options.preserveFailureArtifacts ? directory : undefined);

      disposeResources = resources.close;
      preserveResources = () => resources.preserve(directory);
      await writeFile(join(directory, 'distributed-resources.json'), JSON.stringify(resources.ownership));
      Object.assign(env, resources.environment, { BLOB_STORAGE_ENABLED: 'false', RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_ENABLED: 'false' });
    } else Object.assign(env, standaloneLeaseEnvironment);

    let fixtureTemplate = configureFixtureFrontend(options.frontendBaseUrl, env, template, base);
    if (options.delegationComparison) {
      assert(options.liveProvider === 'openai' && options.driveThroughCart && options.liveVoice?.profile === 'voice-ws' && !options.profile);
      env.GAIA_DELEGATION_COMPARISON = directory;
      if (options.delegationComparison === 'cart' && process.env.GAIA_PAIRED_ACTIVE_RECEIPT === 'true')
        env.GAIA_PAIRED_ACTIVE_RECEIPT = 'true';
      if (options.delegationComparison === 'calculator') env.GAIA_TEST_LIVE_CALCULATOR = 'true';
      if (options.delegationComparison === 'weather') {
        env.GAIA_CONFIG_voiceMedia_delegationMode = 'responses';
        assert(process.env.OPENWEATHER_API_KEY);
        env.OPENWEATHER_API_KEY = process.env.OPENWEATHER_API_KEY;
        env.GAIA_CONFIG_integrations_weather_openWeather_apiKey = process.env.OPENWEATHER_API_KEY;
        env.OPENWEATHER_TOOL_ENABLED = 'true';
        env.GAIA_CONFIG_tools_capabilities_weather_enabled = 'true';
      }
    }
    if (options.responsesCart) {
      assert(!options.liveProvider && options.profile !== 'distributed');
      env.GAIA_TEST_RESPONSES_CART = 'true';
      env.GAIA_SPOKEN_TOOL_TRACE = join(directory, 'spoken-tools.jsonl');
    }

    assert(options.liveProvider || !options.additionalLiveProviders?.length, 'Additional providers require an explicit primary provider');

    if (options.liveProvider) {
      assert(options.model, 'A live fixture requires an explicit model');
      fixtureTemplate = configureSubagentLiveProviders([
        {
          provider: options.liveProvider,
          model: options.model,
          environment: options.providerEnvironment ?? {}
        },
        ...(options.additionalLiveProviders ?? []),
      ], env, fixtureTemplate);
    }

    if (options.liveVoice) configureSubagentLiveVoice({ provider: options.liveProvider, model: options.model }, options.liveVoice, env);

    if (options.spokenToolEffort) {
      assert(options.liveVoice && !options.scriptedVoice && !options.profile, 'Spoken tool checks require standalone live voice');
      const models = JSON.parse(env.GAIA_CONFIG_voiceMedia_backendModels);
      env.GAIA_CONFIG_voiceMedia_backendModels = JSON.stringify({
        ...models, intentReasoningEffort: options.spokenToolEffort, runReasoningEffort: options.spokenToolEffort
      });
      if (options.singleDecisionTools !== undefined)
        env.GAIA_CONFIG_voiceMedia_singleDecisionTools = String(options.singleDecisionTools);
      if (options.spokenReceiptWord) env.GAIA_SPOKEN_TOOL_RECEIPT_WORD = options.spokenReceiptWord;
      env.GAIA_SPOKEN_TOOL_TRACE = join(directory, 'spoken-tools.jsonl');
      if (process.env.LOG_LEVEL === 'debug' || process.env.LOG_LEVEL === 'silly') env.LOG_LEVEL = process.env.LOG_LEVEL;
      if (options.driveThroughCart) env.GAIA_TEST_DRIVE_THROUGH = 'true';
      if (options.suppressCartCorrectionHandoff) env.GAIA_TEST_SUPPRESS_CART_HANDOFF = 'true';
    }

    if (options.scriptedVoice) {
      assert(!options.liveProvider && !options.liveVoice && options.profile !== 'distributed', 'Scripted voice is isolated and provider-free');
      Object.assign(env, {
        GAIA_SUBAGENT_SCRIPTED_VOICE: 'true',
        GPT_LIVE_ENABLED: 'true',
        GAIA_CONFIG_ai_speech_live_sessionMs: '120000',
        GAIA_CONFIG_ai_speech_live_idleMs: '120000',
        GAIA_CONFIG_voiceMedia_backendModels: JSON.stringify({ intent: 'subagent-fixture/approval', run: 'subagent-fixture/approval' })
      });
    }

    configureContextQualifications(options, env, directory);
    configureCoordinationQualification(options, env, directory);

    configureFixtureRuntime(options, env, directory, base, liveBudgetMaximumEnvironment);

    await writeFile(join(directory, 'config.yaml'), fixtureTemplate);

    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    let processEnvironment = env;
    const launch = () => {
      child = spawn(
        process.execPath,
        ['--import', loader, fileURLToPath(new URL('./SubagentBackendWorker.ts', import.meta.url))],
        {
          cwd: directory,
          env: processEnvironment,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        },
      );

      for (const output of [child.stdout, child.stderr]) {
        output?.on('data', (data) => {
          logs = (logs + String(data)).slice(-6000);

          if (!options.liveProvider && process.env.GAIA_SUBAGENT_FIXTURE_DEBUG === 'true')
            for (const line of String(data).split('\n'))
              if (line.startsWith('Synthetic fixture ')) process.stderr.write(`${line}\n`);
        });
      }
    };

    launch();

    const startupFailure = (message: string): Error => {
      let safeLogs = logs;

      for (const [name, value] of Object.entries(env)) {
        if (/KEY|TOKEN|SECRET|PASSWORD/.test(name) && value.length > 8) {
          safeLogs = safeLogs.replaceAll(value, '[redacted]');
        }
      }

      return new Error(`${message}: ${safeLogs}`);
    };

    const waitReady = () => new Promise<void>((done, reject) => {
      const timer = setTimeout(
        () => reject(startupFailure('Subagent fixture startup deadline exceeded')),
        startupTimeoutMs,
      );

      child!.once('message', (message) => {
        assert(
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'ready',
        );
        clearTimeout(timer);
        done();
      });
      child!.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child!.once('exit', () => {
        clearTimeout(timer);
        reject(startupFailure('Subagent fixture exited before startup'));
      });
    });

    await waitReady();

    if (options.durableLongevity && options.profile === 'standalone') apiChild = child;

    if (options.profile === 'distributed') {
      apiChild = child;

      for (let index = 0; index < workerReplicas; index++) {
        processEnvironment = {
          ...env,
          GAIA_PROCESS_ROLE: 'worker',
          DATABASE_MIGRATIONS_MODE: 'validate',
          GAIA_SUBAGENT_FIXTURE_WORKER_ID: `worker-${index + 1}`,
          GAIA_SUBAGENT_FIXTURE_FAST_QUEUE_RECOVERY: String(options.fastQueueRecovery ?? false),
          GAIA_WORKER_HEALTH_PORT: String(await freePort())
        };
        launch();
        await waitReady();
        workers.push({ process: child!, environment: processEnvironment });
      }
    }

    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify({
        email: env.INITIAL_OWNER_EMAIL,
        password: env.INITIAL_OWNER_PASSWORD,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    assert.equal(login.status, 200, 'Disposable owner login');
    const auth = (await login.json()) as { csrfToken: string };
    const headers = {
      cookie: login.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; '),
      origin: options.frontendBaseUrl ? new URL(options.frontendBaseUrl).origin : base,
      'x-gaia-client': 'gaia-web',
      'x-gaia-csrf': auth.csrfToken,
      'Content-Type': 'application/json',
    };

    const executionWorkers = () => {
      if (workers.length) return workers;

      return options.durableLongevity ? [{ process: child!, environment: env }] : [];
    };

    return {
      base,
      get apiProcessId() {
        return apiChild?.pid ?? child?.pid;
      },
      diagnosticsDirectory: directory,
      workflowReviewTaskQueue: env[reviewRuntimePrefix(options.workflowReviewProfile) + 'TASK_QUEUE'],
      close,
      credentials: { email: env.INITIAL_OWNER_EMAIL, password: env.INITIAL_OWNER_PASSWORD },
      readRunSnapshot(runId: string): Promise<Record<string, unknown>> {
        assert(!options.liveProvider && child?.connected, 'Snapshot reads are synthetic only');

        return requestLongevityIpc(child, { type: 'runSnapshot', runId });
      },
      scriptedVoice(command: ScriptedVoiceCommand): Promise<ScriptedVoiceSnapshot> {
        assert(options.scriptedVoice && !options.liveProvider && child?.connected);

        return requestLongevityIpc(child, { type: 'scriptedVoice', command });
      },
      runtimeLeaseTimings: () => Promise.all(executionWorkers().map(async worker => {
        const metadata = await requestSubagentRecoveryDiagnostics(worker.process, randomUUID(), false);

        return {
          workerId: worker.environment.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
          leaseDurationMs: metadata.leaseDurationMs,
          recoveryIntervalMs: metadata.recoveryIntervalMs,
          runtime: metadata.runtime
        };
      })),
      workerProcesses: () => executionWorkers().map(worker => ({
        identity: worker.environment.GAIA_SUBAGENT_FIXTURE_WORKER_ID,
        pid: worker.process.pid,
        healthPort: worker.environment.GAIA_WORKER_HEALTH_PORT ? Number(worker.environment.GAIA_WORKER_HEALTH_PORT) : undefined,
        processRole: options.profile === 'distributed' ? 'worker' : 'combined',
        alive: worker.process.exitCode === null && worker.process.signalCode === null
      })),
      async replaceWorker(identity: string, expectedPid?: number) {
        if (options.durableLongevity && options.profile === 'standalone') {
          assert.equal(identity, 'combined-1');
          assert(child && apiChild === child);

          if (expectedPid !== undefined) assert.equal(child.pid, expectedPid, 'Only the exact shared API/execution owner may be replaced');

          const prior = child;
          const exited = new Promise<void>(resolve => prior.once('exit', () => resolve()));

          prior.kill();
          await exited;
          processEnvironment = env;
          launch();
          await waitReady();
          apiChild = child;

          return;
        }

        const worker = workers.find(candidate => candidate.environment.GAIA_SUBAGENT_FIXTURE_WORKER_ID === identity);

        assert(worker, 'Only an owned worker can be replaced');

        if (expectedPid !== undefined) assert.equal(worker.process.pid, expectedPid, 'Only the exact execution owner may be replaced');

        if (worker.process.exitCode === null && worker.process.signalCode === null) {
          const exited = new Promise<void>(done => worker.process.once('exit', () => done()));

          worker.process.kill();
          await exited;
        }

        processEnvironment = worker.environment;
        launch();
        await waitReady();
        worker.process = child!;
      },
      async waitForJoinClaim(): Promise<SubagentJoinClaim> {
        assert(options.pauseAfterJoinClaim, 'The join claim barrier must be explicitly enabled');

        for (let attempt = 0; attempt < 600; attempt++) {
          try {
            const claim = JSON.parse(await readFile(join(directory, 'join-claim.json'), 'utf8')) as SubagentJoinClaim;

            assert(claim.kind === 'subagent_join' && claim.status === 'executing');

            return claim;
          } catch (error) {
            if (!(error instanceof SyntaxError)
              && (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT')) throw error;
          }

          await delay(50);
        }

        throw startupFailure('No committed subagent join claim observed');
      },
      admitVoiceRun(conversationId: string, supportsSubagents?: boolean, supportsAgentTeams?: boolean): Promise<SubagentVoiceAdmissionResult> {
        assert(!options.liveProvider, 'Voice service boundary fixture uses synthetic inference only');
        const api = apiChild ?? child;

        assert(api?.connected);
        const requestId = randomBytes(16).toString('hex');

        return new Promise((done, reject) => {
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error('Fixture voice admission timed out'));
          }, 30_000);
          const receive = (message: unknown) => {
            if (!message || typeof message !== 'object' || !('requestId' in message) || message.requestId !== requestId) return;

            cleanup();
            const reply = message as { requestId: unknown; error?: string; result?: SubagentVoiceAdmissionResult };

            if (reply.error) reject(new Error(reply.error));
            else if (reply.result) done(reply.result);
            else reject(new Error('Invalid fixture voice admission reply'));
          };
          const cleanup = () => {
            clearTimeout(timer);
            api.off('message', receive);
          };

          api.on('message', receive);
          api.send({ type: 'voiceAdmission', requestId, conversationId, supportsSubagents, supportsAgentTeams });
        });
      },
      async restart() {
        if (child && child.exitCode === null && child.signalCode === null) {
          const exited = new Promise<void>(resolve => child!.once('exit', () => resolve()));

          child.kill();
          await exited;
        }

        launch();
        await waitReady();
      },
      diagnostics: () => startupFailure('Candidate logs').message,
      // Keep the observer alive while a complete worker is intentionally replaced.
      recoveryDiagnostics: (runId: string, includeQueues = true, repeatDispatch = false) =>
        requestSubagentRecoveryDiagnostics(apiChild ?? child!, runId, includeQueues, repeatDispatch),
      longevityMetadata: (runId: string) => {
        assert(options.durableLongevity && apiChild);

        return requestLongevityMetadata(apiChild, runId);
      },
      finalizeLongevityWorkspaces: (preserveArtifacts: boolean) => {
        assert(options.durableLongevity && apiChild);

        return requestLongevityIpc(apiChild, { type: 'longevityWorkspaceCleanup', preserveArtifacts }, 180_000);
      },
      longevityWorkspaceInventory: () => {
        assert(options.durableLongevity && apiChild);

        return requestLongevityIpc<Awaited<ReturnType<typeof readLongevityWorkspaceInventory>>>(apiChild, { type: 'longevityWorkspaceInventory' });
      },
      async restartApi(expectedPid?: number) {
        assert(options.durableLongevity && apiChild);
        const prior = apiChild;

        if (expectedPid !== undefined) assert.equal(prior.pid, expectedPid);

        const exited = new Promise<void>(resolve => prior.once('exit', () => resolve()));

        prior.kill();
        await exited;
        processEnvironment = env;
        launch();
        await waitReady();
        apiChild = child;

        return {
          priorPid: prior.pid,
          replacementPid: apiChild!.pid,
          processRole: options.profile === 'distributed' ? 'api-only' : 'shared-api-and-inline-execution'
        };
      },
      async readEvents(runId: string) {
        const response = await fetch(subagentFixtureApiUrl(base, `/runs/${encodeURIComponent(runId)}/events`), {
          headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
        });

        assert.equal(response.status, 200);

        return response.text();
      },
      async readEventSnapshot(runId: string) {
        const recovery = await fetch(subagentFixtureApiUrl(base, `/runs/${encodeURIComponent(runId)}/recovery`), {
          headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
        });

        assert.equal(recovery.status, 200);
        const { latestSequence } = await recovery.json() as { latestSequence: number };

        assert(Number.isSafeInteger(latestSequence) && latestSequence >= 0);

        if (latestSequence === 0) return '';

        const response = await fetch(subagentFixtureApiUrl(base, `/runs/${encodeURIComponent(runId)}/events`), {
          headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
        });

        return readSubagentEventSnapshot(response, latestSequence);
      },
      async releaseProgressChild(runId: string) {
        assert(options.progressProviderBarrier && /^[a-f0-9-]{36}$/.test(runId));
        await writeFile(join(directory, `progress-release-${runId}`), 'released');
      },
      async waitForProgressUpdateClaim(runId: string) {
        assert(options.pauseAfterProgressUpdate && /^[a-f0-9-]{36}$/.test(runId));
        const deadline = Date.now() + 120_000;

        while (Date.now() < deadline) {
          try {
            const claim = JSON.parse(await readFile(join(directory, 'progress-update-claim.json'), 'utf8')) as { runId: string };

            assert.equal(claim.runId, runId);

            return;
          } catch (error) {
            if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }

          await delay(50);
        }

        throw startupFailure('No interrupted parent update claim observed');
      },
      async armReportReplies() {
        assert(gate, 'The report reply gate must be explicitly enabled');
        await gate.arm();
      },
      async releaseReportReplies() {
        assert(gate, 'The report reply gate must be explicitly enabled');
        await gate.release();
      },
      async releaseProgressStage(runId: string, stage: 'report-1' | 'report-2' | 'parent-wait') {
        assert(options.progressProviderBarrier && /^[a-f0-9-]{36}$/.test(runId));
        assert(['report-1', 'report-2', 'parent-wait'].includes(stage));
        await writeFile(join(directory, `progress-${stage}-${runId}`), 'released');
      },
      async waitForProgressStage(runId: string, stage: 'report-1' | 'report-2' | 'parent-wait') {
        assert(options.progressProviderBarrier && /^[a-f0-9-]{36}$/.test(runId));
        assert(['report-1', 'report-2', 'parent-wait'].includes(stage));
        const deadline = Date.now() + 120_000;

        while (Date.now() < deadline) {
          try {
            await readFile(join(directory, `progress-entered-${stage}-${runId}`));

            return;
          }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }

          await delay(50);
        }

        throw startupFailure('Progress stage was not reached');
      },
      async readEventsUntil(runId: string, eventType: string) {
        const response = await fetch(subagentFixtureApiUrl(base, `/runs/${encodeURIComponent(runId)}/events`), {
          headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
        });

        assert.equal(response.status, 200);
        assert(response.body);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = '';

        try {
          while (text.length < 1_048_576) {
            const chunk = await reader.read();

            if (chunk.done) return text;

            text += decoder.decode(chunk.value, { stream: true });

            if (text.includes(`event: ${eventType}\n`)) return text;
          }

          throw new Error('Bounded event observation exceeded its byte limit');
        } finally {
          await reader.cancel();
        }
      },
      async request(
        route: string,
        body?: unknown,
        method = body === undefined ? 'GET' : 'POST',
        extraHeaders: Record<string, string> = {},
      ): Promise<FixtureReply> {
        const response = await fetch(subagentFixtureApiUrl(base, route), {
          headers: { ...headers, ...extraHeaders },
          method,
          redirect: 'error',
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });

        const text = await response.text();
        return {
          status: response.status,
          value: text ? JSON.parse(text) as Record<string, unknown> : {},
        };
      },
    };
  } catch (error) {
    await close({ preserveDirectory: !!options.durableLongevity || !!options.executionQualification || !!options.preserveFailureArtifacts });

    throw error;
  }
}

function configureWorkflowFixture(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  if (!options.workflowReviewQualification && !options.workflowAuthoringQualification) return;
  assert(!options.liveProvider && options.profile !== 'distributed', 'Workflow fixtures use isolated local tools');
  env.WORKFLOWS_ENABLED = 'true';
  env.WORKFLOWS_POLL_INTERVAL_MS = '300';

  if (options.workflowReviewQualification) {
    env.WATCHERS_ENABLED = 'true';
    configureReviewRuntime(options.workflowReviewProfile, env);
    env.GAIA_WORKFLOW_REVIEW_FIXTURE = directory;
    env.DEFAULT_MODEL = 'workflow-review-fixture/reviewer';
  }

  if (options.workflowAuthoringQualification) {
    env.GAIA_WORKFLOW_AUTHORING_FIXTURE = directory;
    env.WORKFLOWS_TOOL_ENABLED = 'true';
  }
}

function reviewRuntimePrefix(profile: SubagentBackendFixtureOptions['workflowReviewProfile']): string {
  return profile === 'temporal-cloud' ? 'WORKFLOWS_TEMPORAL_CLOUD_' : 'WORKFLOWS_TEMPORAL_';
}

function configureReviewRuntime(profile: SubagentBackendFixtureOptions['workflowReviewProfile'], env: Record<string, string>) {
  if (!profile || profile === 'native') return;
  const cloud = profile === 'temporal-cloud';
  const prefix = reviewRuntimePrefix(profile);
  for (const key of ['ADDRESS', 'NAMESPACE', 'API_KEY', 'TLS', 'CERT_FILE', 'KEY_FILE']) {
    const value = process.env[prefix + key];
    if (value) env[prefix + key] = value;
    else delete env[prefix + key];
  }
  assert(env[prefix + 'ADDRESS'] && env[prefix + 'NAMESPACE'], 'Configure an isolated Temporal frontend and namespace');
  env[prefix + 'TASK_QUEUE'] = 'gaia-review-' + randomUUID();
  env[cloud ? 'WORKFLOWS_TEMPORAL_CLOUD_ENABLED' : 'WORKFLOWS_TEMPORAL_SELF_HOSTED_ENABLED'] = 'true';
}

function configureFixtureFaults(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  configureWorkflowFixture(options, env, directory);

  if (options.pauseAfterProgressUpdate) {
    assert(!options.liveProvider, 'Progress crash injection is synthetic only');
    env.GAIA_SUBAGENT_PROGRESS_CLAIM_BARRIER = join(directory, 'progress-update-claim.json');
  }

  if (options.reportReplyGate) env.GAIA_SUBAGENT_FIXTURE_REPORT_REPLY_GATE = directory;

  if (options.progressProviderBarrier) {
    assert(!options.liveProvider, 'Progress observation barriers are synthetic only');
    env.GAIA_SUBAGENT_PROGRESS_BARRIER = directory;

    if (options.progressProviderTimeoutMs !== undefined) {
      assert(Number.isSafeInteger(options.progressProviderTimeoutMs) && options.progressProviderTimeoutMs >= 1000 && options.progressProviderTimeoutMs <= 300_000);
      env.GAIA_SUBAGENT_PROGRESS_TIMEOUT_MS = String(options.progressProviderTimeoutMs);
    }
  }

  if (options.pauseAfterJoinClaim) {
    assert(!options.liveProvider, 'Join crash injection is synthetic only');
    env.GAIA_SUBAGENT_JOIN_CLAIM_BARRIER = join(directory, 'join-claim.json');
  }

  if (options.parallelProviderBarrier) {
    assert(!options.liveProvider, 'Parallel provider barrier is synthetic only');
    env.GAIA_SUBAGENT_PARALLEL_BARRIER = directory;
  }

  if (options.parallelProviderTimeoutMs !== undefined) {
    assert(options.parallelProviderBarrier && Number.isSafeInteger(options.parallelProviderTimeoutMs)
      && options.parallelProviderTimeoutMs >= 1000 && options.parallelProviderTimeoutMs <= 120_000);
    env.GAIA_SUBAGENT_PARALLEL_TIMEOUT_MS = String(options.parallelProviderTimeoutMs);
  }

  if (options.pauseActiveForStartupRecovery) {
    assert(!options.liveProvider && options.profile !== 'distributed', 'Startup cleanup fault injection is synthetic standalone only');
    env.GAIA_SUBAGENT_STARTUP_RECOVERY_BARRIER = directory;
  }
}

function configureFixtureAdmission(options: SubagentBackendFixtureOptions, env: Record<string, string>): void {
  if (options.runWorkerConcurrency !== undefined) {
    assert(!options.liveProvider && Number.isSafeInteger(options.runWorkerConcurrency)
      && options.runWorkerConcurrency >= 1 && options.runWorkerConcurrency <= 128, 'Bounded synthetic worker concurrency required');
    env.RUNS_INTERACTIVE_WORKER_CONCURRENCY = String(options.runWorkerConcurrency);
    env.RUNS_RECOVERY_WORKER_CONCURRENCY = String(options.runWorkerConcurrency);
  }

  if (options.modelRequestLimit !== undefined) {
    const maximumModelRequests = options.durableLongevity ? 1000 : 64;

    assert(Number.isSafeInteger(options.modelRequestLimit) && options.modelRequestLimit >= 1 && options.modelRequestLimit <= maximumModelRequests);
    env.SUBAGENTS_MAX_MODEL_REQUESTS = String(options.modelRequestLimit);
    env.SUBAGENTS_MAX_RESERVED_OUTPUT_TOKENS = String(options.modelRequestLimit * (options.mediaContextQualification ? 8192 : 4096));
  }

  if (options.subagentPolicy) configureSubagentFixturePolicy(options.subagentPolicy, env);

  if (options.additionalUsers) {
    assert(!options.liveProvider, 'Additional users are synthetic fixture provisioning only');
    validateSubagentFixtureUsers(options.additionalUsers);
    env.GAIA_SUBAGENT_FIXTURE_USERS_SECRET = JSON.stringify(options.additionalUsers);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();

  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();

  assert(address && typeof address === 'object' && ![3000, 3001].includes(address.port));
  await new Promise<void>((done) => server.close(() => done()));

  return address.port;
}

function fixtureEnvironment(
  template: string,
  root: string,
  directory: string,
  base: string,
): Record<string, string> {
  const nonce = randomBytes(24).toString('hex');
  const env: Record<string, string> = {};

  for (const name of [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'COMSPEC',
    'PATHEXT',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
  ]) {
    if (process.env[name]) env[name] = process.env[name]!;
  }

  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) env[match[1]] = 'false';

    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY'))
      env[match[1]] = 'fixture-unused';
  }

  Object.assign(env, createAcceptanceAuthEnvironment(base), {
    HOST: '127.0.0.1',
    PORT: new URL(base).port,
    API_BASE_URL: base,
    PUBLIC_API_BASE_URL: `${base}/api/v1`,
    FRONTEND_BASE_URL: base,
    ALLOWED_ORIGINS: base,
    FRONTEND_ALLOWED_URLS: base,
    AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    NODE_ENV: 'development',
    GAIA_ENV: 'development',
    GAIA_FRAMEWORK_CONFIG_DIR: directory,
    GAIA_DEPLOYMENT_MODE: 'standalone',
    GAIA_PROCESS_ROLE: 'combined',
    USE_HTTPS: 'false',
    DATABASE_TYPE: 'sqlite',
    SQLITE_FILENAME: join(directory, 'candidate.sqlite'),
    DATABASE_MIGRATIONS_MODE: 'auto',
    REDIS_ENABLED: 'false',
    QUEUE_PROVIDER: 'memory',
    GAIA_ROUTING_PROVIDER: 'local',
    GAIA_RATE_LIMIT_PROVIDER: 'memory',
    INITIAL_OWNER_EMAIL: `subagent-${nonce}@example.test`,
    INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true',
    GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: nonce,
    EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce,
    IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
    TOOL_APPROVALS_ENABLED: 'true',
    APPROVAL_DEMO_TOOL_ENABLED: 'true',
    SUBAGENTS_ENABLED: 'true',
    GAIA_CONFIG_tools_capabilities_subagents_enabled: 'true',
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BLOB_STORAGE_ENABLED: 'true',
    BLOB_STORAGE_PROVIDER: 'filesystem',
    BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'),
    BLOB_STORAGE_DELIVERY_SIGNING_KEY: nonce,
    ENABLE_KNOWLEDGE_GRAPH: 'false',
    CODE_REVIEW_ENABLED: 'false',
    OTEL_ENABLED: 'false',
    OTEL_SDK_DISABLED: 'true',
    LOG_LEVEL: 'error',
    OPENAI_API_KEY: 'fixture-unused',
    OPENAI_LLM_PROVIDER_ENABLED: 'true',
    DEFAULT_MODEL: 'subagent-fixture/parent',
    AZURE_SPEECH_KEY: 'fixture-unused',
    AZURE_SPEECH_REGION: 'eastus',
    AWS_DEFAULT_REGION: 'us-east-1',
    AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused',
    VOICE_MEDIA_LIVEKIT_API_SECRET: nonce,
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true',
    GAIA_CONFIG_voiceMedia_backendModels: '{}',
    GAIA_SUBAGENT_FIXTURE_PROCESS: 'true',
    // Match the production default instead of disabling this feature with vendor flags.
    RUNS_IN_MEMORY_FAIL_INTERRUPTED_ON_STARTUP_ENABLED: 'true',
    TSX_TSCONFIG_PATH: join(root, 'packages/backend-core/tsconfig.test.json'),
  });

  return env;
}

function configureCoordinationQualification(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  if (!options.coordinationQualification) return;

  assert(options.profile === 'standalone' && options.liveProvider === 'azure'
    && !options.additionalLiveProviders?.length && !options.liveVoice
    && options.providerEnvironment?.AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH,
  'Coordination qualification requires one isolated bounded Azure fixture');
  env.GAIA_COORDINATION_QUALIFICATION_DIRECTORY = directory;
}

function configureContextQualifications(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  configureLiveCompaction(options, env, directory);
  configureResultBudget(options, env, directory);
  configureMediaContext(options, env, directory);
}

function configureLiveCompaction(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  if (options.liveCompactionQualification) {
    assert(options.liveProvider === 'azure' && options.model === 'azure/gpt-6.1-sol', 'Explicit Azure text compaction fixture required');
    Object.assign(env, {
      GAIA_UNIFIED_COMPACTION_CALIBRATION_PATH: join(directory, 'unified-compaction-calibration.jsonl'),
      GAIA_CONFIG_ai_llm_options_execution_context_mode: 'disabled',
      GAIA_CONFIG_ai_llm_options_execution_context_contextWindowTokens: '65536'
    });
  }

}

function configureResultBudget(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  if (options.resultBudgetQualification) {
    assert(options.profile === 'standalone' && options.liveProvider === 'azure' && options.model === 'azure/gpt-6.1-sol'
      && !options.liveCompactionQualification && !options.liveVoice && !options.additionalLiveProviders?.length
      && options.providerEnvironment?.AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH,
    'Result-budget qualification requires one isolated Azure fixture and a separate request ledger');
    Object.assign(env, {
      GAIA_RESULT_BUDGET_EVIDENCE_PATH: join(directory, 'result-budget-observations.jsonl'),
      GAIA_RUN_RESULTS_ENABLED: 'true',
      RUNS_INTERACTIVE_WORKER_CONCURRENCY: '12',
      GAIA_CONFIG_ai_llm_options_execution_context_mode: 'auto',
      GAIA_CONFIG_ai_llm_options_execution_context_contextWindowTokens: '196608',
    });
  }

}

function configureMediaContext(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string): void {
  if (options.mediaContextQualification) {
    assert(options.profile === 'standalone' && options.liveProvider === 'azure' && options.model === 'azure/gpt-6.1-sol'
      && !options.resultBudgetQualification && !options.liveCompactionQualification && !options.liveVoice
      && !options.additionalLiveProviders?.length && options.providerEnvironment?.AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH,
    'Media context qualification requires one isolated, bounded Azure fixture');
    Object.assign(env, {
      GAIA_MEDIA_CONTEXT_EVIDENCE_PATH: join(directory, 'media-context-observations.jsonl'),
      GAIA_RUN_RESULTS_ENABLED: 'true', RUNS_INTERACTIVE_WORKER_CONCURRENCY: '12',
      GAIA_CONFIG_ai_llm_options_execution_context_mode: 'auto',
      GAIA_CONFIG_ai_llm_options_execution_context_unsupportedContent: 'compact_text',
      GAIA_CONFIG_ai_llm_options_execution_context_contextWindowTokens: '200000',
    });
  }

}

function configureFixtureRuntime(options: SubagentBackendFixtureOptions, env: Record<string, string>, directory: string,
  base: string, maximumEnvironment: Record<string, string>): void {
  if (options.executionQualification) {
    assert(!options.liveProvider, 'Scripted unified qualification cannot enable vendor inference');
    env.GAIA_UNIFIED_QUALIFICATION_DIRECTORY = directory;
  }

  Object.assign(env, runQualificationHoldEnvironment(options));
  Object.assign(env, maximumEnvironment);
  configureFixtureFaults(options, env, directory);
  configureFixtureAdmission(options, env);

  if (options.durableLongevity) {
    const profile = durableLongevityProfile(options.profile, options.workspaceImage);

    Object.assign(env, {
      GAIA_SUBAGENT_LONGEVITY_DIRECTORY: directory,
      GAIA_SUBAGENT_LONGEVITY_PACING_MS: String(options.durableLongevity.pacingMs),
      GAIA_SUBAGENT_LONGEVITY_WORKSPACE: String(!!options.workspaceImage),
      GAIA_DURABLE_RUNS_ENABLED: 'true',
      GAIA_CONFIG_ai_llm_options_execution_maxToolCallRounds: 'null',
      GAIA_CONFIG_ai_llm_options_execution_maxDurationMs: 'null',
      GAIA_MAX_TOOL_CALL_ITERATIONS: '3',
      GAIA_CONFIG_runs_subagents_maxReservedOutputTokens: String(profile.maxReservedOutputTokens),
      GAIA_CONFIG_runs_subagents_progress_maxReportsPerRun: '256',
      RUNS_RECOVERY_QUEUE_ENABLED: 'true',
      ...(options.profile === 'standalone' ? { GAIA_SUBAGENT_FIXTURE_WORKER_ID: 'combined-1' } : {}),
    });
  }

  if (options.telemetryEndpoint) {
    const endpoint = new URL(options.telemetryEndpoint);

    assert(!options.liveProvider && endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1'
      && endpoint.port && endpoint.pathname === '/', 'Synthetic telemetry requires an owned loopback collector');
    Object.assign(env, {
      OTEL_ENABLED: 'true',
      OTEL_SDK_DISABLED: 'false',
      OTEL_SERVICE_NAME: 'gaia-subagent-deployment-acceptance',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${endpoint.origin}/v1/traces`,
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${endpoint.origin}/v1/metrics`,
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${endpoint.origin}/v1/logs`,
      OTEL_METRIC_EXPORT_INTERVAL: '5000',
      OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'winston'
    });
  }

  if (options.workspaceImage) {
    assert(/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/.test(options.workspaceImage), 'Invalid disposable workspace image');
    Object.assign(env, {
      WORKSPACE_EXECUTOR_ENABLED: 'true',
      WORKSPACE_EXECUTOR_PROVIDER: 'docker',
      ...(options.durableLongevity ? { WORKSPACE_EXECUTOR_DURABLE_ENABLED: 'true' } : {}),
      WORKSPACE_EXECUTOR_IMAGE: options.workspaceImage,
      WORKSPACE_EXECUTOR_JWT_SECRET: randomBytes(32).toString('hex'),
      GAIA_CONFIG_tools_capabilities_workspace_enabled: 'true',
      WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL: `http://host.docker.internal:${new URL(base).port}/api/v1`,
      WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL: `ws://host.docker.internal:${new URL(base).port}/runner`,
    });
  }

}

function configureFixtureFrontend(frontendBaseUrl: string | undefined, env: Record<string, string>, template: string, base: string): string {
  if (frontendBaseUrl) {
    const frontend = new URL(frontendBaseUrl);

    assert(frontend.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(frontend.hostname));
    Object.assign(env, {
      FRONTEND_BASE_URL: frontend.origin,
      ALLOWED_ORIGINS: `${base},${frontend.origin}`,
      FRONTEND_ALLOWED_URLS: `${base},${frontend.origin}`,
      AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: frontend.origin,
      AUTH_CLIENT_WEB_ALLOWED_ORIGIN_SECONDARY: base
    });
  }

  const checkedInOrigin = '        - ${AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY:-http://localhost:3000}';
  const localOrigins = '        - ${AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY}\n'
    + '        - ${AUTH_CLIENT_WEB_ALLOWED_ORIGIN_SECONDARY}';

  return frontendBaseUrl ? template.replace(checkedInOrigin, localOrigins) : template;
}
