import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { Container } from 'inversify';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createConfigService, createConfigServiceFromFiles } from '../../config/config.js';
import { clearActiveRuntimeContext, setActiveRuntimeContext } from '../runtime/runtimeContext.js';
import { resolveRuntimeConfigService, shutdownGaiaTelemetry } from './instrumentation.js';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);

interface ConfigEnvSnapshot {
  GAIA_FRAMEWORK_CONFIG_DIR: string | undefined;
  GAIA_ENV: string | undefined;
  NODE_ENV: string | undefined;
  JWT_ISSUER: string | undefined;
  AUTH_ACCESS_TOKEN_ACTIVE_KID: string | undefined;
  AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64: string | undefined;
  AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON: string | undefined;
  AUTH_REFRESH_TOKEN_HMAC_KEY: string | undefined;
  AUTH_CSRF_HMAC_KEY: string | undefined;
}

function captureConfigEnv(): ConfigEnvSnapshot {
  return {
    GAIA_FRAMEWORK_CONFIG_DIR: process.env.GAIA_FRAMEWORK_CONFIG_DIR,
    GAIA_ENV: process.env.GAIA_ENV,
    NODE_ENV: process.env.NODE_ENV,
    JWT_ISSUER: process.env.JWT_ISSUER,
    AUTH_ACCESS_TOKEN_ACTIVE_KID: process.env.AUTH_ACCESS_TOKEN_ACTIVE_KID,
    AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64: process.env.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64,
    AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON: process.env.AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON,
    AUTH_REFRESH_TOKEN_HMAC_KEY: process.env.AUTH_REFRESH_TOKEN_HMAC_KEY,
    AUTH_CSRF_HMAC_KEY: process.env.AUTH_CSRF_HMAC_KEY,
  };
}

function restoreConfigEnv(snapshot: ConfigEnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

describe('resolveRuntimeConfigService', () => {
  let envSnapshot: ConfigEnvSnapshot | undefined;

  beforeEach(async () => {
    clearActiveRuntimeContext();
    await shutdownGaiaTelemetry();
  });

  afterEach(async () => {
    clearActiveRuntimeContext();
    await shutdownGaiaTelemetry();

    if (envSnapshot) {
      restoreConfigEnv(envSnapshot);
      envSnapshot = undefined;
    }
  });

  it('returns the explicit config service when one is provided', () => {
    const configService = createConfigService({
      nodeEnv: 'test',
      logging: {
        providers: {
          otel: {
            enabled: false,
            endpoint: 'http://localhost:4318/v1/traces',
            logEndpoint: 'http://localhost:4318/v1/logs',
            metricEndpoint: 'http://localhost:4318/v1/metrics',
            serviceName: 'gaia-test',
          },
        },
      },
    });

    expect(resolveRuntimeConfigService(configService)).to.equal(configService);
  });

  it('returns the active runtime context config service when one exists', () => {
    const configService = createConfigService({
      nodeEnv: 'test',
      logging: {
        providers: {
          otel: {
            enabled: false,
            endpoint: 'http://localhost:4318/v1/traces',
            logEndpoint: 'http://localhost:4318/v1/logs',
            metricEndpoint: 'http://localhost:4318/v1/metrics',
            serviceName: 'gaia-test',
          },
        },
      },
    });

    setActiveRuntimeContext({
      container: new Container(),
      configService,
      promptTemplates: {
        defaultSystemMessage: "test system prompt",
      memoryMessagePrefix: "test memory prompt",
      conversationRecapInstructions: "test recap prompt",
      },
    });

    expect(resolveRuntimeConfigService()).to.equal(configService);
  });

  it('falls back to loading config files when no runtime context exists', () => {
    envSnapshot = captureConfigEnv();
    process.env.GAIA_FRAMEWORK_CONFIG_DIR = packageRoot;
    process.env.GAIA_ENV = 'test';
    process.env.NODE_ENV = 'test';
    process.env.JWT_ISSUER = 'https://api.gaia.test';
    process.env.AUTH_ACCESS_TOKEN_ACTIVE_KID = 'test-key';
    process.env.AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64 = 'test-private-key';
    process.env.AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON = '{"test-key":"test-public-key"}';
    process.env.AUTH_REFRESH_TOKEN_HMAC_KEY = 'r'.repeat(32);
    process.env.AUTH_CSRF_HMAC_KEY = 'c'.repeat(32);

    const resolvedConfigService = resolveRuntimeConfigService();
    const expectedConfigService = createConfigServiceFromFiles();

    expect(resolvedConfigService).to.equal(expectedConfigService);
  });
});
