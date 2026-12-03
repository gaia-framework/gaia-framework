import { createHash, createPrivateKey, createPublicKey, randomBytes, type KeyObject } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load, dump } from 'js-yaml';
import { createAcceptanceAuthEnvironment } from '../../approvals/support/acceptanceAuthEnvironment.ts';
import { clearDockerAcceptanceEnvironment } from '../../support/dockerAcceptanceEnvironment.ts';

export interface MachineRunEnvironmentInput {
  directory: string; apiPort: number; authority: string; certificate: string; image: string;
  infrastructure: Record<string, string>; faults?: boolean; runtimeDirectory?: string; nativeMachineImage?: string;
}
export interface MachineRunConfiguration { environment: Record<string, string>; configuration: string }
export interface MachineRunEnvironmentSources { template: string; builder: string; authFactory: string }

const ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));
const TEMPLATE = join(ROOT, 'apps/backend/config.yaml');
const SECRET_HEX_FIELDS = ['PASSWORD_RESET_TOKEN_HMAC_KEY', 'EMAIL_CONFIRMATION_TOKEN_HMAC_KEY',
  'IDENTITY_LINK_TOKEN_HMAC_KEY', 'TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY',
  'BLOB_STORAGE_DELIVERY_SIGNING_KEY', 'VOICE_MEDIA_LIVEKIT_API_SECRET', 'WORKSPACE_EXECUTOR_JWT_SECRET'] as const;
const AUTH_FIELDS = ['JWT_ISSUER', 'AUTH_ACCESS_TOKEN_ACTIVE_KID', 'AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64',
  'AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON', 'AUTH_REFRESH_TOKEN_HMAC_KEY', 'AUTH_CSRF_HMAC_KEY'] as const;
const GENERATED_FIELDS = ['INITIAL_OWNER_EMAIL', 'INITIAL_OWNER_PASSWORD', ...SECRET_HEX_FIELDS, ...AUTH_FIELDS] as const;

/** Existing consumers retain their configure/write/process-environment contract.
 * Prepared callers use the adjacent prepared API before creating any resources. */
export async function configureMachineRun(input: MachineRunEnvironmentInput): Promise<Record<string, string>> {
  const prepared = await createMachineRunConfiguration(input);
  await writeFile(join(input.directory, 'config.yaml'), prepared.configuration, { mode: 0o600 });
  clearDockerAcceptanceEnvironment(process.env);
  Object.assign(process.env, prepared.environment, { GAIA_PROCESS_ROLE: 'combined' });
  return prepared.environment;
}

/** Fresh fixture values only. This does not initialize a backend, listener, database or identity. */
export async function createMachineRunConfiguration(input: MachineRunEnvironmentInput): Promise<MachineRunConfiguration> {
  const template = await readFile(TEMPLATE, 'utf8');
  return buildConfiguration(input, template, generateSecrets(input.apiPort), randomBytes(32).toString('base64'));
}

export async function machineRunEnvironmentSources(): Promise<MachineRunEnvironmentSources> {
  const [template, builder, authFactory] = await Promise.all([readFile(TEMPLATE), readFile(fileURLToPath(import.meta.url)),
    readFile(fileURLToPath(new URL('../../approvals/support/acceptanceAuthEnvironment.ts', import.meta.url)))]);
  return { template: sha(template), builder: sha(builder), authFactory: sha(authFactory) };
}

/** Cold verification reconstructs the exact owning fixture output from already-saved values.
 * It never generates keys, mutates process.env or rewrites retained files. */
export async function verifyMachineRunConfiguration(input: MachineRunEnvironmentInput,
  environment: Record<string, string>, configuration: string): Promise<void> {
  try {
    const template = await readFile(TEMPLATE, 'utf8'), secrets: Record<string, string> = {};
    for (const name of GENERATED_FIELDS) secrets[name] = environment[name];
    validateSecrets(secrets, input.apiPort);
    const config = load(configuration) as Record<string, unknown>;
    const machine = config['workspace-machines'] as Record<string, unknown>, authorityKey = machine.authorityKey;
    if (typeof authorityKey !== 'string' || !canonicalBase64(authorityKey, 32)) invalid();
    const expected = buildConfiguration(input, template, secrets, authorityKey);
    if (expected.configuration !== configuration || ordered(expected.environment) !== ordered(environment)) invalid();
  } catch { invalid(); }
}

