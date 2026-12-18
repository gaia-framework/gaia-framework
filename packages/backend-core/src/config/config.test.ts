import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import { Container } from 'inversify';
import sinon from 'sinon';
import {
  ConfigLoader,
  ConfigReader,
  ConfigService,
} from '@gaia-framework/config';
import {
  createConfig,
  createConfigService,
  createConfigFromFiles,
  createConfigServiceFromFiles,
  loadConfigLayersFromFiles,
  loadConfigObjectFromFiles,
  resetConfigServiceCacheForTests,
} from './config.js';
import CoreTypes from '../core/infrastructure/di/types.js';

describe("loadConfigObjectFromFiles", () => {
  let directory: string;
  let previousObjectOverride: string | undefined;
  let previousKeyOverride: string | undefined;

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "gaia-config-layering-"));
    previousObjectOverride = process.env.GAIA_CONFIG;
    previousKeyOverride = process.env.GAIA_CONFIG_defaultModel;
    delete process.env.GAIA_CONFIG;
    delete process.env.GAIA_CONFIG_defaultModel;
  });

  afterEach(() => {
    restoreEnv("GAIA_CONFIG", previousObjectOverride);
    restoreEnv("GAIA_CONFIG_defaultModel", previousKeyOverride);
    rmSync(directory, { recursive: true, force: true });
  });

  it("applies production-local and runtime overrides in documented order", () => {
    writeYaml("config.yaml", "defaultModel: base/model\n");
    writeYaml("config.production.yaml", "defaultModel: production/model\n");
    writeYaml("config.local.yaml", "defaultModel: local/model\n");
    writeYaml("config.production.local.yaml", "defaultModel: deployment/model\n");
    process.env.GAIA_CONFIG = JSON.stringify({ defaultModel: "object/model" });
    process.env.GAIA_CONFIG_defaultModel = "key/model";

    const config = loadConfigObjectFromFiles({
      basePath: directory,
      envName: "production",
      argv: [],
    });

    expect(config.defaultModel).to.equal("key/model");
  });

  it("rejects a stale local callback override after merging nested defaults", () => {
    const callback = "https://gaia.example.org/oauth/native/ios/callback";
    writeYaml("config.yaml", JSON.stringify({
      auth: { clients: { enabledNativeApps: [], mobile: { ios: { redirectUris: [callback] } } } },
    }));
    writeYaml("config.local.yaml", JSON.stringify({
      auth: { clients: { mobile: { iosRedirectUris: [] } } },
    }));

    const diagnostic = sinon.stub(console, "error");
    try {
      expect(() => loadConfigObjectFromFiles({ basePath: directory, envName: "test", argv: [] }))
        .to.throw("Invalid configuration.");
      expect(diagnostic.calledWithMatch("auth.clients.mobile.iosRedirectUris: Retired setting. Use auth.clients.mobile.ios.redirectUris"))
        .to.equal(true);
    } finally {
      diagnostic.restore();
    }
  });

  it("keeps Azure deployments out of the shared backend config", () => {
    const backendPath = fileURLToPath(new URL("../../../../apps/backend/", import.meta.url));
    const config = new ConfigLoader().loadYamlConfig(path.join(backendPath, "config.yaml"));
    expect(config.ai?.llm?.providers?.azure?.deployments).to.be.undefined;
  });

  it("loads private Azure deployment registrations from local config", () => {
    writeYaml("config.yaml", "ai:\n  llm:\n    providers:\n      azure:\n        enabled: false\n");
    const deployments = { "team-astra": { template: "gpt-6-astra", deploymentName: "private-chat", api: "responses" } };
    writeYaml("config.local.yaml", JSON.stringify({ ai: { llm: { providers: { azure: { deployments } } } } }));
    const config = loadConfigObjectFromFiles({ basePath: directory, envName: "test", argv: [] });
    expect(config.ai.llm.providers.azure.deployments).to.deep.equal(deployments);
    expect(config.ai.llm.providers.azure.enabled).to.equal(false);
  });

  function writeYaml(fileName: string, contents: string): void {
    writeFileSync(path.join(directory, fileName), contents, "utf8");
  }
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe('GAIA configuration factories', () => {
  const sandbox = sinon.createSandbox();
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'gaia-config-factories-'));
    sandbox.stub(process, 'env').value({ NODE_ENV: 'test', GAIA_ENV: 'test' });
    resetConfigServiceCacheForTests();
  });

  afterEach(() => {
    sandbox.restore();
    rmSync(directory, { recursive: true, force: true });
  });

  it('infers a single Foundry connection and requires an explicit valid route when there are several', () => {
    const red = { endpoint: 'https://red.example.test', apiKey: 'red-test-key' };
    const blue = { endpoint: 'https://blue.example.test', apiKey: 'blue-test-key' };
    const parse = (azure: object) => createConfigService({ ai: { llm: { providers: { azure } } } });
    const errors = sandbox.stub(console, 'error');

    assert.doesNotThrow(() => parse({ enabled: false }));
    assert.doesNotThrow(() => parse({ connections: { red }, deployments: { chat: {} } }));
    assert.doesNotThrow(() => parse({ connections: { red, blue }, deployments: { chat: { connection: 'blue' }, hidden: { enabled: false } } }));
    for (const azure of [
      { project: red, connections: { blue } },
      { connections: { red, blue }, deployments: { chat: {} } },
      { connections: { red }, deployments: { chat: { connection: 'blue' } } },
      { connections: { red, ' red ': blue }, deployments: { chat: { connection: 'red' } } },
      { project: red, deployments: { chat: { connection: 'blue' } } },
    ]) assert.throws(() => parse(azure), /Invalid configuration/);

    assert(!JSON.stringify(errors.args).includes('test-key'));
  });

  it('accepts routable Foundry base URLs and rejects URLs that cannot take an API path', () => {
    sandbox.stub(console, 'error');
    const parse = (endpoint: string) => createConfigService({
      ai: { llm: { providers: { azure: { connections: { east: { endpoint, apiKey: 'test-key' } } } } } },
    });

    for (const endpoint of ['https://east.example.test', 'https://east.example.test/api/projects/demo', 'http://localhost:4242']) {
      assert.doesNotThrow(() => parse(endpoint));
    }

    for (const endpoint of ['not-a-url', 'file:///tmp/demo', 'https://a:b@east.example.test',
      'https://east.example.test?version=1', 'https://east.example.test#', 'https://east.example.test?']) {
      assert.throws(() => parse(endpoint), /Invalid configuration/);
    }
  });

  it('preserves single-project environment defaults and explicit project values', () => {
    process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT = 'https://legacy.example.test';
    process.env.AZURE_FOUNDRY_PROJECT_API_KEY = 'legacy-test-key';
    const provider = (azure: object) => createConfig({ ai: { llm: { providers: { azure } } } });
    const path = 'ai.llm.providers.azure.project';
    assert.equal(provider({ enabled: true }).getString(path + '.endpoint'), process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT);
    const override = provider({ enabled: true, project: { apiKey: 'override' } });
    assert.equal(override.getString(path + '.apiKey'), 'override');
    assert.equal(override.getString(path + '.endpoint'), process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT);
    assert.equal(provider({ connections: { one: { endpoint: 'https://one.example.test', apiKey: 'one' } } }).has(path), false);
  });

  function save(name: string, value: unknown): void {
    writeFileSync(path.join(directory, name), JSON.stringify(value), 'utf8');
  }

  function options() {
    return { basePath: directory, argv: [] };
  }

  it('loads dotted reasoning model IDs literally and enables shadow planning only on request', () => {
    writeFileSync(path.join(directory, 'config.yaml'), [
      'voiceMedia:',
      '  speculativeToolPlanningShadow: ${VOICE_MEDIA_SPECULATIVE_TOOL_PLANNING_SHADOW:-false}',
      '  singleDecisionTimeoutOverrides: {}',
    ].join('\n'));
    writeFileSync(path.join(directory, 'config.local.yaml'), [
      'voiceMedia:',
      '  singleDecisionTimeoutOverrides:',
      '    openai/gpt-6.2-sol: 2500',
      '    azure/gpt-6.2-sol: 4500',
    ].join('\n'));

    const config = createConfigServiceFromFiles({ ...options(), cache: false });
    assert.equal(config.getBoolean('voiceMedia.speculativeToolPlanningShadow'), false);
    assert.equal(config.getNumber('voiceMedia.singleDecisionTimeoutMs'), 8_000);
    assert.equal(config.getOptionalNumber(['voiceMedia', 'singleDecisionTimeoutOverrides', 'openai/gpt-6.2-sol']), 2_500);
    assert.equal(config.getOptionalNumber(['voiceMedia', 'singleDecisionTimeoutOverrides', 'azure/gpt-6.2-sol']), 4_500);
    assert.equal(config.getOptionalNumber(['voiceMedia', 'singleDecisionTimeoutOverrides', 'openai/gpt-6']), undefined);

    process.env.VOICE_MEDIA_SPECULATIVE_TOOL_PLANNING_SHADOW = 'true';
    const enabled = createConfigServiceFromFiles({ ...options(), cache: false });
    assert.equal(enabled.getBoolean('voiceMedia.speculativeToolPlanningShadow'), true);
  });

  it('registers the supplied config service under the GAIA injection token', () => {
    const reader = createConfig({ port: '4321' });
    assert(reader instanceof ConfigReader);

    const service = createConfigService(reader);
    const container = new Container();
    container.bind<ConfigService>(CoreTypes.ConfigService).toConstantValue(service);

    const resolved = container.get<ConfigService>(CoreTypes.ConfigService);
    assert.equal(resolved, service);
    assert(resolved instanceof ConfigService);
    assert.equal(resolved.getNumber('port'), 4321);
  });

  it('retains application defaults, coercions, unknown keys and legacy normalization', () => {
    const config = createConfig({
      port: '4321', useHttps: 'false', runtimeExecutorEnabled: false,
      runtimeExecutorMode: 'docker', custom: { marker: 'retained' },
    });

    assert.equal(config.getNumber('port'), 4321);
    assert.equal(config.getBoolean('useHttps'), false);
    assert.equal(config.getBoolean('runtimeExecutor.enabled'), false);
    assert.equal(config.getString('runtimeExecutor.mode'), 'docker');
    assert.equal(config.getString('custom.marker'), 'retained');
    assert(config.has('database.type'));
    assert.equal(createConfigService({}).getNumber('port'), createConfig({}).getNumber('port'));
  });

  it('lets explicit runtime settings take precedence over legacy aliases', () => {
    const config = createConfig({ runtimeExecutorEnabled: true, runtimeExecutor: { enabled: false } });
    assert.equal(config.getBoolean('runtimeExecutor.enabled'), false);
  });

  it('preserves schema error presentation and never silently accepts invalid settings', () => {
    const errors = sandbox.stub(console, 'error');
    assert.throws(() => createConfig({ port: 'invalid' }), /Invalid configuration. See above for details/);
    assert.match(String(errors.firstCall.args[0]), /Config validation error\(s\):\nport:/);
    assert.throws(() => createConfigService({ port: 'invalid' }), /Invalid configuration/);
  });

  it('validates file factories while keeping raw layers unvalidated', () => {
    save('config.yaml', { port: 'invalid' });
    sandbox.stub(console, 'error');

    assert.equal(loadConfigLayersFromFiles(options()).port, 'invalid');
    assert.throws(() => loadConfigObjectFromFiles(options()), /Invalid configuration/);
    assert.throws(() => createConfigFromFiles(options()), /Invalid configuration/);
    assert.throws(() => createConfigServiceFromFiles(options()), /Invalid configuration/);
  });

  it('merges four YAML layers then object and per-key GAIA overrides', () => {
    save('config.yaml', { custom: { nested: { base: 1 }, list: ['base'], clear: 'value' } });
    save('config.test.yaml', { custom: { nested: { environment: 2 }, list: ['environment'] } });
    save('config.local.yaml', { custom: { nested: { local: 3 }, clear: null } });
    save('config.test.local.yaml', { custom: { nested: { last: 4 }, list: ['last'] } });
    process.env.GAIA_CONFIG = JSON.stringify({ custom: { nested: { object: 5 } } });
    process.env.GAIA_CONFIG_custom_nested_key = '6';
    process.env.GAIA_CONFIG_custom_foundry___local_api__key = 'synthetic';
    process.env.CONFIG = '{"port":9999}';
    process.env.CONFIG_custom_list = '["wrong"]';

    const raw = loadConfigLayersFromFiles(options());
    assert.deepEqual(raw.custom, {
      nested: { base: 1, environment: 2, local: 3, last: 4, object: 5, key: 6 },
      list: ['last'], clear: null, 'foundry-local': { api_key: 'synthetic' },
    });
    assert.equal(raw.port, undefined);
  });

  it('honors GAIA directory/environment conventions and explicit argument precedence', () => {
    save('config.yaml', { marker: 'base' });
    save('config.test.yaml', { marker: 'gaia' });
    save('config.production.yaml', { marker: 'node' });
    save('config.development.yaml', { marker: 'development' });
    process.env.GAIA_FRAMEWORK_CONFIG_DIR = directory;
    process.env.CONFIG_DIR = path.join(directory, 'unused');
    process.env.CONFIG_ENV = 'unused';
    assert.equal(loadConfigLayersFromFiles({ argv: [] }).marker, 'gaia');
    delete process.env.GAIA_ENV;
    process.env.NODE_ENV = 'production';
    assert.equal(loadConfigLayersFromFiles({ argv: [] }).marker, 'node');
    assert.equal(loadConfigLayersFromFiles({ envName: 'test', argv: [] }).marker, 'gaia');
    assert.equal(loadConfigLayersFromFiles({ ...options(), envName: 'missing' }).marker, 'base');
    delete process.env.NODE_ENV;
    assert.equal(loadConfigLayersFromFiles({ argv: [] }).marker, 'development');

    process.env.GAIA_FRAMEWORK_CONFIG_DIR = path.join(directory, 'unused');
    assert.equal(loadConfigLayersFromFiles({ ...options(), envName: 'test' }).marker, 'gaia');
  });

  it('reuses service identity but refreshes when overrides or placeholder environments change', () => {
    writeFileSync(path.join(directory, 'config.yaml'), 'port: ${FIXTURE_PORT:-4321}\n', 'utf8');
    const first = createConfigServiceFromFiles(options());
    assert.equal(createConfigServiceFromFiles(options()), first);
    process.env.FIXTURE_PORT = '4322';
    const second = createConfigServiceFromFiles(options());
    assert.notEqual(second, first);
    assert.equal(second.getNumber('port'), 4322);
    process.env.GAIA_CONFIG_port = '4323';
    const third = createConfigServiceFromFiles(options());
    assert.notEqual(third, second);
    assert.equal(third.getNumber('port'), 4323);
    resetConfigServiceCacheForTests();
    assert.notEqual(createConfigServiceFromFiles(options()), third);
  });

  it('does not allow a neutral CONFIG_ENV variable to bypass GAIA cache-reset guards', () => {
    process.env.GAIA_ENV = 'production';
    process.env.NODE_ENV = 'production';
    process.env.CONFIG_ENV = 'test';
    assert.throws(resetConfigServiceCacheForTests, /only be reset in a test environment/);
  });
});
