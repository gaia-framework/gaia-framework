import { expect } from "chai";
import { ZodError } from "zod";
import { BackendConfigSchema } from "./schema.js";

const AUTHORIZATION_SESSION_CONFIG = {
  jwtIssuer: 'https://api.gaia.test',
  accessTokens: {
    activeKid: 'test-key',
    privateKeyPemBase64: 'test-private-key',
    publicKeysJson: '{"test-key":"test-public-key"}',
  },
  refreshTokens: { hmacKey: 'r'.repeat(32) },
  csrfHmacKey: 'c'.repeat(32),
};

describe("BackendConfigSchema", () => {
  it('defaults to WebSocket renewal and honors an explicit rollback in YAML or the environment', () => {
    const parse = (websocketRenewal?: { enabled?: unknown }) => BackendConfigSchema.parse({
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      auth: { ...AUTHORIZATION_SESSION_CONFIG, websocketRenewal },
    }).auth?.websocketRenewal.enabled;

    expect(parse()).to.equal(true);
    expect(parse({})).to.equal(true);
    expect(parse({ enabled: 'true' })).to.equal(true);
    expect(parse({ enabled: false })).to.equal(false);
    expect(parse({ enabled: 'false' })).to.equal(false);
    expect(() => parse({ enabled: 'invalid' })).to.throw(ZodError);
  });

  describe('MiniMax provider settings', () => {
    const database = { type: 'sqlite', sqlite: { filename: ':memory:' } };

    for (const capability of ['llm', 'images', 'videos', 'speech'] as const) {
      const config = (minimax?: Record<string, unknown>) => ({
        database,
        ai: { [capability]: { providers: { minimax } } },
      });

      it(`allows ${capability} to be omitted and requires a key only when enabled`, () => {
        const omitted = BackendConfigSchema.parse(config());
        const keyOnly = BackendConfigSchema.parse(config({ apiKey: 'fixture' }));

        expect(omitted.ai?.[capability]?.providers?.minimax).to.be.undefined;
        expect(keyOnly.ai?.[capability]?.providers?.minimax?.enabled).not.to.equal(true);
        expect(BackendConfigSchema.safeParse(config({ enabled: true, apiKey: ' ' })).success).to.equal(false);

        const enabled = BackendConfigSchema.parse(config({ enabled: true, apiKey: ' fixture ' }));
        expect(enabled.ai?.[capability]?.providers?.minimax).to.deep.equal({
          enabled: true,
          apiKey: 'fixture',
          apiUrl: 'https://api.minimax.io/v1',
        });
      });
    }

    it('accepts a versioned HTTPS endpoint and rejects embedded credentials or parameters', () => {
      const parse = (apiUrl: string) => BackendConfigSchema.safeParse({
        database,
        ai: { speech: { providers: { minimax: { apiUrl } } } },
      }).success;

      expect(parse('https://proxy.example/minimax/v1/')).to.equal(true);
      const invalidUrls = [
        'http://proxy.example/v1',
        'https://user@proxy.example/v1',
        'https://proxy.example/v1?key=value',
        'https://proxy.example/v1#fragment',
        'https://proxy.example/v2',
      ];

      for (const url of invalidUrls) {
        expect(parse(url)).to.equal(false);
      }
    });
  });

  it('validates configurable voice sample budgets and decipher deadlines', () => {
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } }, cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' } };
    const parsed = BackendConfigSchema.parse({ ...base, ai: { speech: { cloning: {} }, youtube: {} } });
    expect(parsed.ai?.speech?.cloning).to.deep.equal({ maxFileBytes: 10_485_760, maxFiles: 3, maxTotalBytes: 31_457_280 });
    expect(parsed.ai?.youtube?.decipherTimeoutMs).to.equal(1_000);
    for (const key of ['maxFileBytes', 'maxFiles', 'maxTotalBytes']) {
      for (const invalid of [0, -1, 1.5, Infinity]) {
        expect(BackendConfigSchema.safeParse({ ...base, ai: { speech: { cloning: { [key]: invalid } } } }).success).to.equal(false);
      }
    }
    for (const invalid of [0, 30_001, Infinity]) {
      expect(BackendConfigSchema.safeParse({ ...base, ai: { youtube: { decipherTimeoutMs: invalid } } }).success).to.equal(false);
    }
  });

  it('defaults Docker VNC to loopback and accepts only host IP addresses', () => {
    const parse = (vncBindAddress?: string) => BackendConfigSchema.parse({
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' },
      'workspace-executor': { vncBindAddress },
    })['workspace-executor']?.vncBindAddress;
    expect(parse()).to.equal('127.0.0.1');
    for (const address of ['192.0.2.10', '::1']) expect(parse(address)).to.equal(address);
    for (const invalid of ['', 'localhost', '127.0.0.1:5900', '256.1.1.1']) {
      expect(() => parse(invalid)).to.throw(ZodError);
    }
  });

  it('keeps workspace profiles optional and validates enabled explicit defaults', () => {
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } }, cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' } };
    expect(BackendConfigSchema.parse(base)['workspace-execution']).to.be.undefined;
    expect(() => BackendConfigSchema.parse({ ...base, 'workspace-executor': { provider: 'aci' } })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({ ...base, 'workspace-execution': { defaultProfile: 'old',
      profiles: { old: { provider: 'aci' } } } })).to.throw(ZodError);

    const configuration = { defaultProfile: 'local', profiles: { local: { provider: 'docker' }, retired: { provider: 'docker', enabled: false } } };
    expect(BackendConfigSchema.parse({ ...base, 'workspace-execution': configuration })['workspace-execution']?.profiles.local.enabled).to.equal(true);
    expect(() => BackendConfigSchema.parse({ ...base, 'workspace-execution': { ...configuration, defaultProfile: 'missing' } })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({ ...base, 'workspace-execution': { ...configuration, defaultProfile: 'retired' } })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({ ...base, 'workspace-execution': { defaultProfile: 'local', profiles: { local: { provider: 'docker', endpoint: 'arbitrary-host' } } } })).to.throw(ZodError);
  });

  describe('gaiaAccessMode', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' },
      auth: AUTHORIZATION_SESSION_CONFIG,
    };

    it('defaults to restricted', () => {
      expect(BackendConfigSchema.parse(base).gaiaAccessMode).to.equal('restricted');
    });

    for (const mode of ['restricted', 'open']) {
      it(`accepts ${mode}`, () => {
        expect(BackendConfigSchema.parse({ ...base, gaiaAccessMode: mode }).gaiaAccessMode).to.equal(mode);
      });
    }

    for (const invalid of ['restrcted', 'Restricted', 'OPEN', '', 'testvalue']) {
      it(`rejects ${JSON.stringify(invalid)} instead of treating it as open`, () => {
        expect(() => BackendConfigSchema.parse({ ...base, gaiaAccessMode: invalid })).to.throw(ZodError);
      });
    }
  });

  it('uses GPT-6.2 Sol unless the deployment config specifies a model', () => {
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } } };

    expect(BackendConfigSchema.parse(base).defaultModel).to.equal('openai/gpt-6.2-sol');
    expect(BackendConfigSchema.parse({ ...base, defaultModel: 'azure/custom-chat' }).defaultModel)
      .to.equal('azure/custom-chat');
  });

  it('allows FLUX 3.1 as an explicit editor and preserves the default editor', () => {
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } } };
    const editor = (defaultModel?: string) =>
      BackendConfigSchema.parse({ ...base, ai: { images: { editing: { defaultModel } } } }).ai?.images?.editing?.defaultModel;

    expect(editor()).to.equal('openai/gpt-image-2.5-sunburst');
    expect(editor('bfl/flux-3.1-image')).to.equal('bfl/flux-3.1-image');
    expect(() => editor('bfl/flux-2-pro')).to.throw(ZodError);
  });

  it('defaults to the full FLUX edit pixel ceiling and preserves lower deployment limits', () => {
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } } };
    const pixels = (maxInputPixels?: number) =>
      BackendConfigSchema.parse({ ...base, ai: { images: { editing: { maxInputPixels } } } }).ai?.images?.editing?.maxInputPixels;

    expect(pixels()).to.equal(16_822_272);
    expect(pixels(16_822_272)).to.equal(16_822_272);
    expect(pixels(16_000_000)).to.equal(16_000_000);
    expect(() => pixels(16_822_273)).to.throw(ZodError);
  });

  it('retains task-wide execution budgets including explicit zero and unlimited settings', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' }
    };
    const parse = (budget: unknown) => BackendConfigSchema.parse({ ...base, ai: { llm: { options: { execution: { budget } } } } });
    const budget = {
      maxRequests: 0,
      maxAdmissions: null,
      maxReservedInputTokens: 1000000,
      maxReservedOutputTokens: null
    };

    expect(parse(budget).ai?.llm?.options?.execution?.budget).to.deep.equal(budget);

    for (const invalid of [{ maxRequests: -1 }, { maxAdmissions: 1.5 }, { maxReservedCostMicroUnits: Infinity }, { deadlineAt: 1000 }]) {
      expect(() => parse(invalid)).to.throw(ZodError);
    }
  });

  it('defaults delegation cumulative limits to unlimited while retaining concurrency and explicit finite environment values', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' }
    };
    const parse = (subagents: unknown) => BackendConfigSchema.parse({ ...base, runs: { subagents } }).runs?.subagents;
    const defaults = parse({})!;

    expect(defaults).to.include({
      maxConcurrent: 3,
      maxDepth: 1,
      maxTotal: 8,
      maxModelRequests: null,
      maxAdmissions: null,
      maxTaskDurationMs: null,
      maxReservedOutputTokens: null,
      maxReservedInputTokens: null,
      maxReservedCostMicroUnits: null
    });
    expect(defaults.progress).to.include({ maxReportsPerRun: null, minIntervalMs: 2000, maxPendingReportsPerRun: 256 });
    expect(parse({ maxModelRequests: 'null', maxTaskDurationMs: 'unlimited', maxReservedOutputTokens: '2500000' }))
      .to.include({ maxModelRequests: null, maxTaskDurationMs: null, maxReservedOutputTokens: 2500000 });
    expect(parse({ maxModelRequests: 0, maxAdmissions: 1200 })).to.include({ maxModelRequests: 0, maxAdmissions: 1200 });
  });

  it('validates independently configurable aggregate scheduling capacity', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' }
    };
    const parse = (scheduling: unknown) => BackendConfigSchema.parse({ ...base, runs: { subagents: { scheduling } } });

    expect(parse({}).runs?.subagents?.scheduling).to.deep.equal({ maxConcurrent: 100, maxConcurrentPerUser: 20, userLimits: {} });
    expect(parse({ maxConcurrent: 200, maxConcurrentPerUser: 40, userLimits: { owner: 60 } })
      .runs?.subagents?.scheduling.maxConcurrent).to.equal(200);

    for (const scheduling of [{ maxConcurrent: 0 }, { maxConcurrentPerUser: -1 }, { maxConcurrent: 1.5 },
    { userLimits: { owner: 0 } }, { userLimits: { owner: Infinity } }, { unknown: true }]) {
      expect(() => parse(scheduling)).to.throw(ZodError);
    }
  });

  it('validates bounded per-user subagent allocations and rejects unknown policy fields', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' }
    };
    const parsed = BackendConfigSchema.parse({
      ...base,
      runs: {
        subagents: {
          maxConcurrent: 10,
          maxTotal: 20,
          userLimits: { owner: { maxConcurrent: 5, maxTotal: 12 } },
        }
      }
    });

    expect(parsed.runs?.subagents?.userLimits.owner).to.deep.equal({ maxConcurrent: 5, maxTotal: 12 });

    for (const limits of [{ maxConcurrent: 0 }, { maxConcurrent: 33 }, { maxTotal: 101 }, { enabled: true }]) {
      expect(() => BackendConfigSchema.parse({
        ...base, runs: {
          subagents: {
            userLimits: { owner: limits },
          }
        }
      })).to.throw(ZodError);
    }
  });

  it('retains deprecated execution aliases and preserves optional unlimited defaults', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' },
    };
    const disabled = BackendConfigSchema.parse({ ...base, ai: { llm: { options: { execution: {} } } } });
    const unlimited = BackendConfigSchema.parse({
      ...base,
      ai: {
        llm: {
          options: {
            execution: {
              enabled: true, maxToolCallRounds: null, maximumDurationMs: 86_400_000,
            }
          }
        }
      }
    });

    expect(disabled.ai?.llm?.options?.execution?.enabled).to.be.undefined;
    expect(BackendConfigSchema.parse({
      ...base,
      ai: {
        llm: {
          options: {
            execution: {
              enabled: false, durableByDefault: false,
            }
          }
        }
      }
    }).ai?.llm?.options?.execution).to.include({ enabled: false, durableByDefault: false });
    expect(unlimited.ai?.llm?.options?.execution?.maxToolCallRounds).to.be.null;
    expect(() => BackendConfigSchema.parse({
      ...base, ai: {
        llm: {
          options: {
            execution: {
              maximumToolCallRounds: 0,
            }
          }
        }
      }
    })).to.throw(ZodError);
  });
  it('keeps the three Meta capabilities independently opt-in without changing defaults', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' }
    };
    const defaults = BackendConfigSchema.parse(base);
    const parsed = BackendConfigSchema.parse({
      ...base,
      ai: {
        llm: { providers: { meta: { enabled: true, apiKey: 'test-meta' } } },
        images: { providers: { meta: { enabled: false, apiKey: 'test-meta' } } },
        speech: { providers: { meta: { enabled: true, apiKey: 'test-meta' } } },
      }
    });

    expect(parsed.ai?.llm?.providers?.meta?.enabled).to.equal(true);
    expect(parsed.ai?.images?.providers?.meta?.enabled).to.equal(false);
    expect(parsed.ai?.speech?.providers?.meta?.enabled).to.equal(true);
    expect(parsed.defaultModel).to.equal(defaults.defaultModel);
    expect(defaults.ai?.llm?.providers?.meta?.enabled ?? false).to.equal(false);
  });
  it("defaults realtime media vision to Astra and preserves explicit deployment overrides", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: "standalone", processRole: "combined" },
      realtimeMedia: {},
    };

    expect(BackendConfigSchema.parse(base).realtimeMedia?.visionModel).to.equal("openai/gpt-6-astra");
    expect(BackendConfigSchema.parse({
      ...base,
      realtimeMedia: { visionModel: "openai/gpt-5.6-terra" },
    }).realtimeMedia?.visionModel).to.equal("openai/gpt-5.6-terra");
  });

  it("permits plaintext MQTT only outside production", () => {
    const mqtt = {
      enabled: true,
      internalBrokerUrl: "mqtt://broker.test:1883",
      publicBrokerUrl: "mqtt://broker.test:1883",
      gateway: { username: "gateway", password: "secret" },
      provisioning: { adminUsername: "admin", adminPassword: "secret" },
    };
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: "standalone", processRole: "combined" },
    };

    expect(() => BackendConfigSchema.parse({ ...base, nodeEnv: "development", connectedDevices: { mqtt } }))
      .not.to.throw();
    expect(() => BackendConfigSchema.parse({ ...base, nodeEnv: "production", connectedDevices: { mqtt } }))
      .to.throw("Production MQTT broker URLs must use TLS");
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      connectedDevices: {
        mqtt: {
          ...mqtt,
          internalBrokerUrl: "mqtt://user:secret@broker.test:1883",
        },
      },
    })).to.throw("MQTT broker URL must not contain credentials");
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "production",
      connectedDevices: {
        mqtt: {
          ...mqtt,
          internalBrokerUrl: "mqtts://broker.test:8883",
          publicBrokerUrl: "mqtts://broker.test:8883",
        },
      },
    })).not.to.throw();

  });

  it("permits plaintext realtime media only outside production", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: "standalone", processRole: "combined" },
      objectStorage: {
        enabled: true,
        provider: "filesystem",
        filesystem: { rootDirectory: "./data/blobs", bucketName: "private" },
        delivery: { signingKey: "local-test-media-signing-key-123456" },
      },
    };
    const realtimeMedia = {
      enabled: true,
      deployment: "self_hosted",
      apiUrl: "http://media.test:7880",
      websocketUrl: "ws://media.test:7880",
      webhookPublicUrl: "http://api.test/api/v1/realtime-media/livekit/webhook",
      apiKey: "test-key",
      apiSecret: "test-secret",
      stagingProvider: "s3",
      staging: {
        bucketOrContainer: "gaia-realtime-media",
        endpoint: "http://staging.test:9000",
        accessKey: "test-access",
        secretKey: "test-secret",
      },
    };

    expect(() => BackendConfigSchema.parse({ ...base, nodeEnv: "development", realtimeMedia }))
      .not.to.throw();
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      realtimeMedia: { ...realtimeMedia, providerRequestTimeoutSeconds: 60, sessionLeaseSeconds: 60 },
    })).to.throw("Provider request timeout must be shorter than the session lease");
    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: { ...base.objectStorage, enabled: false },
      nodeEnv: "development",
      realtimeMedia,
    })).to.throw("Object storage must be enabled when realtime media is enabled");
    expect(() => BackendConfigSchema.parse({ ...base, nodeEnv: "production", realtimeMedia }))
      .to.throw("Production realtime media endpoints must use TLS");
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "production",
      realtimeMedia: {
        ...realtimeMedia,
        apiUrl: "http://gaia-realtime-media-livekit:7880",
        websocketUrl: "wss://media.example.test/rtc",
        webhookPublicUrl: "http://gaia-distributed:3001/api/v1/realtime-media/livekit/webhook",
        allowInsecureClusterEndpoints: true,
        staging: { ...realtimeMedia.staging, endpoint: "https://staging.test" },
      },
    })).not.to.throw();
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "production",
      realtimeMedia: {
        ...realtimeMedia,
        apiUrl: "http://media.example.test:7880",
        websocketUrl: "wss://media.example.test/rtc",
        webhookPublicUrl: "https://api.example.test/api/v1/realtime-media/livekit/webhook",
        allowInsecureClusterEndpoints: true,
        staging: { ...realtimeMedia.staging, endpoint: "https://staging.test" },
      },
    })).to.throw("Production realtime media endpoints must use TLS");
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "production",
      realtimeMedia: {
        ...realtimeMedia,
        apiUrl: "https://media.test",
        websocketUrl: "wss://media.test",
        webhookPublicUrl: "https://api.test/api/v1/realtime-media/livekit/webhook",
        staging: { ...realtimeMedia.staging, endpoint: "https://staging.test" },
      },
    })).not.to.throw();

    const azureRealtimeMedia = {
      ...realtimeMedia,
      stagingProvider: "azure" as const,
      staging: {
        bucketOrContainer: "gaia-realtime-media",
        accountName: "gaiarealtimemedia",
        accountKey: "test-account-key",
      },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      realtimeMedia: azureRealtimeMedia,
    })).not.to.throw();
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      realtimeMedia: {
        ...azureRealtimeMedia,
        staging: { ...azureRealtimeMedia.staging, endpoint: "http://127.0.0.1:10000/devstoreaccount1" },
      },
    })).to.throw("Azure realtime media staging does not support custom endpoints");
  });

  it("accepts a bounded Azure Event Grid MQTT configuration and rejects contradictory providers", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: "standalone", processRole: "combined" },
      nodeEnv: "production",
    };
    const azureEventGrid = {
      enabled: true,
      provider: "azure_event_grid",
      maximumPacketBytes: 524_288,
      sessionExpirySeconds: 28_800,
      provisioning: { provider: "azure_event_grid_arm" },
      azureEventGrid: {
        namespaceResourceId: "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-test/providers/Microsoft.EventGrid/namespaces/gaia-test",
        endpoint: "mqtts://gaia-test.eastus2-1.ts.eventgrid.azure.net:8883",
        certificateValidityDays: 90,
      },
    };

    const parsed = BackendConfigSchema.parse({ ...base, connectedDevices: { mqtt: azureEventGrid } });

    expect(parsed.connectedDevices?.mqtt).to.deep.include({
      enabled: true,
      provider: "azure_event_grid",
      maximumPacketBytes: 524_288,
      sessionExpirySeconds: 28_800,
    });
    expect(parsed.connectedDevices?.mqtt?.gateway.subscriptionGroup)
      .to.equal("gaia-connected-device-gateways-v1");
    expect(() => BackendConfigSchema.parse({
      ...base,
      connectedDevices: {
        mqtt: {
          ...azureEventGrid,
          gateway: { subscriptionGroup: "shared/unsafe" },
        },
      },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      connectedDevices: { mqtt: { ...azureEventGrid, provisioning: { provider: "mosquitto_dynamic_security" } } },
    })).to.throw("Azure Event Grid requires the ARM credential provisioner");
    expect(() => BackendConfigSchema.parse({
      ...base,
      connectedDevices: { mqtt: { ...azureEventGrid, maximumPacketBytes: 524_289 } },
    })).to.throw("cannot exceed 512 KiB");
    expect(() => BackendConfigSchema.parse({
      ...base,
      connectedDevices: { mqtt: { ...azureEventGrid, sessionExpirySeconds: 28_801 } },
    })).to.throw("cannot exceed eight hours");

    const malformedEndpoint = BackendConfigSchema.safeParse({
      ...base,
      connectedDevices: {
        mqtt: {
          ...azureEventGrid,
          azureEventGrid: { ...azureEventGrid.azureEventGrid, endpoint: "not-a-url" },
        },
      },
    });

    expect(malformedEndpoint.success).to.equal(false);

    if (!malformedEndpoint.success) {
      expect(malformedEndpoint.error.issues).to.deep.include({
        code: "custom",
        path: ["connectedDevices", "mqtt", "azureEventGrid", "endpoint"],
        message: "MQTT broker URL is required when MQTT is enabled",
      });
    }
  });

  it("requires a dedicated continuation key for approval-enabled Anthropic providers", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: "standalone", processRole: "combined" },
      ai: { llm: { providers: { anthropic: { enabled: true, apiKey: "test" } } } },
      toolApprovals: { enabled: true },
    };

    expect(() => BackendConfigSchema.parse(base)).to.throw(/64-character hexadecimal/);
    const parsed = BackendConfigSchema.parse({
      ...base,
      toolApprovals: {
        enabled: true,
        providerContinuationEncryptionKey: "ab".repeat(32),
      },
    });

    expect(parsed.toolApprovals?.providerContinuationEncryptionKey).to.equal("ab".repeat(32));
    expect(() => BackendConfigSchema.parse({
      ...base,
      toolApprovals: { enabled: true, providerContinuationEncryptionKey: "not-a-key" },
    })).to.throw(/64-character hexadecimal/);

    expect(() => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: "standalone", processRole: "combined" },
      ai: {
        llm: {
          providers: {
            azure: {
              enabled: true,
              deployments: { claude: { enabled: true, api: "messages", deploymentName: "claude-opus" } },
            }
          }
        }
      },
      toolApprovals: { enabled: true },
    })).to.throw(/64-character hexadecimal/);

    expect(() => BackendConfigSchema.parse({
      ...base,
      toolApprovals: { enabled: false },
    })).not.to.throw();
  });

  it("keeps Azure speech-to-text opt-in and requires valid credentials when enabled", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };
    const disabled = BackendConfigSchema.parse({
      ...base,
      ai: { speech: { providers: { azure: { speechToText: { enabled: false } } } } },
    });

    expect(disabled.ai?.speech?.transcription?.maxUploadBytes).to.equal(26_214_400);
    expect(disabled.ai?.speech?.providers?.azure?.speechToText).to.deep.include({
      enabled: false,
      requestTimeoutMs: 120_000,
    });
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { speech: { providers: { azure: { speechToText: { enabled: true } } } } },
    })).to.throw("Required when Azure speech-to-text is enabled");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: {
        speech: {
          providers: {
            azure: {
              apiKey: "test-key",
              region: "East US",
              speechToText: { enabled: true },
            }
          }
        }
      },
    })).to.throw("Azure speech region must contain only lowercase letters, digits, and hyphens");

    const enabled = BackendConfigSchema.parse({
      ...base,
      ai: {
        speech: {
          providers: {
            azure: {
              apiKey: "test-key",
              region: "eastus",
              speechToText: { enabled: true, requestTimeoutMs: 45_000 },
            }
          }
        }
      },
    });

    expect(enabled.ai?.speech?.providers?.azure?.speechToText?.enabled).to.equal(true);
  });

  it("rejects unsafe speech upload and Azure transcription timeout bounds", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { speech: { transcription: { maxUploadBytes: 1_048_575 } } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { speech: { transcription: { maxUploadBytes: 262_144_001 } } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { speech: { providers: { azure: { speechToText: { requestTimeoutMs: 999 } } } } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { speech: { providers: { azure: { speechToText: { requestTimeoutMs: 600_001 } } } } },
    })).to.throw(ZodError);
  });

  it("validates embedding profiles, providers, features, and lifecycle bounds", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };
    const defaults = BackendConfigSchema.parse({ ...base, ai: { embeddings: {} } }).ai?.embeddings;

    expect(defaults?.defaultProfile).to.equal("defaultTextRetrieval");
    expect(defaults?.profiles.defaultTextRetrieval).to.deep.include({
      model: "openai/text-embedding-3-small",
      dimension: 1536,
      modality: "text",
    });

    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { providers: { google: { enabled: true } } } },
    })).to.throw("Required when the google embedding provider is enabled");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { profiles: { bad: { model: "openai/text-embedding-ada-002", dimension: 1536 } } } },
    })).to.throw("Unsupported embedding model");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { profiles: { bad: { model: "google/gemini-embedding-001", dimension: 512 } } } },
    })).to.throw("Unsupported embedding dimension");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { profiles: { bad: { model: "openai/text-embedding-3-small", dimension: 1536, modality: "image" } } } },
    })).to.throw("Unsupported embedding modality");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { features: { knowledge: "missing" } } },
    })).to.throw("unknown profile");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { requestTimeoutMs: 999 } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { generationRetentionDays: 91 } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { generationRetentionDays: -1 } },
    })).to.throw(ZodError);
    expect(BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { generationRetentionDays: 0 } },
    }).ai?.embeddings?.generationRetentionDays).to.equal(0);

    const enabled = BackendConfigSchema.parse({
      ...base,
      ai: { embeddings: { providers: { cohere: { enabled: true, apiKey: "test-key" } } } },
    });

    expect(enabled.ai?.embeddings?.providers?.cohere?.enabled).to.equal(true);
  });

  it("keeps Tavily optional but requires credentials when explicitly enabled", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };
    const disabled = BackendConfigSchema.parse({
      ...base,
      integrations: { tavily: {} },
      tools: { capabilities: { tavily: { enabled: false } } },
    });

    expect(disabled.integrations?.tavily?.requestTimeoutMs).to.equal(30_000);
    expect(() => BackendConfigSchema.parse({
      ...base,
      integrations: { tavily: { apiKey: " " } },
      tools: { capabilities: { tavily: { enabled: true } } },
    })).to.throw("Required when tools.capabilities.tavily.enabled is true");

    const enabled = BackendConfigSchema.parse({
      ...base,
      integrations: { tavily: { apiKey: "test-key", requestTimeoutMs: 15_000 } },
      tools: { capabilities: { tavily: { enabled: true } } },
    });

    expect(enabled.integrations?.tavily?.requestTimeoutMs).to.equal(15_000);
  });

  it("rejects unsafe Tavily timeout bounds", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      integrations: { tavily: { requestTimeoutMs: 999 } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      integrations: { tavily: { requestTimeoutMs: 120_001 } },
    })).to.throw(ZodError);
  });

  it("applies bounded aggregate stream-observability defaults", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      observability: { streamTracing: {} },
    });

    expect(parsed.observability?.streamTracing).to.deep.equal({
      mode: "aggregate",
      intervalMs: 1_000,
      sampleRate: 0.01,
      maxSamplesPerWindow: 64,
      maxTrackedRuns: 256,
    });
  });

  it("rejects unsafe stream-observability bounds", () => {
    expect(() => BackendConfigSchema.parse({
      observability: {
        streamTracing: {
          mode: "sampled",
          intervalMs: 10,
          sampleRate: 2,
          maxSamplesPerWindow: 0,
          maxTrackedRuns: 0,
        },
      },
    })).to.throw(ZodError);
  });

  it("preserves standalone combined-process defaults", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    });

    expect(parsed.runtime).to.deep.include({
      deploymentMode: "standalone",
      processRole: "combined",
    });
    expect(parsed.runtime.routing.provider).to.equal("local");
    expect(parsed.runtime.rateLimiting.provider).to.equal("memory");
    expect(parsed.database.migrations.mode).to.equal("auto");
  });

  it("allows verifier-only standalone workers with Redis and BullMQ", () => {
    const config = {
      database: { type: "sqlite", sqlite: { filename: "shared.db" } },
      cache: { redis: { enabled: true, url: "redis://redis:6379" } },
      queues: { defaultProvider: "bullmq", providers: { bullmq: {}, memory: {} } },
      runtime: { deploymentMode: "standalone", processRole: "worker" },
      auth: {
        jwtIssuer: AUTHORIZATION_SESSION_CONFIG.jwtIssuer,
        accessTokens: { publicKeysJson: AUTHORIZATION_SESSION_CONFIG.accessTokens.publicKeysJson },
      },
    };

    expect(BackendConfigSchema.parse(config).runtime.processRole).to.equal("worker");
    for (const database of [undefined, { type: "sqlite" }, { type: "sqlite", sqlite: { filename: ":memory:" } }]) {
      expect(BackendConfigSchema.safeParse({ ...config, database }).success).to.equal(false);
    }
    expect(BackendConfigSchema.safeParse({ ...config, queues: { ...config.queues, defaultProvider: "memory" } }).success).to.equal(false);
    expect(BackendConfigSchema.safeParse({ ...config, cache: { redis: { enabled: false } } }).success).to.equal(false);
    expect(BackendConfigSchema.safeParse({ ...config, runtime: { processRole: "combined" } }).success).to.equal(false);
  });

  it("requires a separate application migration history with room for the PostgreSQL lock suffix", () => {
    const config = (tableName: string) => ({
      database: { migrations: { application: { directory: "build/migrations", tableName } } },
    });
    expect(BackendConfigSchema.parse(config("inventory_migrations")).database.migrations.application)
      .to.deep.equal({ directory: "build/migrations", tableName: "inventory_migrations" });
    for (const reserved of ["knex_migrations", "knex_migrations_lock", "a".repeat(59)]) {
      expect(BackendConfigSchema.safeParse(config(reserved)).success).to.equal(false);
    }
  });

  it("accepts standalone filesystem storage with bounded signed delivery", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {
        enabled: true,
        provider: "filesystem",
        delivery: { signingKey: "test-signing-key-with-enough-entropy" },
        filesystem: { rootDirectory: "./data/blobs", bucketName: "private" },
      },
    });

    expect(parsed.objectStorage?.provider).to.equal("filesystem");
    expect(parsed.objectStorage?.delivery?.signedUrlTtlSeconds).to.equal(3_600);
    expect(parsed.objectStorage?.upload).to.deep.include({
      leaseDurationMs: 120_000,
      contentionWaitMs: 30_000,
      pollIntervalMs: 200,
    });
  });

  it("rejects unsafe media upload lease and polling bounds", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: { upload: { leaseDurationMs: 1_000 } },
    })).to.throw(ZodError);
    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: { upload: { pollIntervalMs: 10_000 } },
    })).to.throw(ZodError);
  });

  it("applies bounded orphan-media cleanup defaults", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      maintenance: { tasks: { media: { orphanCleanup: {} } } },
    });

    expect(parsed.maintenance?.tasks?.media?.orphanCleanup).to.deep.equal({
      enabled: true,
      gracePeriodMs: 86_400_000,
      batchSize: 100,
      maxBatchesPerRun: 5,
    });
  });

  it("rejects ACI runtime execution with process-local filesystem storage", () => {
    expect(() => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      runtimeExecutorEnabled: true,
      runtimeExecutorMode: "aci",
      runtimeExecutor: {
        aci: {
          subnetResourceId: "/subscriptions/test/resourceGroups/test/providers/Microsoft.Network/virtualNetworks/test/subnets/runtime",
          images: {
            node: "registry/node@sha256:abc",
            python: "registry/python@sha256:abc",
            ubuntu: "registry/ubuntu@sha256:abc"
          },
        },
      },
      objectStorage: {
        enabled: true,
        provider: "filesystem",
        delivery: { signingKey: "test-signing-key-with-enough-entropy" },
        filesystem: { rootDirectory: "./data/blobs", bucketName: "private" },
      },
    })).to.throw("ACI runtime execution requires shared Azure Blob Storage");
  });

  it("applies bounded one-shot runtime defaults", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    });

    expect(parsed.runtimeExecutor).to.deep.include({
      enabled: false,
      mode: "docker",
      timeoutMs: 120_000,
      maxInputBytes: 1_048_576,
      maxStdoutBytes: 1_048_576,
      maxStderrBytes: 262_144,
    });
    expect(parsed.runtimeExecutor.outputs).to.deep.equal({
      maxFiles: 20,
      maxFileBytes: 26_214_400,
      maxTotalBytes: 104_857_600,
    });
    expect(parsed.runtimeExecutor.docker).to.deep.include({
      networkMode: "none",
      memoryMb: 1024,
      cpus: 1,
      pidsLimit: 256,
      tmpfsMb: 256,
    });
  });

  it("rejects unsafe Docker runtime settings", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      runtimeExecutor: { docker: { networkMode: "host" } },
    })).to.throw("Invalid input");
    expect(() => BackendConfigSchema.parse({
      ...base,
      runtimeExecutor: { docker: { images: { node: "--privileged" } } },
    })).to.throw("OCI image reference");
    expect(() => BackendConfigSchema.parse({
      ...base,
      runtimeExecutor: { docker: { images: { python: "registry/image latest" } } },
    })).to.throw("OCI image reference");
  });

  it("requires complete protected ACI configuration when enabled", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      runtimeExecutor: { enabled: true, mode: "aci" },
    })).to.throw("protected subnet");
    expect(() => BackendConfigSchema.parse({
      ...base,
      runtimeExecutor: {
        enabled: true, mode: "aci",
        aci: {
          subnetResourceId: "/subscriptions/test/resourceGroups/test/providers/Microsoft.Network/virtualNetworks/test/subnets/runtime",
          images: { node: "node", python: "python", ubuntu: "ubuntu" },
        },
      },
    })).to.throw("compute.azure.aci.fileShare.accountKey");
    expect(() => BackendConfigSchema.parse({
      ...base,
      runtimeExecutor: {
        enabled: true,
        mode: "aci",
        aci: {
          subnetResourceId: "/subscriptions/test/resourceGroups/test/providers/Microsoft.Network/virtualNetworks/test/subnets/runtime",
        },
      },
    })).to.throw("runtimeExecutor.aci.images.node");
  });

  it("requires a signing key for filesystem storage and rejects it in distributed mode", () => {
    expect(() => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {
        enabled: true,
        provider: "filesystem",
        filesystem: { rootDirectory: "./data/blobs", bucketName: "private" },
      },
    })).to.throw("signingKey");

    expect(() => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {
        enabled: true,
        provider: "filesystem",
        delivery: { signingKey: "too-short" },
        filesystem: { rootDirectory: "./data/blobs", bucketName: "private" },
      },
    })).to.throw("at least 32 characters");

    const distributed = {
      runtime: {
        deploymentMode: "distributed",
        processRole: "api",
        routing: { provider: "redis" },
        rateLimiting: { provider: "redis" },
      },
      database: {
        type: "pg",
        migrations: { mode: "validate" },
        postgres: { host: "postgres", user: "gaia", password: "secret", database: "gaia" },
      },
      cache: { redis: { enabled: true } },
      queues: { defaultProvider: "bullmq", providers: { bullmq: {}, memory: {} } },
      userEvents: { deliveryMode: "durable" },
      maintenance: { hostMode: "dedicated-worker", lock: { enabled: true } },
      memory: { indexing: { enabled: false } },
      conversationRecall: { indexing: { enabled: false } },
      codeReview: { enabled: false },
      runs: { inMemory: { failInterruptedRunsOnStartup: { enabled: false } } },
      objectStorage: {
        enabled: true,
        provider: "filesystem",
        delivery: { signingKey: "test-signing-key-with-enough-entropy" },
        filesystem: { rootDirectory: "/data/blobs", bucketName: "private" },
      },
    };

    expect(() => BackendConfigSchema.parse(distributed)).to.throw(
      "distributed deploymentMode prohibits filesystem object storage",
    );
  });

  it("accepts a distributed API profile only with shared durable adapters", () => {
    const parsed = BackendConfigSchema.parse({
      runtime: {
        deploymentMode: "distributed",
        processRole: "api",
        routing: { provider: "redis" },
        rateLimiting: { provider: "redis" },
      },
      database: {
        type: "pg",
        migrations: { mode: "validate" },
        postgres: {
          host: "postgres",
          user: "gaia",
          password: "secret",
          database: "gaia",
        },
      },
      cache: { redis: { enabled: true, url: "redis://redis:6379" } },
      queues: {
        defaultProvider: "bullmq",
        providers: { bullmq: {}, memory: {} },
      },
      userEvents: { deliveryMode: "durable" },
      maintenance: {
        hostMode: "dedicated-worker",
        lock: { enabled: true },
      },
      ai: { embeddings: { indexing: { hostMode: "dedicated-worker" } } },
      memory: { indexing: { hostMode: "dedicated-worker" } },
      conversationRecall: {
        indexing: { hostMode: "dedicated-worker" },
      },
      codeReview: { enabled: false },
      runs: {
        inMemory: {
          failInterruptedRunsOnStartup: { enabled: false },
        },
      },
    });

    expect(parsed.runtime.deploymentMode).to.equal("distributed");
    expect(parsed.runtime.processRole).to.equal("api");
    expect(parsed.database.migrations.mode).to.equal("validate");
  });

  it("requires a runner JWT secret when workspace execution is enabled", () => {
    const result = BackendConfigSchema.safeParse({
      "workspace-executor": {
        enabled: true,
        provider: "docker",
      },
    });

    expect(result.success).to.equal(false);

    if (!result.success) {
      expect(result.error.issues.some(issue =>
        issue.path.join(".") === "workspace-executor.jwtSecret"
        && issue.message.includes("requires workspace-executor.jwtSecret"),
      )).to.equal(true);
    }
  });

  it("rejects distributed profiles that retain standalone authority", () => {
    expect(() => BackendConfigSchema.parse({
      runtime: {
        deploymentMode: "distributed",
        processRole: "combined",
      },
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      queues: {
        defaultProvider: "memory",
        providers: { bullmq: {}, memory: {} },
      },
      userEvents: { deliveryMode: "direct" },
      maintenance: { hostMode: "inline" },
      ai: { embeddings: { indexing: { hostMode: "inline" } } },
      memory: { indexing: { hostMode: "inline" } },
      conversationRecall: { indexing: { hostMode: "inline" } },
      runs: {
        inMemory: {
          failInterruptedRunsOnStartup: { enabled: true },
        },
      },
    })).to.throw(ZodError);
  });

  it("requires distributed maintenance locking and a distributed-safe runtime executor", () => {
    const distributed = {
      runtime: {
        deploymentMode: "distributed",
        processRole: "api",
        routing: { provider: "redis" },
        rateLimiting: { provider: "redis" },
      },
      database: {
        type: "pg",
        migrations: { mode: "validate" },
        postgres: {
          host: "postgres",
          port: 5432,
          user: "gaia",
          password: "secret",
          database: "gaia",
        },
      },
      cache: { redis: { enabled: true } },
      queues: {
        defaultProvider: "bullmq",
        providers: { bullmq: {}, memory: {} },
      },
      userEvents: { deliveryMode: "durable" },
      maintenance: {
        hostMode: "dedicated-worker",
        lock: { enabled: false },
      },
      ai: { embeddings: { indexing: { enabled: false } } },
      memory: { indexing: { enabled: false } },
      conversationRecall: { indexing: { enabled: false } },
      codeReview: { enabled: false },
      runs: {
        inMemory: {
          failInterruptedRunsOnStartup: { enabled: false },
        },
      },
    };

    expect(() => BackendConfigSchema.parse(distributed))
      .to.throw("maintenance.lock.enabled=true");
    expect(() => BackendConfigSchema.parse({
      ...distributed,
      maintenance: {
        hostMode: "dedicated-worker",
        lock: { enabled: true },
      },
      runtimeExecutorEnabled: true,
      runtimeExecutorMode: "docker",
    })).to.throw("runtimeExecutor.mode=aci");
    expect(BackendConfigSchema.parse({
      ...distributed,
      maintenance: {
        hostMode: "dedicated-worker",
        lock: { enabled: true },
      },
      runtimeExecutorEnabled: true,
      runtimeExecutorMode: "aci",
      runtimeExecutor: {
        aci: {
          subnetResourceId: "/subscriptions/test/resourceGroups/test/providers/Microsoft.Network/virtualNetworks/test/subnets/runtime",
          images: {
            node: "registry/node@sha256:abc",
            python: "registry/python@sha256:abc",
            ubuntu: "registry/ubuntu@sha256:abc"
          },
        },
      },
      compute: { azure: { aci: {
        subscriptionId: "test-subscription", resourceGroup: "runtime-eastus2",
        registry: { acrLoginServer: "registry", acrUsername: "runtime", acrPassword: "test-password" },
        fileShare: { accountName: "storage", accountKey: "test-key" },
      } } },
    }).runtimeExecutorMode).to.equal("aci");

    expect(() => BackendConfigSchema.parse({
      ...distributed,
      maintenance: {
        hostMode: "dedicated-worker",
        lock: { enabled: true },
      },
      "workspace-executor": {
        enabled: true,
        provider: "docker",
        jwtSecret: "test-workspace-runner-secret",
      },
    })).to.throw("a durable enrolled-machine default");

    const retiredWorkspace = BackendConfigSchema.safeParse({
      ...distributed,
      maintenance: {
        hostMode: "dedicated-worker",
        lock: { enabled: true },
      },
      "workspace-executor": {
        enabled: true,
        provider: "aci",
        jwtSecret: "test-workspace-runner-secret",
      },
    });
    expect(retiredWorkspace.error?.issues.map(issue => issue.path)).to.deep.include(["workspace-executor", "provider"]);

    const machine = {
      architecture: 'linux/amd64', supervisorImage: 'sha256:' + 'a'.repeat(64),
      workloadImage: 'sha256:' + 'b'.repeat(64), cpuMillis: 1000, memoryBytes: 2 ** 30,
    };
    const remote = {
      ...distributed,
      maintenance: { hostMode: 'dedicated-worker', lock: { enabled: true } },
      'workspace-executor': { enabled: true, provider: 'docker', durable: { enabled: true },
        jwtSecret: 'test-workspace-runner-secret', callbackHttpUrl: 'https://qa.example/api/v1', callbackWebSocketUrl: 'wss://qa.example/runner' },
      'workspace-machines': { enabled: true, authorityKey: Buffer.alloc(32, 3).toString('base64'),
        audience: 'wss://qa.example/workspace-machines/connect' },
      'workspace-execution': { defaultProfile: 'azure', profiles: { azure: { provider: 'docker', machine } } },
    };
    expect(BackendConfigSchema.parse(remote)['workspace-execution']?.defaultProfile).to.equal('azure');
    expect(BackendConfigSchema.safeParse({ ...remote, 'workspace-machines': { enabled: false } }).success).to.equal(false);
    expect(BackendConfigSchema.safeParse({ ...remote, 'workspace-executor': {
      ...remote['workspace-executor'], durable: { enabled: false },
    } }).success).to.equal(false);
    expect(BackendConfigSchema.safeParse({ ...remote, 'workspace-execution': {
      ...remote['workspace-execution'], profiles: { ...remote['workspace-execution'].profiles, local: { provider: 'docker' } },
    } }).success).to.equal(false);
  });

  it("accepts bounded local-provider settings and rejects non-root URLs", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
    } as const;
    const parsed = BackendConfigSchema.parse({
      ...base,
      ai: {
        llm: {
          providers: {
            ollama: {
              enabled: true,
              baseUrl: "http://localhost:11434",
              defaultContextLength: 4096,
              requestTimeoutMs: 120_000,
              maximumRetries: 1,
            },
            lmstudio: {
              enabled: true,
              baseUrl: "https://local.example",
              apiToken: "token",
              defaultContextLength: 8192,
              requestTimeoutMs: 120_000,
              maximumRetries: 1,
            },
          },
        },
      },
    });

    expect(
      parsed.ai?.llm?.providers?.ollama?.defaultContextLength,
    ).to.equal(4096);
    expect(parsed.ai?.llm?.providers?.lmstudio?.apiToken).to.equal("token");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: {
        llm: {
          providers: {
            ollama: { baseUrl: "http://localhost:11434/api" },
          },
        },
      },
    })).to.throw("HTTP(S) root URL");
    expect(() => BackendConfigSchema.parse({
      ...base,
      ai: {
        llm: {
          providers: {
            lmstudio: {
              baseUrl: "http://user:password@localhost:1234",
              requestTimeoutMs: 600_001,
            },
          },
        },
      },
    })).to.throw(ZodError);
  });

  it("validates Ollama Cloud independently of the self-hosted server and token", () => {
    const config = (cloud: Record<string, unknown>) => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      ai: { llm: { providers: {
        ollama: { enabled: true, authToken: "local-token" },
        "ollama-cloud": cloud,
      } } },
    });

    expect(config({ enabled: false }).ai?.llm?.providers?.["ollama-cloud"]?.apiKey).to.equal("");
    expect(() => config({ enabled: true, apiKey: "  " })).to.throw("An API key is required");
    expect(() => config({ enabled: true, apiKey: "cloud-key", baseUrl: "https://other.test" })).to.throw(ZodError);
    const providers = config({ enabled: true, apiKey: "cloud-key" }).ai?.llm?.providers;
    expect(providers?.ollama?.defaultContextLength).to.equal(4096);
    expect(providers?.["ollama-cloud"]?.defaultContextLength).to.equal(32_768);
  });

  it("requires a key for Silk Compute and validates its HTTPS endpoint", () => {
    const config = (silkcompute: Record<string, unknown>) => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      ai: { llm: { providers: { silkcompute } } },
    }).ai?.llm?.providers?.silkcompute;
    expect(config({ enabled: false })?.apiUrl).to.equal("https://api.silkcompute.com");
    expect(() => config({ enabled: true, apiKey: " " })).to.throw("An API key is required");
    expect(config({ enabled: true, apiKey: " sample " })?.apiKey).to.equal("sample");
    for (const apiUrl of ["http://insecure.test", "https://a:b@example.org", "https://example.org/?key=test", "bad"]) {
      expect(() => config({ enabled: false, apiUrl })).to.throw(ZodError);
    }
  });

  it("requires a Z.ai key when enabled and validates the API base URL and retry limits", () => {
    const config = (zai: Record<string, unknown>) => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      ai: { llm: { providers: { zai } } },
    }).ai?.llm?.providers?.zai;
    expect(config({ enabled: false })).to.deep.equal({
      enabled: false, apiKey: "", apiUrl: "https://api.z.ai/api/paas/v4", maximumRetries: 1, requestTimeoutMs: 180_000,
    });
    expect(() => config({ enabled: true, apiKey: " " })).to.throw("An API key is required");
    expect(config({ enabled: true, apiKey: " my-key " })?.apiKey).to.equal("my-key");
    for (const apiUrl of ["http://insecure.test", "https://a:b@example.org", "https://example.org/?key=test", "bad"]) {
      expect(() => config({ enabled: false, apiUrl })).to.throw(ZodError);
    }
    expect(() => config({ maximumRetries: 4 })).to.throw(ZodError);
    expect(() => config({ requestTimeoutMs: 0 })).to.throw(ZodError);
  });

  it("requires a workspace key only when OpenCode is enabled and bounds provider settings", () => {
    const config = (opencode: Record<string, unknown>) => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      ai: { llm: { providers: { opencode } } },
    }).ai?.llm?.providers?.opencode;

    expect(config({ enabled: false })).to.deep.equal({
      enabled: false, apiKey: "", maximumRetries: 1, requestTimeoutMs: 120_000,
    });
    expect(() => config({ enabled: true, apiKey: " " })).to.throw("An API key is required");
    expect(config({ enabled: true, apiKey: " workspace-key " })?.apiKey).to.equal("workspace-key");
    expect(() => config({ baseUrl: "https://other.test" })).to.throw(ZodError);
    expect(() => config({ maximumRetries: 4 })).to.throw(ZodError);
    expect(() => config({ requestTimeoutMs: 0 })).to.throw(ZodError);
  });

  it("accepts explicit run orchestration control settings", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: true,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      queues: {
        defaultProvider: "bullmq",
        providers: {
          bullmq: {},
          memory: {},
        },
        registry: {
          runs: {
            enabled: true,
            leaseDurationMs: 60_000,
            recovery: {
              enabled: true,
              intervalMs: 30_000,
              batchSize: 100,
            },
            intake: {
              maxInteractiveQueueDepthBeforeDefer: 250,
              maxInteractiveActiveCountBeforeDefer: 40,
              maxOldestQueuedAgeMsBeforeDefer: 30_000,
            },
            execution: {
              maxDurationMs: 86_400_000,
            },
            scheduling: {
              interactive: {
                queueName: "run-jobs",
                concurrency: 10,
                priority: 1,
                bullmq: {
                  prefix: "bull:{run-jobs}",
                },
              },
              recovery: {
                enabled: true,
                queueName: "run-jobs-recovery",
                concurrency: 2,
                priority: 100,
                bullmq: {
                  prefix: "bull:{run-jobs-recovery}",
                },
                aging: {
                  enabled: true,
                  intervalMs: 30_000,
                  maxBoost: 25,
                },
              },
            },
          },
        },
      },
    });

    expect(parsed.queues?.registry?.runs?.leaseDurationMs).to.equal(60_000);
    expect(parsed.queues?.registry?.runs?.recovery?.batchSize).to.equal(100);
    expect(parsed.queues?.registry?.runs?.execution?.maxDurationMs).to.equal(86_400_000);
    expect(parsed.queues?.registry?.runs?.scheduling?.recovery?.aging?.maxBoost).to.equal(25);
  });

  it("allows run execution maxDurationMs to be omitted for unbounded execution", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      queues: {
        defaultProvider: "memory",
        providers: {
          bullmq: {},
          memory: {},
        },
        registry: {
          runs: {
            execution: {},
          },
        },
      },
    });

    expect(parsed.queues?.registry?.runs?.execution?.maxDurationMs).to.be.undefined;
  });

  it("accepts explicit maintenance retention settings", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: true,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      maintenance: {
        enabled: true,
        runOnStartup: true,
        intervalMs: 3_600_000,
        lock: {
          enabled: true,
          ttlMs: 1_800_000,
          keyPrefix: "gaia:maintenance:lock",
        },
        tasks: {
          runs: {
            retention: {
              enabled: true,
              batchSize: 500,
              maxBatchesPerRun: 10,
              leasesMaxAgeMs: 86_400_000,
              snapshotsMaxAgeMs: 604_800_000,
              eventsMaxAgeMs: 2_592_000_000,
            },
          },
        },
      },
    });

    expect(parsed.maintenance?.intervalMs).to.equal(3_600_000);
    expect(parsed.maintenance?.hostMode).to.equal('inline');
    expect(parsed.maintenance?.lock?.ttlMs).to.equal(1_800_000);
    expect(parsed.maintenance?.tasks?.runs?.retention?.eventsMaxAgeMs).to.equal(
      2_592_000_000,
    );
    expect(parsed.maintenance?.tasks?.runs?.retention?.runsMaxAgeMs).to.be.undefined;
  });

  it("accepts connected-device event retention and payload settings", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      connectedDevices: {
        liveness: {
          heartbeatIntervalMs: 20_000,
          sweepIntervalMs: 30_000,
          offlineGraceMs: 45_000,
        },
        events: {
          maxPayloadBytes: 32_768,
        },
      },
      maintenance: {
        tasks: {
          connectedDevices: {
            eventRetention: {
              enabled: true,
              batchSize: 250,
              maxBatchesPerRun: 4,
              eventsMaxAgeMs: 1_209_600_000,
              maxEventsPerDevice: 5_000,
            },
          },
        },
      },
    });

    expect(parsed.connectedDevices?.liveness?.heartbeatIntervalMs).to.equal(20_000);
    expect(parsed.connectedDevices?.liveness?.sweepIntervalMs).to.equal(30_000);
    expect(parsed.connectedDevices?.liveness?.offlineGraceMs).to.equal(45_000);
    expect(parsed.connectedDevices?.events?.maxPayloadBytes).to.equal(32_768);
    expect(parsed.maintenance?.tasks?.connectedDevices?.eventRetention?.batchSize).to.equal(250);
    expect(parsed.maintenance?.tasks?.connectedDevices?.eventRetention?.maxBatchesPerRun).to.equal(4);
    expect(parsed.maintenance?.tasks?.connectedDevices?.eventRetention?.eventsMaxAgeMs).to.equal(1_209_600_000);
    expect(parsed.maintenance?.tasks?.connectedDevices?.eventRetention?.maxEventsPerDevice).to.equal(5_000);
  });

  it("accepts scheduled task worker and retention settings", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      scheduledTasks: {
        enabled: true,
        pollIntervalMs: 10_000,
        maxTasksPerPoll: 25,
        leaseDurationMs: 120_000,
      },
      maintenance: {
        tasks: {
          scheduledTasks: {
            retention: {
              enabled: true,
              batchSize: 200,
              maxBatchesPerRun: 8,
              leasesMaxAgeMs: 86_400_000,
              executionsMaxAgeMs: 604_800_000,
              deliveryAttemptsMaxAgeMs: 604_800_000,
            },
          },
        },
      },
    });

    expect(parsed.scheduledTasks?.pollIntervalMs).to.equal(10_000);
    expect(parsed.scheduledTasks?.maxTasksPerPoll).to.equal(25);
    expect(parsed.maintenance?.tasks?.scheduledTasks?.retention?.batchSize).to.equal(200);
    expect(parsed.maintenance?.tasks?.scheduledTasks?.retention?.deliveryAttemptsMaxAgeMs).to.equal(604_800_000);
  });

  it("applies defaults for self-service verification and account-recovery hardening", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        assurance: {},
        totp: {},
        selfServiceVerification: {},
        accountRecovery: {},
        turnstile: {},
        webauthn: {
          authenticatorPolicy: {},
          metadata: {},
        },
        clients: {
          web: {},
          mobile: {},
          desktop: {},
        },
      },
      maintenance: {
        hostMode: 'dedicated-worker',
        tasks: {
          auth: {
            passkeyMetadataSync: {},
          },
        },
      },
    });

    expect(parsed.auth?.assurance?.enabled).to.equal(false);
    expect(parsed.auth?.assurance?.recentAuthMaxAgeMinutes).to.equal(15);
    expect(parsed.auth?.assurance?.actions?.accountDeletion?.requiredLevel).to.equal('elevated');
    expect(parsed.auth?.assurance?.actions?.accountDeletion?.allowTotp).to.equal(false);
    expect(parsed.auth?.assurance?.actions?.passwordChange?.requiredLevel).to.equal('elevated');
    expect(parsed.auth?.assurance?.actions?.passwordChange?.allowTotp).to.equal(false);
    expect(parsed.auth?.assurance?.actions?.adminRoleChange?.requiredLevel).to.equal('phishing_resistant');
    expect(parsed.auth?.assurance?.actions?.adminCredentialManagement?.requiredLevel).to.equal('phishing_resistant');
    expect(parsed.auth?.assurance?.actions?.adminUserDeletion?.requiredLevel).to.equal('phishing_resistant');
    expect(parsed.auth?.assurance?.actions?.adminAllowlistWrite?.requiredLevel).to.equal('phishing_resistant');
    expect(parsed.auth?.totp?.enabled).to.equal(false);
    expect(parsed.auth?.totp?.allowForLogin).to.equal(true);
    expect(parsed.auth?.totp?.allowForStepUp).to.equal(true);
    expect(parsed.auth?.totp?.maxFailedAttempts).to.equal(5);
    expect(parsed.auth?.totp?.lockoutWindowMinutes).to.equal(10);
    expect(parsed.auth?.selfServiceVerification?.challengeTtlMinutes).to.equal(10);
    expect(parsed.auth?.selfServiceVerification?.tokenTtlMinutes).to.equal(10);
    expect(parsed.auth?.accountRecovery?.recoverRateLimitWindowMinutes).to.equal(15);
    expect(parsed.auth?.accountRecovery?.recoverRateLimitMaxRequests).to.equal(10);
    expect(parsed.auth?.accountRecovery?.issueRateLimitWindowMinutes).to.equal(60);
    expect(parsed.auth?.accountRecovery?.issueRateLimitMaxRequests).to.equal(5);
    expect(parsed.auth?.accountRecovery?.resendCooldownMinutes).to.equal(15);
    expect(parsed.auth?.accountRecovery?.suspiciousFailuresWindowMinutes).to.equal(30);
    expect(parsed.auth?.accountRecovery?.suspiciousFailuresThreshold).to.equal(3);
    expect(parsed.auth?.accountRecovery?.suspiciousAlertCooldownMinutes).to.equal(240);
    expect(parsed.auth?.turnstile?.enabled).to.equal(false);
    expect(parsed.auth?.turnstile?.verifyRemoteIp).to.equal(true);
    expect(parsed.auth?.turnstile?.timeoutMs).to.equal(5000);
    expect(parsed.auth?.turnstile?.abuseWindowMinutes).to.equal(30);
    expect(parsed.auth?.turnstile?.forgotPasswordMaxRequestsBeforeChallenge).to.equal(3);
    expect(parsed.auth?.turnstile?.recoveryResendMaxRequestsBeforeChallenge).to.equal(3);
    expect(parsed.auth?.webauthn?.enabled).to.equal(false);
    expect(parsed.auth?.webauthn?.rpName).to.equal('GAIA Framework');
    expect(parsed.auth?.webauthn?.challengeTtlMinutes).to.equal(5);
    expect(parsed.auth?.webauthn?.authenticatorPolicy?.mode).to.equal('all');
    expect(parsed.auth?.webauthn?.authenticatorPolicy?.allowedAaguids).to.deep.equal([]);
    expect(parsed.auth?.webauthn?.metadata?.enabled).to.equal(true);
    expect(parsed.auth?.webauthn?.metadata?.locale).to.equal('en-US');
    expect(parsed.auth?.webauthn?.metadata?.mdsUrl).to.equal('https://mds3.fidoalliance.org/');
    expect(parsed.auth?.webauthn?.metadata?.convenienceUrl).to.equal('https://c-mds.fidoalliance.org/');
    expect(parsed.auth?.clients?.web?.enabled).to.equal(true);
    expect(parsed.auth?.clients?.desktop?.systemBrowserOnly).to.equal(true);
    expect(parsed.maintenance?.hostMode).to.equal('dedicated-worker');
    expect(parsed.maintenance?.tasks?.auth?.passkeyMetadataSync?.enabled).to.equal(true);
  });

  it("parses assurance API-key allowlists from env-style strings", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        assurance: {
          actions: {
            accountDeletion: {
              apiKeyAllowedPrincipalClasses: "admin_user,service_account",
              apiKeyAllowedRoles: "admin,owner",
            },
          },
        },
      },
    });

    expect(parsed.auth?.assurance?.actions?.accountDeletion?.apiKeyAllowedPrincipalClasses).to.deep.equal([
      "admin_user",
      "service_account",
    ]);
    expect(parsed.auth?.assurance?.actions?.accountDeletion?.apiKeyAllowedRoles).to.deep.equal([
      "admin",
      "owner",
    ]);
  });

  it("requires HTTP callbacks and coherent Workspace artifact quotas", () => {
    const invalidCallback = BackendConfigSchema.safeParse({
      "workspace-executor": { callbackHttpUrl: "ftp://executor.example/api/v1" },
    });

    expect(invalidCallback.success).to.equal(false);

    const invalidQuota = BackendConfigSchema.safeParse({
      "workspace-executor": {
        artifacts: { maxFileBytes: 200, maxTotalBytes: 100 },
      },
    });

    expect(invalidQuota.success).to.equal(false);

    if (!invalidQuota.success) {
      expect(invalidQuota.error.issues.some(issue =>
        issue.path.join('.') === 'workspace-executor.artifacts.maxTotalBytes',
      )).to.equal(true);
    }
  });

  it("coerces Workspace executor numeric environment values", () => {
    const parsed = BackendConfigSchema.parse({
      "workspace-executor": {
        tokenGraceSeconds: "300",
        artifacts: {
          maxFiles: "20",
          maxFileBytes: "104857600",
          maxTotalBytes: "262144000",
          uploadTimeoutMs: "120000",
          stagingRetentionMs: "86400000",
        },
      },
    });

    expect(parsed["workspace-executor"]?.tokenGraceSeconds).to.equal(300);
    expect(parsed["workspace-executor"]?.artifacts.maxFiles).to.equal(20);
    expect(parsed["workspace-executor"]?.artifacts.maxFileBytes).to.equal(104_857_600);
    expect(parsed["workspace-executor"]?.artifacts.maxTotalBytes).to.equal(262_144_000);
    expect(parsed["workspace-executor"]?.artifacts.uploadTimeoutMs).to.equal(120_000);
    expect(parsed["workspace-executor"]?.artifacts.stagingRetentionMs).to.equal(86_400_000);
  });

  it("restricts Admin credential management to elevated or phishing-resistant bearer assurance", () => {
    const createConfig = (adminCredentialManagement: Record<string, unknown>) => ({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false, url: "redis://localhost:6379", mode: "standalone" } },
      auth: { ...AUTHORIZATION_SESSION_CONFIG, assurance: { actions: { adminCredentialManagement } } },
    });

    expect(() => BackendConfigSchema.parse(createConfig({ requiredLevel: "baseline" })))
      .to.throw(/elevated|phishing_resistant/);
    expect(() => BackendConfigSchema.parse(createConfig({ requiredLevel: "elevated", allowApiKey: true })))
      .to.throw(/allowApiKey/);

    const legacyConfig = createConfig({ requiredLevel: "elevated" });

    (legacyConfig.auth.assurance.actions as Record<string, unknown>).adminApiKeyCreation = {
      requiredLevel: "phishing_resistant",
    };
    expect(() => BackendConfigSchema.parse(legacyConfig)).to.throw(/adminCredentialManagement/);

    const parsed = BackendConfigSchema.parse(createConfig({
      requiredLevel: "elevated",
      allowTotp: false,
    }));

    expect(parsed.auth?.assurance?.actions?.adminCredentialManagement).to.deep.equal({
      requiredLevel: "elevated",
      allowTotp: false,
    });
  });

  it("requires Turnstile keys when Turnstile is enabled", () => {
    expect(() => BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      auth: {
        turnstile: {
          enabled: true,
        },
      },
    })).to.throw(ZodError);
  });

  it('requires an explicit TOTP secret encryption key when TOTP is enabled', () => {
    expect(() => BackendConfigSchema.parse({
      database: {
        type: 'sqlite',
        sqlite: {
          filename: ':memory:',
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: 'redis://localhost:6379',
          mode: 'standalone',
        },
      },
      auth: {
        totp: {
          enabled: true,
          secretEncryptionKey: '',
        },
      },
    })).to.throw('Required when auth.totp.enabled is true');
  });

  it("requires WebAuthn rpId when WebAuthn is enabled", () => {
    expect(() => BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        webauthn: {
          enabled: true,
          origins: ['https://app.gaia.local'],
        },
      },
    })).to.throw(ZodError);
  });

  it("accepts multi-client WebAuthn config", () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: "sqlite",
        sqlite: {
          filename: ":memory:",
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: "redis://localhost:6379",
          mode: "standalone",
        },
      },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        webauthn: {
          enabled: true,
          rpId: 'gaia.local',
          origins: ['https://app.gaia.local'],
        },
        clients: {
          web: {
            allowedOrigins: ['https://app.gaia.local'],
            passkeyStepUpEnabled: true,
          },
          mobile: {
            enabled: true,
            ios: {
              bundleIds: ['com.gaia.ios'],
              redirectUris: ['https://app.gaia.local/oauth/native/ios/callback'],
            },
            android: {
              packageNames: ['com.gaiaframework.gaia'],
              redirectUris: ['https://app.gaia.local/oauth/native/android/callback'],
              certificateSha256Fingerprints: [
                '4E:29:B0:30:49:E8:A4:A6:80:1B:11:DA:20:B4:4C:96:13:D7:59:2D:88:71:AD:B0:27:E9:83:73:F3:D6:73:88',
              ],
            },
          },
          desktop: {
            enabled: true,
            appIds: ['gaia-desktop'],
          },
        },
      },
    });

    expect(parsed.auth?.webauthn?.rpId).to.equal('gaia.local');
    expect(parsed.auth?.clients?.mobile?.ios?.bundleIds).to.deep.equal(['com.gaia.ios']);
    expect(parsed.auth?.clients?.mobile?.ios?.redirectUris).to.deep.equal([
      'https://app.gaia.local/oauth/native/ios/callback',
    ]);
    expect(parsed.auth?.clients?.mobile?.android?.packageNames).to.deep.equal(['com.gaiaframework.gaia']);
    expect(parsed.auth?.clients?.mobile?.android?.redirectUris).to.deep.equal([
      'https://app.gaia.local/oauth/native/android/callback',
    ]);
    expect(parsed.auth?.clients?.desktop?.appIds).to.deep.equal(['gaia-desktop']);
  });

  it("defaults disabled object storage to the standalone filesystem provider", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {},
    });

    expect(parsed.objectStorage?.provider).to.equal("filesystem");
  });

  it("accepts credential-free Azurite development storage", () => {
    const parsed = BackendConfigSchema.parse({
      nodeEnv: "development",
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {
        enabled: true,
        provider: "azure",
        azure: {
          mode: "azurite",
          container: "private",
          azurite: {
            blobEndpoint: "http://azurite:10000/devstoreaccount1",
            publicBlobEndpoint: "http://localhost:10000/devstoreaccount1",
          },
        },
      },
    });

    expect(parsed.objectStorage?.azure?.mode).to.equal("azurite");
  });

  it("requires one unambiguous cloud Azure credential source", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {
        enabled: true,
        provider: "azure" as const,
        azure: { mode: "cloud" as const, container: "private" },
      },
    };

    expect(() => BackendConfigSchema.parse(base)).to.throw("provide either connectionString");
    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: {
        ...base.objectStorage,
        azure: {
          ...base.objectStorage.azure,
          connectionString: "DefaultEndpointsProtocol=https;AccountName=test;AccountKey=secret",
          accountName: "test",
          accountKey: "secret",
        },
      },
    })).to.throw("not both");
    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: {
        ...base.objectStorage,
        azure: {
          ...base.objectStorage.azure,
          connectionString: "DefaultEndpointsProtocol=https;AccountName=test;AccountKey=secret",
        },
      },
    })).not.to.throw();
    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: {
        ...base.objectStorage,
        azure: {
          ...base.objectStorage.azure,
          accountName: "test",
          accountKey: "secret",
        },
      },
    })).not.to.throw();
    expect(() => BackendConfigSchema.parse({
      ...base,
      objectStorage: {
        ...base.objectStorage,
        azure: {
          ...base.objectStorage.azure,
          connectionString: "DefaultEndpointsProtocol=http;AccountName=test;AccountKey=secret",
        },
      },
    })).to.throw("must use HTTPS");
  });

  it("rejects Azurite in production and cloud credentials in Azurite mode", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
      objectStorage: {
        enabled: true,
        provider: "azure" as const,
        azure: { mode: "azurite" as const, container: "private" },
      },
    };

    expect(() => BackendConfigSchema.parse({ ...base, nodeEnv: "production" })).to.throw(
      "development-only",
    );
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      objectStorage: {
        ...base.objectStorage,
        azure: { ...base.objectStorage.azure, accountName: "unexpected" },
      },
    })).to.throw("development identity");
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      objectStorage: {
        ...base.objectStorage,
        azure: {
          ...base.objectStorage.azure,
          azurite: {
            blobEndpoint: "http://azurite:10000/devstoreaccount1",
            publicBlobEndpoint: "http://localhost:10000/another-account",
          },
        },
      },
    })).to.throw("same /devstoreaccount1 path");
    expect(() => BackendConfigSchema.parse({
      ...base,
      nodeEnv: "development",
      objectStorage: {
        ...base.objectStorage,
        azure: {
          ...base.objectStorage.azure,
          azurite: {
            blobEndpoint: "ftp://azurite:10000/devstoreaccount1",
            publicBlobEndpoint: "http://localhost:10000/devstoreaccount1",
          },
        },
      },
    })).to.throw("must use HTTP(S)");
  });

  it('rejects unsafe iOS OAuth redirect configuration', () => {
    expect(() => BackendConfigSchema.parse({
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false, url: 'redis://localhost:6379', mode: 'standalone' } },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        clients: {
          mobile: {
            enabled: true,
            ios: { redirectUris: ['http://app.gaia.local/oauth/native/ios/callback'] },
          },
        },
      },
    })).to.throw('Must be an HTTPS iOS callback URL');
  });

  it('keeps local HTTP usable until a native platform is enabled', () => {
    const parse = (clients: unknown) => BackendConfigSchema.parse({
      apiBaseUrl: 'http://localhost:3001',
      frontendBaseUrl: 'http://localhost:3000',
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      auth: { ...AUTHORIZATION_SESSION_CONFIG, clients },
    });

    expect(() => parse({ mobile: {}, desktop: {} })).not.to.throw();
    for (const enabledNativeApps of [undefined, '', []]) {
      expect(parse({ enabledNativeApps }).auth?.clients?.enabledNativeApps).to.deep.equal([]);
    }
    expect(() => parse({ enabledNativeApps: ['winui'] })).to.throw(ZodError);
    for (const clients of [
      { enabledNativeApps: ['ios'] },
      { enabledNativeApps: ['android'], mobile: { android: { redirectUris: ['https://app.example.org/oauth/native/android/callback'] } } },
      { enabledNativeApps: ['windows'] },
    ]) {
      expect(() => parse(clients)).to.throw('Native app discovery requires a canonical HTTPS origin');
    }
  });

  it('reads the explicit platform list and nested callback settings', () => {
    const callback = 'https://app.example.org/oauth/native/android/callback';
    const config = BackendConfigSchema.parse({
      apiBaseUrl: 'https://api.example.org',
      frontendBaseUrl: 'https://chat.example.org',
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        clients: {
          enabledNativeApps: 'ios,android,windows',
          mobile: { android: { redirectUris: [callback] } },
        },
      },
    });

    expect(config.auth?.clients?.enabledNativeApps).to.deep.equal(['ios', 'android', 'windows']);
    expect(config.auth?.clients?.mobile?.android.redirectUris).to.deep.equal([callback]);
  });

  it('reports each retired YAML setting with its path and replacement even with an explicit empty list', () => {
    const result = BackendConfigSchema.safeParse({
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        clients: {
          enabledNativeApps: [],
          mobile: {
            iosBundleIds: [],
            iosRedirectUris: [],
            androidPackageNames: [],
            androidRedirectUris: [],
            androidCertificateSha256Fingerprints: [],
            appleAppCallbacksEnabled: false,
            androidDiscoveryEnabled: true,
            winuiDiscoveryEnabled: false,
            ios: { selfHostedSignInEnabled: false },
            android: { selfHostedSignInEnabled: true },
          },
          desktop: { winui: { selfHostedSignInEnabled: false } },
        },
      },
    });

    if (result.success) throw new Error('Expected retired settings to fail validation');
    const issues = new Map(result.error.issues.map(issue => [issue.path.join('.'), issue.message]));
    for (const [key, replacement] of [
      ['mobile.iosBundleIds', 'mobile.ios.bundleIds'],
      ['mobile.iosRedirectUris', 'mobile.ios.redirectUris'],
      ['mobile.androidPackageNames', 'mobile.android.packageNames'],
      ['mobile.androidRedirectUris', 'mobile.android.redirectUris'],
      ['mobile.androidCertificateSha256Fingerprints', 'mobile.android.certificateSha256Fingerprints'],
      ['mobile.appleAppCallbacksEnabled', 'enabledNativeApps'],
      ['mobile.androidDiscoveryEnabled', 'enabledNativeApps'],
      ['mobile.winuiDiscoveryEnabled', 'enabledNativeApps'],
      ['mobile.ios.selfHostedSignInEnabled', 'enabledNativeApps'],
      ['mobile.android.selfHostedSignInEnabled', 'enabledNativeApps'],
      ['desktop.winui.selfHostedSignInEnabled', 'enabledNativeApps'],
    ]) {
      expect(issues.get(`auth.clients.${key}`)).to.include(`auth.clients.${replacement}`);
    }
  });

  it('requires an explicit app return when enabling Android discovery', () => {
    const parse = (enabled: boolean, callbacks?: string[]) => BackendConfigSchema.parse({
      apiBaseUrl: 'https://api.example.test',
      frontendBaseUrl: 'https://web.example.test',
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false, url: 'redis://localhost:6379', mode: 'standalone' } },
      auth: { ...AUTHORIZATION_SESSION_CONFIG, clients: { enabledNativeApps: enabled ? ['android'] : [], mobile: { android: { redirectUris: callbacks } } } },
    });
    const placeholder = 'https://app.example.test/oauth/native/android/callback';
    const callback = 'https://connect.example.test/oauth/native/android/callback';
    for (const callbacks of [undefined, [], [placeholder], [callback, placeholder]]) {
      expect(() => parse(true, callbacks)).to.throw('Android discovery requires explicit callback URLs');
    }
    expect(parse(false).auth?.clients?.mobile?.android?.redirectUris).to.deep.equal([placeholder]);
    expect(parse(true, [callback]).auth?.clients?.mobile?.android?.redirectUris).to.deep.equal([callback]);
  });

  it('rejects unsafe Android app identity configuration', () => {
    const base = {
      database: { type: 'sqlite' as const, sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false, url: 'redis://localhost:6379', mode: 'standalone' } },
      auth: { ...AUTHORIZATION_SESSION_CONFIG },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...base.auth, clients: {
          mobile: {
            android: { packageNames: ['not-a-package'] },
          }
        }
      },
    })).to.throw('fully qualified Android package name');

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...base.auth,
        clients: {
          mobile: {
            android: { redirectUris: ['http://localhost/oauth/native/android/callback'] },
          }
        }
      },
    })).to.throw('Must be an HTTPS Android callback URL');

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...base.auth,
        clients: {
          mobile: {
            android: { certificateSha256Fingerprints: ['not-a-fingerprint'] },
          }
        }
      },
    })).to.throw('colon-delimited SHA-256 certificate fingerprint');
  });

  it('accepts explicit notification push provider settings', () => {
    const parsed = BackendConfigSchema.parse({
      database: {
        type: 'sqlite',
        sqlite: {
          filename: ':memory:',
        },
      },
      cache: {
        redis: {
          enabled: false,
          url: 'redis://localhost:6379',
          mode: 'standalone',
        },
      },
      notifications: {
        push: {
          webPush: {
            enabled: true,
            publicKey: 'public-key',
            privateKey: 'private-key',
            subject: 'mailto:ops@example.com',
          },
          apns: {
            enabled: true,
            teamId: 'TEAM123',
            keyId: 'KEY123',
            bundleId: 'com.gaia.ios',
            privateKey: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
          },
          windows: {
            enabled: true,
            tenantId: 'tenant-123',
            clientId: 'client-123',
            clientSecret: 'secret-123',
            defaultNotificationType: 'toast',
            ttlSeconds: 120,
          },
          fcm: {
            enabled: true,
            projectId: 'gaia-framework-development',
            credentialMode: 'application_default',
            serviceAccountEmail: 'gaia-fcm-sender@gaia-framework-development.iam.gserviceaccount.com',
          },
        },
      },
    });

    expect(parsed.notifications?.push?.webPush?.enabled).to.equal(true);
    expect(parsed.notifications?.push?.webPush?.serviceWorkerPath).to.equal('/push-sw.js');
    expect(parsed.notifications?.push?.apns?.bundleId).to.equal('com.gaia.ios');
    expect(parsed.notifications?.push?.windows?.clientId).to.equal('client-123');
    expect(parsed.notifications?.push?.windows?.defaultNotificationType).to.equal('toast');
    expect(parsed.notifications?.push?.fcm?.enabled).to.equal(true);
    expect(parsed.notifications?.push?.fcm?.maxAttempts).to.equal(4);
  });

  it('requires complete keyless Azure federation when FCM uses workload identity', () => {
    const base = {
      database: { type: 'sqlite' as const, sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false, url: 'redis://localhost:6379', mode: 'standalone' } },
      notifications: {
        push: {
          fcm: {
            enabled: true,
            projectId: 'gaia-framework-production',
            credentialMode: 'azure_workload_identity' as const,
            serviceAccountEmail: 'gaia-fcm-sender@gaia-framework-production.iam.gserviceaccount.com',
          }
        }
      },
    };

    expect(() => BackendConfigSchema.parse(base)).to.throw('Required for Azure Workload Identity Federation');
    expect(() => BackendConfigSchema.parse({
      ...base,
      notifications: {
        push: {
          fcm: {
            ...base.notifications.push.fcm,
            workloadIdentityProviderAudience: '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/gaia-azure/providers/entra',
            azureManagedIdentityAudience: 'api://gaia-fcm-federation',
          }
        }
      },
    })).not.to.throw();
  });

  it("accepts bounded conversation recap settings and rejects excessive selection limits", () => {
    const base = {
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false, url: "redis://localhost:6379", mode: "standalone" } },
    } as const;
    const parsed = BackendConfigSchema.parse({
      ...base,
      conversationRecall: {
        recap: {
          enabled: true,
          model: "openai/gpt-5.6-terra",
          maximumConversations: 10,
          maximumInputTokens: 24_000,
          maximumOutputTokens: 4_000,
          maximumSerializedResultTokens: 6_000,
          requestTimeoutMs: 60_000,
        },
      },
    });

    expect(parsed.conversationRecall?.recap).to.deep.include({
      enabled: true,
      model: "openai/gpt-5.6-terra",
      maximumConversations: 10,
    });
    expect(() => BackendConfigSchema.parse({
      ...base,
      conversationRecall: { recap: { maximumConversations: 11 } },
    })).to.throw(ZodError);
  });

  it("reserves enough output budget for reasoning-backed code-review JSON", () => {
    const parsed = BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false, url: "redis://localhost:6379", mode: "standalone" } },
      codeReview: { enabled: true },
    });

    expect(parsed.codeReview?.worker?.leaseDurationMs).to.equal(120_000);
    expect(parsed.codeReview?.defaults?.mode).to.equal("advisory");
    expect(parsed.codeReview?.limits?.maximumAgentOutputTokens).to.equal(16_384);
    expect(parsed.codeReview?.publication?.dryRun).to.equal(false);
    expect(parsed.codeReview?.testing?.failAfterCheckCreation).to.equal(false);
  });

  it("rejects code-review leases too short to heartbeat before expiry", () => {
    expect(() => BackendConfigSchema.parse({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false, url: "redis://localhost:6379", mode: "standalone" } },
      codeReview: { worker: { leaseDurationMs: 999 } },
    })).to.throw(ZodError);
  });

  it('keeps Google sign-in opt-in and validates its public Web client configuration', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
    };
    const disabled = BackendConfigSchema.parse({
      ...base,
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: {
          google: {
            enabled: false,
            redirectUri: '',
            redirectCompletionUri: '',
            stateCookieDomain: '',
          }
        }
      },
    });

    expect(disabled.auth?.providers?.google).to.deep.include({
      enabled: false,
      allowedHostedDomains: [],
      challengeTtlMinutes: 5,
    });
    expect(disabled.auth?.providers?.google?.redirectUri).to.be.undefined;

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: { ...AUTHORIZATION_SESSION_CONFIG, providers: { google: { enabled: true } } },
    })).to.throw('Required when Google sign-in is enabled');
    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: { google: { enabled: true, clientId: 'not-a-web-client' } }
      },
    })).to.throw('Google Web OAuth client ID');

    const popupOnly = BackendConfigSchema.parse({
      ...base,
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: {
          google: {
            enabled: true,
            clientId: '123456789-test.apps.googleusercontent.com',
          }
        }
      },
    });

    expect(popupOnly.auth?.providers?.google).to.deep.include({
      enabled: true,
      clientId: '123456789-test.apps.googleusercontent.com',
    });
    expect(popupOnly.auth?.providers?.google?.redirectUri).to.be.undefined;

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: {
          google: {
            enabled: true,
            clientId: '123456789-test.apps.googleusercontent.com',
            redirectUri: 'https://api.gaia.test/v1/auth/google/redirect',
          }
        }
      },
    })).to.throw('Required when the Google redirect flow is configured');

    const enabled = BackendConfigSchema.parse({
      ...base,
      frontendAllowedUrls: ['https://chat.gaia.test'],
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: {
          google: {
            enabled: true,
            clientId: '123456789-test.apps.googleusercontent.com',
            redirectUri: 'https://api.gaia.test/v1/auth/google/redirect',
            redirectCompletionUri: 'https://chat.gaia.test/auth/google/redirect-complete',
            stateCookieDomain: 'gaia.test',
            allowedHostedDomains: ['Example.com'],
            challengeTtlMinutes: 10,
          }
        }
      },
    });

    expect(enabled.auth?.providers?.google?.enabled).to.equal(true);
    expect(enabled.auth?.providers?.google?.challengeTtlMinutes).to.equal(10);
  });

  it('rejects malformed Google hosted domains and challenge lifetimes', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: {
          google: {
            enabled: true,
            clientId: '123456789-test.apps.googleusercontent.com',
            redirectUri: 'https://api.gaia.test/v1/auth/google/redirect',
            redirectCompletionUri: 'https://chat.gaia.test/auth/google/redirect-complete',
            stateCookieDomain: 'gaia.test',
          }
        }
      },
      frontendAllowedUrls: ['https://chat.gaia.test'],
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: { providers: { google: { ...base.auth.providers.google, allowedHostedDomains: ['https://example.com'] } } },
    })).to.throw('DNS hosted-domain name');
    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: { providers: { google: { ...base.auth.providers.google, challengeTtlMinutes: 61 } } },
    })).to.throw(ZodError);
  });

  it('rejects inexact Google redirect endpoints and cross-domain completion configuration', () => {
    const base = {
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      frontendAllowedUrls: ['https://chat.gaia.test'],
      auth: {
        ...AUTHORIZATION_SESSION_CONFIG,
        providers: {
          google: {
            enabled: true,
            clientId: '123456789-test.apps.googleusercontent.com',
            redirectUri: 'https://api.gaia.test/v1/auth/google/redirect',
            redirectCompletionUri: 'https://chat.gaia.test/auth/google/redirect-complete',
            stateCookieDomain: 'gaia.test',
          }
        }
      },
    };

    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...base.auth,
        providers: { google: { ...base.auth.providers.google, redirectUri: 'https://api.gaia.test/evil/auth/google/redirect' } }
      },
    })).to.throw('exact supported path');
    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...base.auth,
        providers: { google: { ...base.auth.providers.google, redirectUri: 'http://api.gaia.test/v1/auth/google/redirect' } }
      },
    })).to.throw('HTTPS Google redirect URI');
    expect(() => BackendConfigSchema.parse({
      ...base,
      auth: {
        ...base.auth,
        providers: {
          google: {
            ...base.auth.providers.google,
            redirectCompletionUri: 'https://evil.test/auth/google/redirect-complete'
          }
        }
      },
    })).to.throw('frontendAllowedUrls');
  });
  describe('GitHub configuration roles', () => {
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } }, runtime: { deploymentMode: 'standalone', processRole: 'combined' } };
    const oauth = { clientId: 'oauth-client', clientSecret: 'oauth-secret', redirectUri: 'https://api.example.test/callback' };
    const appOAuth = { clientId: 'app-client', clientSecret: 'app-secret', oauthRedirectUri: 'https://api.example.test/app/callback' };
    const signer = { appId: '123', privateKey: 'synthetic-key' };
    const parse = (github: object) => BackendConfigSchema.parse({ ...base, integrations: { github } });

    it('accepts complete user authorization methods independently and without webhook settings', () => {
      expect(() => parse({ enabled: true, app: appOAuth })).not.to.throw();
      expect(() => parse({ enabled: true, oauth })).not.to.throw();
      expect(() => parse({ enabled: true, oauth, app: { ...appOAuth, ...signer, appSlug: 'test-app' } })).not.to.throw();
      expect(() => parse({ enabled: true, oauth: { clientId: '', clientSecret: '', redirectUri: '', scopes: ['repo'] },
        app: { ...appOAuth, ...signer, appSlug: 'test-app' } })).not.to.throw();
    });

    it('preserves legacy OAuth with independent bot identity, webhook verifier or signer roles', () => {
      for (const app of [{ appSlug: 'test-bot' }, { webhookSecret: 'test-webhook-secret' }, signer,
        { appId: '123', privateKeyPath: '/protected/test-key.pem' },
        { ...signer, appSlug: 'test-bot', webhookSecret: 'test-webhook-secret' }]) {
        expect(() => parse({ enabled: true, oauth, app })).not.to.throw();
        expect(() => parse({ enabled: true, app })).not.to.throw();
      }
    });

    it('rejects partially configured OAuth and signer groups even when another role is complete', () => {
      expect(() => parse({ enabled: true })).to.throw(ZodError);
      for (const field of Object.keys(oauth)) {
        expect(() => parse({ enabled: true, app: appOAuth, oauth: { ...oauth, [field]: ' ' } }), field).to.throw(ZodError);
      }
      for (const field of Object.keys(appOAuth)) {
        expect(() => parse({ enabled: true, oauth, app: { ...appOAuth, [field]: ' ' } }), field).to.throw(ZodError);
      }
      for (const app of [{ appId: '123' }, { privateKey: 'synthetic-key' }, { privateKeyPath: '/test-key.pem' },
        { ...signer, privateKeyPath: '/test-key.pem' }]) {
        expect(() => parse({ enabled: true, oauth, app })).to.throw(ZodError);
      }
    });

    it('preserves disabled partial configuration and other providers full OAuth requirements', () => {
      expect(() => parse({ enabled: false, app: { appId: '123' } })).not.to.throw();
      for (const provider of ['x', 'spotify']) {
        expect(() => BackendConfigSchema.parse({ ...base, integrations: {
          [provider]: { enabled: true, oauth: { clientId: 'client' } },
        } })).to.throw(ZodError);
      }
    });
  });

});

