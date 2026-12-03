import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createAcceptanceAuthEnvironment } from '../../../acceptance/approvals/support/acceptanceAuthEnvironment.ts';

export function googleRecoveryEnvironment(
  template: string,
  root: string,
  directory: string,
  base: string,
  provider: string,
): Record<string, string> {
  const secret = randomBytes(32).toString('hex');
  const env: Record<string, string> = {};

  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
    if (process.env[name]) env[name] = process.env[name]!;
  }

  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) env[match[1]] = 'false';

    if (match[1].endsWith('_API_KEY') && !match[1].endsWith('_ALLOW_API_KEY')) {
      env[match[1]] = 'fixture-unused';
    }
  }

  return Object.assign(env, createAcceptanceAuthEnvironment(base), {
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
    INITIAL_OWNER_EMAIL: `google-recovery-${secret.slice(0, 12)}@example.test`,
    INITIAL_OWNER_PASSWORD: `Fixture-${secret.slice(0, 48)}!`,
    GAIA_AUTH_EMAIL_ENABLED: 'true',
    GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: secret,
    EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: secret,
    IDENTITY_LINK_TOKEN_HMAC_KEY: secret,
    TOOL_APPROVALS_ENABLED: 'false',
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    GOOGLE_INTEGRATION_ENABLED: 'true',
    INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY: secret,
    GOOGLE_INTEGRATION_RETURN_URIS: `${base}/fixture/return`,
    GOOGLE_INTEGRATION_OAUTH_CLIENT_ID: 'simulated-client',
    GOOGLE_INTEGRATION_OAUTH_CLIENT_SECRET: secret,
    GOOGLE_INTEGRATION_OAUTH_REDIRECT_URI: `${base}/api/v1/integrations/google/oauth/callback`,
    BLOB_STORAGE_ENABLED: 'true',
    BLOB_STORAGE_PROVIDER: 'filesystem',
    BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'),
    BLOB_STORAGE_DELIVERY_SIGNING_KEY: secret,
    ENABLE_KNOWLEDGE_GRAPH: 'false',
    CODE_REVIEW_ENABLED: 'false',
    OTEL_ENABLED: 'false',
    OTEL_SDK_DISABLED: 'true',
    LOG_LEVEL: 'error',
    OPENAI_API_KEY: 'fixture-unused',
    OPENAI_LLM_PROVIDER_ENABLED: 'true',
    DEFAULT_MODEL: 'google-recovery-fixture/tool',
    AZURE_SPEECH_KEY: 'fixture-unused',
    AZURE_SPEECH_REGION: 'eastus',
    AWS_DEFAULT_REGION: 'us-east-1',
    AWS_EC2_METADATA_DISABLED: 'true',
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true',
    VOICE_MEDIA_LIVEKIT_API_URL: 'http://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL: 'ws://127.0.0.1:9',
    VOICE_MEDIA_LIVEKIT_API_KEY: 'fixture-unused',
    VOICE_MEDIA_LIVEKIT_API_SECRET: secret,
    GAIA_CONFIG_voiceMedia_backendModels: '{}',
    GAIA_GOOGLE_RECOVERY_FIXTURE: 'true',
    GAIA_GOOGLE_RECOVERY_PROVIDER: provider,
    TSX_TSCONFIG_PATH: join(root, 'packages/backend-core/tsconfig.test.json'),
  });
}
