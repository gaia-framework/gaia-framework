import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createAcceptanceAuthEnvironment } from '../../approvals/support/acceptanceAuthEnvironment.ts';
import { clearDockerAcceptanceEnvironment } from '../../support/dockerAcceptanceEnvironment.ts';
import type { Grant, Routine } from '../../../../build/src/modules/code/domain/Session.js';
import type { UserAppService } from '../../../../build/src/modules/user/application/services/UserAppService.js';

const disk = process.env.LAB_DISK;
const pg = process.env.GAIA_CODE_COORDINATOR_URL;
const secret = process.env.GAIA_CODE_REPLICA_KEY;
const tls = process.env.LAB_TLS_MFA === 'yes';
const sync = process.env.LAB_SYNC === 'yes';
const jwk = process.env.LAB_ENTRA_JWK;
const monitor = process.env.LAB_MONITOR === 'yes';
const pem = process.env.LAB_GOOGLE_PEM;
const expected = process.env.LAB_SHA;
const directory = process.env.LAB_ROOT;
if (!process.send || !directory || !disk || !['disk-a', 'disk-b'].includes(disk))
  throw new Error('Use replicated-storage.ts --with-api');
if (!tls && (!pg || !secret)) throw new Error('Missing lab coordinator or replica key.');
const identity = process.env.LAB_IDENTITY === 'replicated' && pg ? new URL(pg) : undefined;
await mkdir(directory, { recursive: true });
const base = (tls ? 'https://api.gaia.test:' : 'http://127.0.0.1:') + process.env.LAB_PORT;
const web = tls ? 'https://assistant.gaia.test' : 'http://127.0.0.1:24563';
const image =
  'ghcr.io/gaia-framework/gaia-workspace-executor@sha256:caa352f0660c69a9b4e63e58847b32b5bf3b0356c3291c972a5286416f617db4';
const file = join(directory, 'qa.json');
if (!existsSync(file))
  await writeFile(
    file,
    JSON.stringify({ nonce: randomBytes(24).toString('hex'), auth: createAcceptanceAuthEnvironment(base) }),
  );
const { nonce, auth } = JSON.parse(await readFile(file, 'utf8'));
const template = await readFile('./apps/backend/config.yaml', 'utf8');
// This standalone check owns its environment, database, auth keys and blob store.
clearDockerAcceptanceEnvironment(process.env);
for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
  if (match[1].endsWith('_ENABLED')) process.env[match[1]] = 'false';
  if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) {
    process.env[match[1]] = 'fixture-unused';
  }
}

const env: Record<string, string> = {
  HOST: '127.0.0.1',
  PORT: '0',
  USE_HTTPS: String(tls),
  ...(tls && {
    SSL_CERT_PATH: join(directory, 'tls.crt'),
    SSL_KEY_PATH: join(directory, 'tls.key'),
    AUTH_ASSURANCE_ENABLED: 'true',
    AUTH_TOTP_ENABLED: 'true',
    AUTH_TOTP_REQUIRE_FOR_FEDERATED_LOGIN_WHEN_ENROLLED: 'true',
    AUTH_CLIENT_WEB_TOTP_ENABLED: 'true',
    AUTH_TOTP_SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    AUTH_TOTP_REQUIRE_FOR_LOCAL_LOGIN_WHEN_ENROLLED: 'true',
  }),
  NODE_ENV: 'production',
  GAIA_ENV: 'production',
  GAIA_FRAMEWORK_CONFIG_DIR: directory,
  GAIA_DEPLOYMENT_MODE: 'standalone',
  GAIA_PROCESS_ROLE: 'combined',
  DATABASE_TYPE: identity ? 'pg' : 'sqlite',
  ...(identity && {
    POSTGRES_DATABASE_URL: identity.hostname,
    POSTGRES_DATABASE_NAME: 'code_identity',
    POSTGRES_PORT: identity.port,
    POSTGRES_USER: 'postgres',
    POSTGRES_PASSWORD: identity.password,
    POSTGRES_DATABASE_SSL_ENABLED: 'false',
  }),
  SQLITE_FILENAME: join(directory, 'candidate.sqlite'),
  DATABASE_MIGRATIONS_MODE: 'auto',
  REDIS_ENABLED: 'false',
  QUEUE_PROVIDER: 'memory',
  GAIA_ROUTING_PROVIDER: 'local',
  GAIA_RATE_LIMIT_PROVIDER: 'memory',
  INITIAL_OWNER_EMAIL: `workspace-${nonce}@example.test`,
  INITIAL_OWNER_PASSWORD: `Fixture-${nonce}!`,
  WATCHERS_ENABLED: 'true',
  WORKFLOWS_ENABLED: 'true',
  GAIA_AUTH_EMAIL_ENABLED: 'true',
  GAIA_ACCESS_MODE: 'restricted',
  PASSWORD_RESET_TOKEN_HMAC_KEY: nonce,
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce,
  IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),

  ENABLE_KNOWLEDGE_GRAPH: 'false',
  OTEL_ENABLED: 'false',
  OTEL_SDK_DISABLED: 'true',
  LOG_LEVEL: 'error',
  OPENAI_API_KEY: 'fixture-unused',
  OPENAI_LLM_PROVIDER_ENABLED: 'true',
  DEFAULT_MODEL: 'openai/gpt-6-luna',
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
  WORKSPACE_EXECUTOR_ENABLED: 'false',
  WORKSPACE_EXECUTOR_PROVIDER: 'docker',
  WORKSPACE_EXECUTOR_IMAGE: image,
  WORKSPACE_EXECUTOR_JWT_SECRET: nonce,
  GAIA_DURABLE_RUNS_ENABLED: 'true',
  WORKSPACE_EXECUTOR_DURABLE_ENABLED: 'true',
  GAIA_CONFIG_tools_capabilities_workspace_enabled: 'false',
};