describe('BackendConfigSchema explicit recovery-owned Blob profile', () => {
  const input = () => ({ database: { type: 'sqlite', sqlite: { filename: ':memory:' } }, cache: { redis: { enabled: false } },
    objectStorage: { enabled: true, provider: 'azure' as const, azure: { mode: 'recovery-owned' as const,
      accountName: 'sourceacct', accountKey: 'SYNTHETIC_TEST_ONLY', container: 'private', recoveryOwned: {
        sourceAccount: 'sourceacct', recipientAccount: 'recipientacct', role: 'source' as const,
        enrollmentId: '11111111-1111-4111-8111-111111111111', generation: '1',
        writerOrigin: 'https://writer.example.test', readOrigin: 'https://read.example.test',
        containers: 'private', allowedReadOrigins: 'https://app.example.test', serverCertificateSha256: 'a'.repeat(64),
        tlsCa: 'SYNTHETIC_CA\n', tlsCertificate: 'SYNTHETIC_CERT\n', tlsPrivateKey: 'SYNTHETIC_KEY\n',
      } } } });
  it('accepts its exact source tuple with distinct browser/read origins and preserves TLS bytes', () => {
    const original = input(), result = BackendConfigSchema.parse(original);
    expect(result.objectStorage?.azure?.recoveryOwned).to.deep.equal(original.objectStorage.azure.recoveryOwned);
    expect(result.objectStorage?.azure?.mode).to.equal('recovery-owned');
  });
  it('refuses missing custody inputs, wrong roles, unsafe routes and unenrolled containers', () => {
    const changes: Array<(value: ReturnType<typeof input>) => void> = [
      value => { Reflect.deleteProperty(value.objectStorage.azure, 'accountKey'); },
      value => { Reflect.deleteProperty(value.objectStorage.azure, 'recoveryOwned'); },
      value => { value.objectStorage.azure.accountName = 'recipientacct'; },
      value => { value.objectStorage.azure.recoveryOwned.recipientAccount = 'sourceacct'; },
      value => { value.objectStorage.azure.recoveryOwned.writerOrigin = 'https://sourceacct.blob.core.windows.net'; },
      value => { value.objectStorage.azure.recoveryOwned.readOrigin = 'http://read.example.test'; },
      value => { value.objectStorage.azure.recoveryOwned.readOrigin = 'https://writer.example.test'; },
      value => { value.objectStorage.azure.recoveryOwned.containers = 'foreign'; },
      value => { value.objectStorage.azure.recoveryOwned.containers = 'private,private'; },
      value => { value.objectStorage.azure.recoveryOwned.allowedReadOrigins = 'https://app.example.test/path'; },
      value => { value.objectStorage.azure.recoveryOwned.tlsPrivateKey = ' '; },
      value => { Object.assign(value.objectStorage.azure, { connectionString: 'SYNTHETIC_NO_FALLBACK' }); },
    ];
    for (const change of changes) { const current = input(); change(current); expect(() => BackendConfigSchema.parse(current)).to.throw(ZodError); }
  });
});