function buildConfiguration(input: MachineRunEnvironmentInput, template: string,
  secrets: Record<string, string>, authorityKey: string): MachineRunConfiguration {
  const base = `http://127.0.0.1:${input.apiPort}`;
  const environment: Record<string, string> = {
    ...machineRunTemplateDefaults(template),
    HOST: '127.0.0.1', PORT: String(input.apiPort), USE_HTTPS: 'false',
    NODE_ENV: 'development', GAIA_ENV: 'development', GAIA_FRAMEWORK_CONFIG_DIR: input.directory,
    DATABASE_MIGRATIONS_MODE: 'auto', GAIA_DEPLOYMENT_MODE: 'standalone',
    GAIA_PROCESS_ROLE: 'combined', GAIA_ROUTING_PROVIDER: 'redis', GAIA_RATE_LIMIT_PROVIDER: 'memory',
    ...input.infrastructure,
    GAIA_CONFIG_queues_registry_runs_leaseDurationMs: '3000',
    GAIA_CONFIG_queues_registry_runs_recovery_intervalMs: '1000',
    INITIAL_OWNER_EMAIL: secrets.INITIAL_OWNER_EMAIL, INITIAL_OWNER_PASSWORD: secrets.INITIAL_OWNER_PASSWORD,
    GAIA_AUTH_EMAIL_ENABLED: 'true', GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: secrets.PASSWORD_RESET_TOKEN_HMAC_KEY, EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: secrets.EMAIL_CONFIRMATION_TOKEN_HMAC_KEY,
    IDENTITY_LINK_TOKEN_HMAC_KEY: secrets.IDENTITY_LINK_TOKEN_HMAC_KEY,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: secrets.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY,
    BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'filesystem', BLOB_STORAGE_FILESYSTEM_ROOT: join(input.runtimeDirectory ?? input.directory, 'blobs'),
    BLOB_STORAGE_DELIVERY_SIGNING_KEY: secrets.BLOB_STORAGE_DELIVERY_SIGNING_KEY, ENABLE_KNOWLEDGE_GRAPH: 'false',
    OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', LOG_LEVEL: 'error',
    OPENAI_API_KEY: 'fixture-unused', OPENAI_LLM_PROVIDER_ENABLED: 'true', DEFAULT_MODEL: 'durable-fixture/actions',
    AZURE_SPEECH_KEY: 'fixture-unused', AZURE_SPEECH_REGION: 'eastus', AWS_DEFAULT_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9', VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused', VOICE_MEDIA_LIVEKIT_API_SECRET: secrets.VOICE_MEDIA_LIVEKIT_API_SECRET,
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true', GAIA_CONFIG_voiceMedia_backendModels: '{}',
    WORKSPACE_EXECUTOR_ENABLED: 'true', WORKSPACE_EXECUTOR_PROVIDER: 'docker', WORKSPACE_EXECUTOR_IMAGE: input.image,
    WORKSPACE_EXECUTOR_GUI_IMAGE: input.image, GAIA_CONFIG_tools_capabilities_workspace__gui_enabled: 'true',
    WORKSPACE_EXECUTOR_DURABLE_ENABLED: 'true', WORKSPACE_EXECUTOR_JWT_SECRET: secrets.WORKSPACE_EXECUTOR_JWT_SECRET,
    GAIA_DURABLE_RUNS_ENABLED: 'true', TOOL_APPROVALS_ENABLED: 'true', GAIA_CONFIG_tools_capabilities_workspace_enabled: 'true',
    GAIA_FIXTURE_WORKSPACE_DOCKER: 'true',
    GAIA_RUN_FULL_RUN_FAULT_ACCEPTANCE: String(input.faults === true),
    API_BASE_URL: base, PUBLIC_API_BASE_URL: `${base}/api/v1`, FRONTEND_BASE_URL: base,
    ALLOWED_ORIGINS: base, FRONTEND_ALLOWED_URLS: base, AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL: `https://${input.authority}/api/v1`,
    WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL: `wss://${input.authority}/runner`,
    ...secrets,
  };
  // The engine remains Docker; immutable profile placement selects the remote machine.
  const config = load(template) as Record<string, unknown>;
  const approvals = config.toolApprovals as { functions: Record<string, unknown> };
  approvals.functions.workspace_write_file = { mode: 'always', approvalCategory: 'workspace_file_write' };
  config['workspace-execution'] = { defaultProfile: 'native-vm', profiles: { 'native-vm': {
    provider: 'docker', machine: { architecture: 'linux/amd64', supervisorImage: input.nativeMachineImage ?? input.image,
      workloadImage: input.nativeMachineImage ?? input.image, cpuMillis: 1000, memoryBytes: 536_870_912 },
  } } };
  config['workspace-machines'] = { enabled: true, audience: `wss://${input.authority}/workspace-machines/connect`,
    authorityKey, credentialSeconds: 30, callbackCaPem: input.certificate };
  return { environment, configuration: dump(config) };
}