Object.assign(env, auth, {
  PORT: new URL(base).port,
  API_BASE_URL: base,
  PUBLIC_API_BASE_URL: base + '/api/v1',
  FRONTEND_BASE_URL: web,
  ALLOWED_ORIGINS: base + ',' + web,
  FRONTEND_ALLOWED_URLS: web,
  AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: web,
  MEMORY_SEMANTIC_MODE: 'disabled',
  GAIA_CONFIG_tools_capabilities_scheduledTasks_enabled: 'true',
  WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL: base + '/api/v1',
  WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL: base.replace('http', 'ws') + '/runner',
});
if (jwk) (await import('../identity/entra-session.ts')).discovery(env, jwk);
if (pem) {
  const { CertificateFormat } = await import('google-auth-library/build/src/auth/oauth2client.js');
  const { OAuth2Client } = await import('google-auth-library');
  const { audience } = await import('../identity/federated-session.ts');
  OAuth2Client.prototype.getFederatedSignonCertsAsync = () => Promise.resolve({
    certs: { qa: pem },
    format: CertificateFormat.PEM,
  });
  env.GAIA_AUTH_GOOGLE_ENABLED = 'true';
  env.GOOGLE_AUTH_CLIENT_ID = audience;
}
Object.assign(process.env, env);
await writeFile(join(directory, 'config.yaml'), template);
if (!tls) Object.assign(process.env, { GAIA_CODE_COORDINATOR_URL: pg, GAIA_CODE_REPLICA_KEY: secret });
const filename = join(directory, 'code.json');
const target: Grant = {
  id: 'example',
  name: 'GAIA Example App',
  users: [],
  source: join(directory, 'source'),
  publish: join(directory, 'test-remote.git'),
  branch: 'develop',
  test:
    expected && /^[0-9a-f]{64}$/.test(expected)
      ? "test -s docs/testing.md && test -s large/item-20049.txt && echo '" +
        expected +
        "  large/asset.bin' | sha256sum -c -"
      : 'test -s docs/testing.md',
  interactive: true,
};
const routines: Routine[] = [];
const settings = {
  routines,
  trustedDevices: { enabled: true, allowUntilRemoved: true },
  access: {
    deploymentId: 'qa-replica-lab',
    roles: ['owner'],
    clients: ['gaia-web'],
    minimumAssurance: tls ? 'elevated' : 'baseline',
    accessSeconds: 300,
    pairingSeconds: 15,
    maxApprovalAgeSeconds: 60,
  },
  ...(!tls && {
    coordinatorCluster: 'lab',
    replicateStorage: true,
    requireSynchronousReplica: sync,
  }),
  statusTools: true,
  enabled: true,
  directory: join(directory, disk),
  targets: [target],
  image,
  models: ['openai/gpt-6.3-astra'],
  model: 'openai/gpt-6-luna',
};
if (!existsSync(filename)) await writeFile(filename, JSON.stringify(settings));
else {
  const current = JSON.parse(await readFile(filename, 'utf8'));
  current.directory = settings.directory;
  current.statusTools = true;
  await writeFile(filename, JSON.stringify(current));
}
if (process.env.NODE_ENV !== 'production' || process.env.GAIA_ENV !== 'production')
  throw new Error('production mode required');
console.log('Loading');
const { createGaiaBackend } = await import('../../../../build/src/index.js');
const { registerCode } = await import('../../../../build/src/infrastructure/code/registerCode.js');
const { getActiveContainer } = await import('../../../../build/src/infrastructure/runtime/runtimeContext.js');
const backend = createGaiaBackend();
const code = process.argv.includes('--without-code') ? undefined : await registerCode(backend, filename);
const server = await backend.start();
const users = getActiveContainer().get<UserAppService>(Symbol.for('UserAppService'));
const owner = (await users.findByRole('owner'))?.[0];
if (!owner) throw new Error('Lab owner was not created.');
target.users = [owner.id];
routines.push({ id: 'verify-docs', targetId: 'example', kind: 'checks', name: 'Verify repository' });
if (monitor) {
  settings.targets.push({ ...target, id: 'negative', test: 'test -e missing-file-for-automation-qa' });
  routines.push({
    id: 'monitor-failure',
    name: 'Expected failure',
    targetId: 'negative',
    kind: 'checks',
  });
}
await writeFile(filename, JSON.stringify(settings, null, 2));
code?.automation.start(server);
process.send('ready');
