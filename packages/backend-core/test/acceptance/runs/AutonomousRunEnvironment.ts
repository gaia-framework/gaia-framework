import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.ts';
import { clearDockerAcceptanceEnvironment } from '../support/dockerAcceptanceEnvironment.ts';
import { archivedToolReportHistory, autonomousContextProfile } from './AutonomousContextProfiles.ts';
import { autonomousProviderPolicy, autonomousVendorOrigin } from './AutonomousProviderPolicy.ts';
import { AUTONOMOUS_TASK_HISTORY } from './AutonomousWorkspaceTask.ts';

export interface AutonomousArtifactStorageEnvironment {
  readonly environment: Readonly<Record<string, string>>;
  readonly evidence?: unknown;
  readonly deliveryOrigin?: string;
}

export async function configureAutonomousEnvironment(root: string, directory: string, image: string,
  artifactStorage?: AutonomousArtifactStorageEnvironment) {
  const policy = autonomousProviderPolicy(process.env.GAIA_AUTONOMOUS_PROVIDER);
  const { provider, modelRoute } = policy;
  const contextMode = process.env.GAIA_AUTONOMOUS_CONTEXT_MODE ?? 'auto';
  const blockVendorRequests = process.env.GAIA_AUTONOMOUS_BLOCK_VENDOR_REQUESTS === 'true';
  const archivePages = Number(process.env.GAIA_AUTONOMOUS_ARCHIVE_PAGES ?? 0);
  assert(archivePages <= 1000, 'Coding history must fit the bounded message inventory');
  const archive = archivedToolReportHistory(archivePages);
  assert(contextMode === 'auto' || contextMode === 'disabled', 'Select auto or disabled context management');
  // Capture the selected credentials before the fixture clears unrelated providers.
  const endpoint = provider === 'azure' ? process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT : policy.origin;
  const apiKey = process.env[policy.keyEnvironment];
  assert(endpoint && apiKey, `Supply the existing ${provider} credentials for paid acceptance`);
  const vendorOrigin = autonomousVendorOrigin(policy, endpoint);
  const profile = autonomousContextProfile(provider, contextMode, process.env.GAIA_AUTONOMOUS_CONTEXT_PROFILE);
  const context = profile.context;
  const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
  const nonce = randomBytes(24).toString('hex');
  clearDockerAcceptanceEnvironment(process.env);

  disableTemplateIntegrations(template);

  const base = `http://127.0.0.1:${await reservePort()}`;
  const environment: Record<string, string> = {
    HOST: '0.0.0.0', PORT: new URL(base).port, USE_HTTPS: 'false', NODE_ENV: 'development',
    GAIA_ENV: 'development', GAIA_FRAMEWORK_CONFIG_DIR: directory,
    GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined',
    DATABASE_TYPE: 'sqlite', SQLITE_FILENAME: join(directory, 'candidate.sqlite'),
    DATABASE_MIGRATIONS_MODE: 'auto', REDIS_ENABLED: 'false', QUEUE_PROVIDER: 'memory',
    GAIA_CONFIG_queues_registry_runs_leaseDurationMs: '3000',
    GAIA_CONFIG_queues_registry_runs_recovery_intervalMs: '1000',
    GAIA_ROUTING_PROVIDER: 'local', GAIA_RATE_LIMIT_PROVIDER: 'memory',
    INITIAL_OWNER_EMAIL: `autonomous-${nonce}@example.test`, INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true', GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: nonce, EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce,
    IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'filesystem',
    BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'), BLOB_STORAGE_DELIVERY_SIGNING_KEY: nonce,
    ENABLE_KNOWLEDGE_GRAPH: 'false', OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', LOG_LEVEL: 'error',
    OPENAI_API_KEY: provider === 'openai' ? apiKey : 'fixture-unused',
    OPENAI_BASE_URL: 'https://api.openai.com/v1', OPENAI_LLM_PROVIDER_ENABLED: String(provider === 'openai'),
    GOOGLE_AI_API_KEY: provider === 'google' ? apiKey : 'fixture-unused', GOOGLE_LLM_PROVIDER_ENABLED: String(provider === 'google'),
    ANTHROPIC_API_KEY: provider === 'anthropic' ? apiKey : 'fixture-unused', ANTHROPIC_LLM_PROVIDER_ENABLED: String(provider === 'anthropic'),
    AZURE_LLM_PROVIDER_ENABLED: String(provider === 'azure'),
    AZURE_FOUNDRY_PROJECT_ENDPOINT: provider === 'azure' ? endpoint : '',
    AZURE_FOUNDRY_PROJECT_API_KEY: provider === 'azure' ? apiKey : 'fixture-unused',
    GAIA_CONFIG_ai_llm_providers_azure_deployments: JSON.stringify(provider === 'azure'
      ? { 'gpt-6.1-sol': { deploymentName: 'gpt-6.1-sol', api: 'responses' } } : {}),
    DEFAULT_MODEL: modelRoute,
    GAIA_CONFIG_ai_llm_options_execution_context_contextWindowTokens: String(profile.operatorWindowTokens),
    GAIA_CONFIG_ai_llm_options_execution_context_mode: contextMode,
    GAIA_CONFIG_ai_llm_options_execution_context_triggerRatio: String(context.triggerRatio),
    GAIA_CONFIG_ai_llm_options_execution_context_targetRatio: String(context.targetRatio),
    AZURE_SPEECH_KEY: 'fixture-unused', AZURE_SPEECH_REGION: 'eastus',
    AWS_DEFAULT_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9', VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused', VOICE_MEDIA_LIVEKIT_API_SECRET: nonce,
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true', GAIA_CONFIG_voiceMedia_backendModels: '{}',
    WORKSPACE_EXECUTOR_ENABLED: 'true', WORKSPACE_EXECUTOR_PROVIDER: 'docker',
    WORKSPACE_EXECUTOR_IMAGE: image, WORKSPACE_EXECUTOR_JWT_SECRET: nonce,
    WORKSPACE_EXECUTOR_DURABLE_ENABLED: 'true', WORKSPACE_EXECUTOR_ACCESS_TOKEN_SECONDS: '3600',
    GAIA_DURABLE_RUNS_ENABLED: 'true', TOOL_APPROVALS_ENABLED: 'true',
    GAIA_CONFIG_tools_capabilities_workspace_enabled: 'true',
    GAIA_CONFIG_tools_capabilities_runResults_enabled: 'true',
    API_BASE_URL: base, PUBLIC_API_BASE_URL: `${base}/api/v1`, FRONTEND_BASE_URL: base,
    ALLOWED_ORIGINS: base, FRONTEND_ALLOWED_URLS: base, AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL: `http://host.docker.internal:${new URL(base).port}/api/v1`,
    WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL: `ws://host.docker.internal:${new URL(base).port}/runner`,
    GAIA_AUTONOMOUS_RUN_ACCEPTANCE: 'true', GAIA_AUTONOMOUS_VENDOR_ORIGIN: vendorOrigin,
    GAIA_AUTONOMOUS_PROVIDER: provider, GAIA_AUTONOMOUS_MODEL_ROUTE: modelRoute,
    GAIA_AUTONOMOUS_CONTEXT_PROFILE: profile.name,
    GAIA_AUTONOMOUS_BLOCK_VENDOR_REQUESTS: String(blockVendorRequests),
    GAIA_AUTONOMOUS_WINDOW: String(context.contextWindowTokens), GAIA_AUTONOMOUS_CONTEXT_MODE: contextMode,
    GAIA_AUTONOMOUS_TRIGGER: String(context.triggerRatio), GAIA_AUTONOMOUS_TARGET: String(context.targetRatio),
    GAIA_AUTONOMOUS_BUDGET_FILE: join(directory, 'model-budget.json'),
    GAIA_AUTONOMOUS_ARTIFACT_ORIGINS: JSON.stringify(artifactStorage?.deliveryOrigin ? [artifactStorage.deliveryOrigin] : []),
    ...artifactStorage?.environment,
    ...createAcceptanceAuthEnvironment(base),
  };
  if (archive.length > 0) {
    const historyFile = join(directory, 'coding-history.json');
    await writeFile(historyFile, JSON.stringify([...AUTONOMOUS_TASK_HISTORY, ...archive]));
    environment.GAIA_AUTONOMOUS_HISTORY_FILE = historyFile;
  }

  Object.assign(process.env, environment);
  await writeFile(environment.GAIA_AUTONOMOUS_BUDGET_FILE, JSON.stringify({ requests: 0, compactions: 0, inputBytes: 0, reservedOutputTokens: 0, inputTokens: 0, outputTokens: 0 }));
  await writeFile(join(directory, 'config.yaml'), template);
  return { base, environment, modelRoute, context, profile, archivePages, artifactStorageEvidence: artifactStorage?.evidence };
}

function disableTemplateIntegrations(template: string): void {
  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) process.env[match[1]] = 'false';
    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) process.env[match[1]] = 'fixture-unused';
  }
}

async function reservePort(): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const reservation = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        reservation.once('error', reject);
        reservation.listen(randomInt(20_000, 30_000), '127.0.0.1', resolve);
      });
      const port = (reservation.address() as AddressInfo).port;
      await new Promise<void>(resolve => reservation.close(() => resolve()));
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('No isolated callback port is available');
}