function machineRunTemplateDefaults(template: string): Record<string, string> {
  const defaults: Record<string, string> = {};
  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) defaults[match[1]] = 'false';
    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) defaults[match[1]] = 'fixture-unused';
  }
  return defaults;
}

function generateSecrets(apiPort: number): Record<string, string> {
  const secrets: Record<string, string> = {
    INITIAL_OWNER_EMAIL: `machine-${randomBytes(24).toString('hex')}@example.test`,
    INITIAL_OWNER_PASSWORD: `Fixture-${randomBytes(32).toString('hex')}!`,
    ...createAcceptanceAuthEnvironment(`http://127.0.0.1:${apiPort}`),
  };
  for (const name of SECRET_HEX_FIELDS) secrets[name] = randomBytes(32).toString('hex');
  return secrets;
}

function validateSecrets(values: Record<string, string>, apiPort: number): void {
  if (GENERATED_FIELDS.some(name => typeof values[name] !== 'string')) invalid();
  if (!/^machine-[a-f0-9]{48}@example\.test$/.test(values.INITIAL_OWNER_EMAIL)
    || !/^Fixture-[a-f0-9]{64}!$/.test(values.INITIAL_OWNER_PASSWORD)
    || values.JWT_ISSUER !== `http://127.0.0.1:${apiPort}`) invalid();
  const nonce = values.INITIAL_OWNER_EMAIL.slice('machine-'.length, -'@example.test'.length);
  const purposeValues = SECRET_HEX_FIELDS.map(name => values[name]);
  if (purposeValues.some(value => !/^[a-f0-9]{64}$/.test(value) || value === nonce)
    || new Set(purposeValues).size !== purposeValues.length) invalid();
  if (values.INITIAL_OWNER_PASSWORD.slice('Fixture-'.length, -1) === nonce) invalid();
  validateAuthKeys(values);
}

function validateAuthKeys(values: Record<string, string>): void {
  validateAuthTokenFields(values);
  const encoded = values.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64;
  if (!canonicalBase64(encoded)) invalid();
  const key = createPrivateKey(Buffer.from(encoded, 'base64')), publicKey = publicVerificationKey(values);
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
    || !createPublicKey(key).export({ type: 'spki', format: 'der' }).equals(publicKey.export({ type: 'spki', format: 'der' }))) invalid();
}
function validateAuthTokenFields(values: Record<string, string>): void {
  for (const name of ['AUTH_REFRESH_TOKEN_HMAC_KEY', 'AUTH_CSRF_HMAC_KEY']) {
    if (!/^[A-Za-z0-9_-]{64}$/.test(values[name])) invalid();
  }
  if (values.AUTH_REFRESH_TOKEN_HMAC_KEY === values.AUTH_CSRF_HMAC_KEY
    || !/^gaia-acceptance-[a-f0-9]{16}$/.test(values.AUTH_ACCESS_TOKEN_ACTIVE_KID)) invalid();
}
function publicVerificationKey(values: Record<string, string>): KeyObject {
  const publics: unknown = JSON.parse(values.AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON);
  if (!publics || typeof publics !== 'object' || Array.isArray(publics)) invalid();
  const map = publics as Record<string, unknown>, publicValue = map[values.AUTH_ACCESS_TOKEN_ACTIVE_KID];
  if (Object.keys(map).length !== 1 || typeof publicValue !== 'string' || !canonicalBase64(publicValue)) invalid();
  return createPublicKey(Buffer.from(publicValue, 'base64'));
}
function canonicalBase64(value: string, size?: number): boolean {
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value && bytes.length > 0 && (size === undefined || bytes.length === size);
}
function ordered(value: Record<string, string>): string { return JSON.stringify(Object.keys(value).sort((left, right) => Number(left > right) - Number(left < right)).map(name => [name, value[name]])); }
function sha(value: Buffer): string { return createHash('sha256').update(value).digest('hex'); }
function invalid(): never { throw new Error('Prepared machine run configuration is invalid'); }
