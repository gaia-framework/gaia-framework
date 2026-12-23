import { validateVoiceHostingConfiguration } from './VoiceHostingConfiguration.js';
import { WorkspaceKubernetesProfileSchema } from './WorkspaceKubernetesConfig.js';
import { z } from "zod";
import { GITHUB_APP_OAUTH_FIELDS, GITHUB_OAUTH_FIELDS } from '../shared/integrations/github/GitHubIntegrationConfiguration.js';
import { KnowledgeConfigSchema } from './KnowledgeConfig.js';
import { VoiceMediaConfig } from './VoiceMediaConfig.js';
import { DesktopStreamingConfig, desktopRoomConnection } from './DesktopStreamingConfig.js';
import { ASSURANCE_LEVELS, ASSURANCE_PRINCIPAL_CLASSES } from '../core/domain/models/Assurance.js';
import { defaultImageEditLimits } from '../core/domain/models/images/ImageEditing.js';
import { WorkspaceMachineProfileSchema, WorkspaceMachinesSchema } from './WorkspaceMachinesConfig.js';
import { AzureHostedComputersSchema, hostedSizePolicies } from './AzureHostedComputersConfig.js';
import { checkWorkflowConnection } from './WorkflowConnectionSettings.js';
import { parseCategories } from '../modules/proactive-intelligence/domain/CategoryPolicy.js';

const insightCategories = z.string().refine((text) => {
  try {
    parseCategories(text);
    return true;
  } catch {
    return false;
  }
}, "Use all, none or a comma-separated list of Insights categories.");

const zBool = z.preprocess(v => {
  if (typeof v === "boolean")
    return v;

  if (typeof v === "string") {
    const s = v.trim().toLowerCase();

    if (s === "true")
      return true;

    if (s === "false")
      return false;
  }

  return v;
}, z.boolean());

const zNum = z.preprocess(v => {
  if (typeof v === "number")
    return v;

  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);

    return Number.isNaN(n) ? v : n;
  }

  return v;
}, z.number());

const workflowBuild = z.preprocess(value => value === '' || value === null ? undefined : value, z.string().regex(/^[a-zA-Z0-9._-]{1,48}$/).optional());
const WorkflowTemporalProfile = z.object({
  enabled: zBool.default(false),
  address: z.string().default(''),
  namespace: z.string().default(''),
  taskQueue: z.string().min(1).default('gaia-workflows-v1'),
  admissionBuild: workflowBuild,
  workerBuild: workflowBuild,
  draining: zBool.default(false),
  tls: zBool.default(false),
  apiKey: z.string().nullish(),
  certificateFile: z.string().nullish(),
  privateKeyFile: z.string().nullish(),
});

const zBoundedNum = (minimum: number, maximum: number) => z.preprocess(v => {
  if (typeof v === "number")
    return v;

  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);

    return Number.isNaN(n) ? v : n;
  }

  return v;
}, z.number().min(minimum).max(maximum));

function removeTrailingSlashes(value: string): string {
  let end = value.length;

  while (end > 1 && value.charCodeAt(end - 1) === 47)
    end -= 1;

  return value.slice(0, end);
}

/**
 * String[] helper:
 * - undefined -> undefined (so .default(...) can apply)
 * - null -> [] (treat merge "null clears" as "empty list")
 * - "a,b" -> ["a","b"]
 * - '["a","b"]' -> ["a","b"]
 * - ["a","b"] -> ["a","b"]
 */
const zStringArray = z.preprocess(v => {
  if (v === undefined)
    return undefined;

  if (v === null)
    return [];

  if (Array.isArray(v))
    return v.map(x => String(x).trim()).filter(Boolean);

  if (typeof v === "string") {
    const s = v.trim();

    if (!s)
      return [];

    // Allow JSON array in env var
    if (s.startsWith("[") && s.endsWith("]")) {
      try {
        const parsed = JSON.parse(s);

        if (Array.isArray(parsed)) {
          return parsed.map(x => String(x).trim()).filter(Boolean);
        }
      } catch {
        // fallthrough to comma split
      }
    }

    return s.split(",").map(x => x.trim()).filter(Boolean);
  }

  return v;
}, z.array(z.string()));

const zAssurancePrincipalClassArray = zStringArray.pipe(z.array(z.enum(ASSURANCE_PRINCIPAL_CLASSES)));

const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANDROID_PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SHA256_CERTIFICATE_FINGERPRINT_PATTERN = /^(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/;
const DNS_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

function exactHttpsEndpoint(pathnames: string[], description: string) {
  return z.string().trim().superRefine((value, ctx) => {
    try {
      const parsed = new URL(value);

      if (parsed.protocol !== 'https:'
        || !pathnames.includes(parsed.pathname)
        || parsed.port !== ''
        || parsed.username !== ''
        || parsed.password !== ''
        || parsed.search !== ''
        || parsed.hash !== '') {
        throw new Error('invalid endpoint');
      }
    } catch {
      ctx.addIssue({
        code: "custom",
        message: `Must be an HTTPS ${description} with an exact supported path and no credentials, port, query, or fragment`,
      });
    }
  });
}

function optionalExactHttpsEndpoint(pathnames: string[], description: string) {
  return z.preprocess(
    value => typeof value === 'string' && value.trim() === '' ? undefined : value,
    exactHttpsEndpoint(pathnames, description).optional(),
  );
}

function exactHttpsCallbackUris(pathname: string, platform: string) {
  return zStringArray.superRefine((redirectUris, ctx) => {
    for (const [index, redirectUri] of redirectUris.entries()) {
      try {
        const parsed = new URL(redirectUri);
        const isValid = parsed.protocol === 'https:'
          && parsed.pathname === pathname
          && parsed.port === ''
          && parsed.username === ''
          && parsed.password === ''
          && parsed.search === ''
          && parsed.hash === '';

        if (!isValid)
          throw new Error('invalid redirect URI');
      } catch {
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: `Must be an HTTPS ${platform} callback URL with the exact ${pathname} path and no credentials, port, query, or fragment`,
        });
      }
    }
  });
}

const zAndroidPackageNames = zStringArray.superRefine((packageNames, ctx) => {
  for (const [index, packageName] of packageNames.entries()) {
    if (!ANDROID_PACKAGE_PATTERN.test(packageName)) {
      ctx.addIssue({
        code: "custom",
        path: [index],
        message: 'Must be a fully qualified Android package name',
      });
    }
  }
});

const zSha256CertificateFingerprints = zStringArray.superRefine((fingerprints, ctx) => {
  for (const [index, fingerprint] of fingerprints.entries()) {
    if (!SHA256_CERTIFICATE_FINGERPRINT_PATTERN.test(fingerprint)) {
      ctx.addIssue({
        code: "custom",
        path: [index],
        message: 'Must be a colon-delimited SHA-256 certificate fingerprint',
      });
    }
  }
});

const zAaguidArray = z.preprocess(v => {
  if (v === undefined)
    return undefined;

  if (v === null)
    return [];

  if (Array.isArray(v))
    return v.map(x => String(x).trim().toLowerCase()).filter(Boolean);

  if (typeof v === "string") {
    const s = v.trim();

    if (!s)
      return [];

    if (s.startsWith("[") && s.endsWith("]")) {
      try {
        const parsed = JSON.parse(s);

        if (Array.isArray(parsed)) {
          return parsed.map(x => String(x).trim().toLowerCase()).filter(Boolean);
        }
      } catch {
        // fall through to comma split
      }
    }

    return s.split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  }

  return v;
}, z.array(z.string().regex(AAGUID_PATTERN, 'Expected a valid AAGUID')));

function isEmptyStringLike(v: unknown): boolean {
  if (v === undefined || v === null)
    return true;

  if (typeof v !== "string")
    return false;

  const s = v.trim();

  return s === "" || s === '""' || s === "''";
}

function requireNonEmpty(
  ctx: z.RefinementCtx,
  path: (string | number)[],
  value: unknown,
  message: string,
) {
  if (isEmptyStringLike(value)) {
    ctx.addIssue({ code: "custom", path, message });
  }
}

const Enabled = z.object({ enabled: zBool.optional() }).passthrough();
const AlibabaWorkspaceProvider = Enabled.extend({ baseUrl: z.string().optional(), apiKey: z.string().optional() });

const EmperoProvider = Enabled.extend({
  apiKey: z.string().optional(),
  apiUrl: z.url({ protocol: /^https$/ }).default('https://api.empero.org/v1'),
}).strict();

const MetaMediaProvider = Enabled.extend({
  apiKey: z.string().optional(),
  apiUrl: z.url({ protocol: /^https$/ })
    .refine(value => {
      const url = URL.parse(value);
      return url !== null && !url.username && !url.password && !/[?#]/.test(value);
    }, 'Use a Meta API base URL without credentials, a query, or a fragment.')
    .default('https://api.meta.ai/v1'),
});

const IdeogramProvider = Enabled.extend({
  apiKey: z.string().optional(),
  apiUrl: z.url({ protocol: /^https$/ }).default('https://api.ideogram.ai'),
}).strict();

const ViduProvider = Enabled.extend({
  apiKey: z.string().optional(),
  apiUrl: z.url({ protocol: /^https$/ }).default('https://api.vidu.com/ent/v2'),
}).strict();

const MiniMaxProvider = Enabled.extend({
  apiKey: z.string().trim().default(""),
  apiUrl: z.url({ protocol: /^https$/ })
    .refine(value => {
      const url = URL.parse(value);

      return url !== null
        && !url.username
        && !url.password
        && !/[?#]/.test(value)
        && /\/v1\/?$/.test(url.pathname);
    }, "Use an HTTPS API base ending in /v1 without credentials, a query, or a fragment.")
    .default("https://api.minimax.io/v1"),
})
  .strict()
  .refine(provider => !provider.enabled || Boolean(provider.apiKey), {
    path: ["apiKey"],
    message: "An API key is required when MiniMax is enabled",
  });

const hasControlCharacters = (value: string) => Array.from(value).some(character => {
  const code = character.codePointAt(0) ?? 0;

  return code <= 0x1f || code === 0x7f;
});

const OciImageReference = z.string().trim().min(1).max(512).superRefine((value, ctx) => {
  if (/^[\s-]/.test(value) || hasControlCharacters(value) || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(value)) {
    ctx.addIssue({ code: "custom", message: "Expected a valid OCI image reference" });
  }
});

const AciSubnetResourceId = z.string().trim().superRefine((value, ctx) => {
  if (value && (!/^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.Network\/virtualNetworks\/[^/]+\/subnets\/[^/]+$/i.test(value)
    || /\s/.test(value) || hasControlCharacters(value))) {
    ctx.addIssue({ code: "custom", message: 'Expected an Azure subnet resource ID' });
  }
});

const RuntimeExecutorSchema = z.object({
  enabled: zBool.default(false),
  mode: z.enum(["docker", "aci"]).default("docker"),
  timeoutMs: zNum.pipe(z.number().int().min(1_000).max(900_000)).default(120_000),
  maxInputBytes: zNum.pipe(z.number().int().min(1).max(10_485_760)).default(1_048_576),
  maxStdoutBytes: zNum.pipe(z.number().int().min(1_024).max(10_485_760)).default(1_048_576),
  maxStderrBytes: zNum.pipe(z.number().int().min(1_024).max(10_485_760)).default(262_144),
  outputs: z.object({
    maxFiles: zNum.pipe(z.number().int().min(1).max(100)).default(20),
    maxFileBytes: zNum.pipe(z.number().int().min(1).max(1_073_741_824)).default(26_214_400),
    maxTotalBytes: zNum.pipe(z.number().int().min(1).max(2_147_483_648)).default(104_857_600),
  }).default({ maxFiles: 20, maxFileBytes: 26_214_400, maxTotalBytes: 104_857_600 }),
  docker: z.object({
    networkMode: z.literal("none").default("none"),
    memoryMb: zNum.pipe(z.number().int().min(64).max(32_768)).default(1_024),
    cpus: zNum.pipe(z.number().min(0.1).max(32)).default(1),
    pidsLimit: zNum.pipe(z.number().int().min(16).max(4_096)).default(256),
    tmpfsMb: zNum.pipe(z.number().int().min(16).max(8_192)).default(256),
    images: z.object({
      node: OciImageReference.default("node-runtime:latest"),
      python: OciImageReference.default("jupyter-runtime:latest"),
      ubuntu: OciImageReference.default("ubuntu-runtime:latest"),
    }).default({ node: "node-runtime:latest", python: "jupyter-runtime:latest", ubuntu: "ubuntu-runtime:latest" }),
  }).default({
    networkMode: "none",
    memoryMb: 1_024,
    cpus: 1,
    pidsLimit: 256,
    tmpfsMb: 256,
    images: { node: "node-runtime:latest", python: "jupyter-runtime:latest", ubuntu: "ubuntu-runtime:latest" },
  }),
  aci: z.object({
    subnetResourceId: AciSubnetResourceId.default(""),
    images: z.object({
      node: z.union([OciImageReference, z.literal("")]).default(""),
      python: z.union([OciImageReference, z.literal("")]).default(""),
      ubuntu: z.union([OciImageReference, z.literal("")]).default(""),
    }).default({ node: "", python: "", ubuntu: "" }),
  }).default({ subnetResourceId: "", images: { node: "", python: "", ubuntu: "" } }),
}).default({
  enabled: false,
  mode: "docker",
  timeoutMs: 120_000,
  maxInputBytes: 1_048_576,
  maxStdoutBytes: 1_048_576,
  maxStderrBytes: 262_144,
  outputs: { maxFiles: 20, maxFileBytes: 26_214_400, maxTotalBytes: 104_857_600 },
  docker: {
    networkMode: "none",
    memoryMb: 1_024,
    cpus: 1,
    pidsLimit: 256,
    tmpfsMb: 256,
    images: { node: "node-runtime:latest", python: "jupyter-runtime:latest", ubuntu: "ubuntu-runtime:latest" },
  },
  aci: { subnetResourceId: "", images: { node: "", python: "", ubuntu: "" } },
});

const LocalProviderBaseUrl = z.string().superRefine((value, ctx) => {
  try {
    const parsed = new URL(value);

    if (
      !["http:", "https:"].includes(parsed.protocol)
      || (parsed.pathname !== "/" && parsed.pathname !== "")
      || parsed.search
      || parsed.hash
      || parsed.username
      || parsed.password
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Expected an HTTP(S) root URL without credentials, path, query, or fragment",
      });
    }
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "Expected a valid HTTP(S) root URL",
    });
  }
});

const LocalProviderContextLength = zNum.pipe(
  z.number().int().min(512).max(10_000_000),
);
const LocalProviderRequestTimeout = zNum.pipe(
  z.number().int().min(1_000).max(600_000),
);
const LocalProviderRetries = zNum.pipe(z.number().int().min(0).max(3));

const AssuranceActionSchema = (defaultLevel: typeof ASSURANCE_LEVELS[number], allowTotp: boolean) => z.object({
  requiredLevel: z.enum(ASSURANCE_LEVELS).default(defaultLevel),
  allowApiKey: zBool.default(false),
  apiKeyAllowedPrincipalClasses: zAssurancePrincipalClassArray.default([]),
  apiKeyAllowedRoles: zStringArray.default([]),
  allowTotp: zBool.default(allowTotp),
}).passthrough().default(() => ({
  requiredLevel: defaultLevel,
  allowApiKey: false,
  apiKeyAllowedPrincipalClasses: [],
  apiKeyAllowedRoles: [],
  allowTotp,
}));

const AdminCredentialManagementAssuranceSchema = z.object({
  requiredLevel: z.enum(['elevated', 'phishing_resistant']).default('phishing_resistant'),
  allowTotp: zBool.default(false),
}).strict().default(() => ({
  requiredLevel: 'phishing_resistant' as const,
  allowTotp: false,
}));

const OAuth = z.object({
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  redirectUri: z.string().optional(),
  scopes: zStringArray.default([]),
}).passthrough();

const Integration = z.object({
  enabled: zBool.optional(),
  apiKey: z.string().optional(),
  oauth: OAuth.optional(),
}).passthrough();

const ToolCapability = z.object({
  enabled: zBool.optional(),
}).passthrough();

const AzureEndpoint = z.object({
  deployment: z.string().optional(),
  endpoint: z.string().optional(),
  endpointKey: z.string().optional(),
}).passthrough();


/** ---- section schemas ---- */

const ServiceSchema = z.object({ name: z.string() }).passthrough();

const LoggingSchema = z.object({
  level: z.string().default("info"),
  providers: z.object({
    otel: z.object({
      enabled: zBool.default(false),
      endpoint: z.string().optional(),
      serviceName: z.string().optional(),
      metricEndpoint: z.string().optional(),
      logEndpoint: z.string().optional(),
      responseMaxListeners: zNum.default(64),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const ObservabilitySchema = z.object({
  mediaGenerationEstimates: z.array(z.object({
    operation: z.enum(['image', 'image_edit', 'music', 'video']),
    model: z.string().trim().min(1).max(256),
    microUnitsPerOperation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }).strict()).max(256).refine(rows => new Set(rows.map(row => row.operation + ':' + row.model)).size === rows.length,
    'Only one media estimate per operation and model is allowed.').optional(),
  runDiagnostics: z.object({
    enabled: zBool.default(true),
    feedbackEnabled: zBool.default(true),
    clientSampleRate: zNum.pipe(z.number().min(0).max(1)).default(0),
  }).optional(),
  streamTracing: z.object({
    mode: z.enum(["off", "aggregate", "sampled"]).default("aggregate"),
    intervalMs: zNum.pipe(z.number().int().min(250).max(60_000)).default(1_000),
    sampleRate: zNum.pipe(z.number().min(0).max(1)).default(0.01),
    maxSamplesPerWindow: zNum.pipe(z.number().int().min(1).max(1_024)).default(64),
    maxTrackedRuns: zNum.pipe(z.number().int().min(1).max(4_096)).default(256),
  }).passthrough().optional(),
  debug: z.object({
    streamTiming: z.object({
      enabled: zBool.default(false),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const NotificationsConfig = z.object({
  push: z.object({
    webPush: z.object({
      enabled: zBool.default(false),
      publicKey: z.string().optional(),
      privateKey: z.string().optional(),
      subject: z.string().optional(),
      serviceWorkerPath: z.string().default('/push-sw.js'),
      ttlSeconds: zNum.default(60),
    }).passthrough().optional(),
    apns: z.object({
      enabled: zBool.default(false),
      teamId: z.string().optional(),
      keyId: z.string().optional(),
      bundleId: z.string().optional(),
      privateKey: z.string().optional(),
      useSandbox: zBool.default(true),
    }).passthrough().optional(),
    windows: z.object({
      enabled: zBool.default(false),
      tenantId: z.string().optional(),
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      defaultNotificationType: z.enum(['toast', 'raw']).default('toast'),
      ttlSeconds: zNum.default(60),
    }).passthrough().optional(),
    fcm: z.object({
      enabled: zBool.default(false),
      projectId: z.string().optional(),
      credentialMode: z.enum(['application_default', 'azure_workload_identity']).default('application_default'),
      serviceAccountEmail: z.string().optional(),
      workloadIdentityProviderAudience: z.string().optional(),
      azureManagedIdentityAudience: z.string().optional(),
      ttlSeconds: zBoundedNum(60, 2_419_200).default(300),
      maxAttempts: zBoundedNum(1, 5).default(4),
      retryBaseDelayMs: zBoundedNum(100, 10_000).default(500),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

function retiredClientSetting(replacement: string) {
  return z.never({ error: `Retired setting. Use auth.clients.${replacement} instead.` }).optional();
}

const retiredNativeAppFlag = retiredClientSetting('enabledNativeApps');

const IosClientSchema = z.object({
  selfHostedSignInEnabled: retiredNativeAppFlag,
  bundleIds: zStringArray.default([]),
  redirectUris: exactHttpsCallbackUris('/oauth/native/ios/callback', 'iOS').default([
    'https://chat.gaiaframework.com/oauth/native/ios/callback',
  ]),
}).loose();

const AndroidClientSchema = z.object({
  selfHostedSignInEnabled: retiredNativeAppFlag,
  packageNames: zAndroidPackageNames.default([]),
  certificateSha256Fingerprints: zSha256CertificateFingerprints.default([]),
  redirectUris: exactHttpsCallbackUris('/oauth/native/android/callback', 'Android').default([
    'https://app.example.test/oauth/native/android/callback',
  ]),
}).loose();

const AuthSchema = z.object({
  websocketRenewal: z.object({ enabled: zBool.default(true) }).prefault({}),
  jwtIssuer: z.string().optional(),
  accessTokens: z.object({
    audience: z.string().default('gaia-api'),
    activeKid: z.string().optional(),
    privateKeyPemBase64: z.string().optional(),
    publicKeysJson: z.string().optional(),
    lifetimeSeconds: zBoundedNum(300, 3600).default(900),
    clockToleranceSeconds: zBoundedNum(0, 60).default(30),
  }).passthrough().optional(),
  refreshTokens: z.object({
    hmacKey: z.string().optional(),
    idleLifetimeDays: zBoundedNum(1, 90).default(30),
    absoluteLifetimeDays: zBoundedNum(1, 365).default(90),
  }).passthrough().optional(),
  csrfHmacKey: z.string().optional(),
  passwordResetTokenHmacKey: z.string().optional(),
  emailConfirmationTokenHmacKey: z.string().optional(),
  identityLinkTokenHmacKey: z.string().optional(),
  emailChanges: z.object({
    confirmationTtlMinutes: zBoundedNum(5, 1440).default(30),
    resendCooldownSeconds: zBoundedNum(15, 3600).default(60),
    maxResends: zBoundedNum(0, 20).default(5),
    requestRateLimitWindowMinutes: zBoundedNum(1, 1440).default(60),
    requestRateLimitMaxRequests: zBoundedNum(1, 100).default(5),
  }).passthrough().optional(),
  assurance: z.object({
    enabled: zBool.default(false),
    recentAuthMaxAgeMinutes: zNum.default(15),
    actions: z.object({
      accountDeletion: AssuranceActionSchema('elevated', false),
      duplicateResolution: AssuranceActionSchema('elevated', false),
      apiKeyCreation: AssuranceActionSchema('elevated', true),
      identityLinking: AssuranceActionSchema('elevated', true),
      accountEmailChange: AssuranceActionSchema('elevated', true),
      passwordChange: AssuranceActionSchema('elevated', false),
      totpDisable: AssuranceActionSchema('elevated', false),
      totpRecoveryCodesRegeneration: AssuranceActionSchema('elevated', false),
      adminAccountAccessRecoveryApproval: AssuranceActionSchema('phishing_resistant', false),
      adminRoleChange: AssuranceActionSchema('phishing_resistant', false),
      adminCredentialManagement: AdminCredentialManagementAssuranceSchema,
      adminUserDeletion: AssuranceActionSchema('phishing_resistant', false),
      adminAllowlistWrite: AssuranceActionSchema('phishing_resistant', false),
    }).passthrough().superRefine((actions, ctx) => {
      if ('adminApiKeyCreation' in actions) {
        ctx.addIssue({
          code: "custom",
          message: 'Use auth.assurance.actions.adminCredentialManagement instead of the removed adminApiKeyCreation setting.',
          path: ['adminApiKeyCreation'],
        });
      }
    }).default(() => ({
      accountDeletion: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      duplicateResolution: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      apiKeyCreation: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: true
      },
      identityLinking: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: true
      },
      accountEmailChange: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: true
      },
      passwordChange: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      totpDisable: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      totpRecoveryCodesRegeneration: {
        requiredLevel: 'elevated' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      adminAccountAccessRecoveryApproval: {
        requiredLevel: 'phishing_resistant' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      adminRoleChange: {
        requiredLevel: 'phishing_resistant' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      adminCredentialManagement: { requiredLevel: 'phishing_resistant' as const, allowTotp: false },
      adminUserDeletion: {
        requiredLevel: 'phishing_resistant' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
      adminAllowlistWrite: {
        requiredLevel: 'phishing_resistant' as const,
        allowApiKey: false,
        apiKeyAllowedPrincipalClasses: [],
        apiKeyAllowedRoles: [],
        allowTotp: false
      },
    })),
  }).passthrough().optional(),
  totp: z.object({
    enabled: zBool.default(false),
    issuer: z.string().default('GAIA'),
    algorithm: z.enum(['SHA1', 'SHA256', 'SHA512']).default('SHA1'),
    digits: zNum.pipe(z.union([z.literal(6), z.literal(8)])).default(6),
    periodSeconds: zNum.default(30),
    secretEncryptionKey: z.string().optional(),
    enrollmentChallengeTtlMinutes: zNum.default(10),
    verificationTokenTtlMinutes: zNum.default(10),
    loginChallengeTtlMinutes: zNum.default(10),
    allowForLogin: zBool.default(true),
    allowForStepUp: zBool.default(true),
    requireForLocalLoginWhenEnrolled: zBool.default(false),
    requireForFederatedLoginWhenEnrolled: zBool.default(false),
    backupCodesEnabled: zBool.default(true),
    backupCodeCount: zNum.default(8),
    maxFailedAttempts: zNum.default(5),
    lockoutWindowMinutes: zNum.default(10),
  }).passthrough().optional(),
  accountDeletion: z.object({
    recoveryWindowHours: zNum.default(24 * 7),
    purgeBatchSize: zNum.default(100),
  }).passthrough().optional(),
  selfServiceVerification: z.object({
    challengeTtlMinutes: zNum.default(10),
    tokenTtlMinutes: zNum.default(10),
  }).passthrough().optional(),
  accountRecovery: z.object({
    recoverRateLimitWindowMinutes: zNum.default(15),
    recoverRateLimitMaxRequests: zNum.default(10),
    issueRateLimitWindowMinutes: zNum.default(60),
    issueRateLimitMaxRequests: zNum.default(5),
    resendCooldownMinutes: zNum.default(15),
    suspiciousFailuresWindowMinutes: zNum.default(30),
    suspiciousFailuresThreshold: zNum.default(3),
    suspiciousAlertCooldownMinutes: zNum.default(240),
  }).passthrough().optional(),
  accountAccessRecovery: z.object({
    requestRateLimitWindowMinutes: zNum.default(60),
    requestRateLimitMaxRequests: zNum.default(5),
    completeRateLimitWindowMinutes: zNum.default(15),
    completeRateLimitMaxRequests: zNum.default(10),
    resendCooldownMinutes: zNum.default(15),
    userRecoveryDelayMinutes: zNum.default(60),
    privilegedRecoveryDelayMinutes: zNum.default(240),
    tokenTtlHours: zNum.default(72),
    approvalListLimit: zNum.default(100),
    requirePrivilegedApprovalForAdminRoles: zBool.default(true),
    temporaryLockThreshold: zNum.default(3),
    temporaryLockWindowMinutes: zNum.default(30),
    temporaryLockDurationMinutes: zNum.default(60),
    suspiciousFailuresWindowMinutes: zNum.default(30),
    suspiciousFailuresThreshold: zNum.default(3),
    suspiciousAlertCooldownMinutes: zNum.default(240),
  }).passthrough().optional(),
  turnstile: z.object({
    enabled: zBool.default(false),
    siteKey: z.string().optional(),
    secretKey: z.string().optional(),
    expectedHostname: z.string().optional(),
    verifyRemoteIp: zBool.default(true),
    timeoutMs: zNum.default(5000),
    abuseWindowMinutes: zNum.default(30),
    forgotPasswordMaxRequestsBeforeChallenge: zNum.default(3),
    recoveryResendMaxRequestsBeforeChallenge: zNum.default(3),
  }).passthrough().optional(),
  webauthn: z.object({
    enabled: zBool.default(false),
    rpId: z.string().optional(),
    rpName: z.string().default('GAIA Framework'),
    origins: zStringArray.default([]),
    challengeTtlMinutes: zNum.default(5),
    timeoutMs: zNum.default(60000),
    userVerification: z.enum(['required', 'preferred', 'discouraged']).default('preferred'),
    attestation: z.enum(['none', 'indirect', 'direct', 'enterprise']).default('none'),
    allowDiscoverableCredentials: zBool.default(true),
    metadata: z.object({
      enabled: zBool.default(true),
      locale: z.string().default('en-US'),
      mdsUrl: z.string().default('https://mds3.fidoalliance.org/'),
      convenienceUrl: z.string().default('https://c-mds.fidoalliance.org/'),
    }).passthrough().optional(),
    authenticatorPolicy: z.object({
      mode: z.enum(['all', 'none', 'allow']).default('all'),
      allowedAaguids: zAaguidArray.default([]),
    }).passthrough().optional(),
  }).passthrough().optional(),
  clients: z.object({
    enabledNativeApps: zStringArray.pipe(z.array(z.enum(['ios', 'android', 'windows']))).default([]),
    web: z.object({
      enabled: zBool.default(true),
      allowedOrigins: zStringArray.default([]),
      passkeyLoginEnabled: zBool.default(false),
      passkeyStepUpEnabled: zBool.default(false),
      totpEnabled: zBool.default(false),
    }).passthrough().optional(),
    mobile: z.object({
      enabled: zBool.default(false),
      iosBundleIds: retiredClientSetting('mobile.ios.bundleIds'),
      iosRedirectUris: retiredClientSetting('mobile.ios.redirectUris'),
      androidPackageNames: retiredClientSetting('mobile.android.packageNames'),
      androidRedirectUris: retiredClientSetting('mobile.android.redirectUris'),
      androidCertificateSha256Fingerprints: retiredClientSetting('mobile.android.certificateSha256Fingerprints'),
      appleAppCallbacksEnabled: retiredNativeAppFlag,
      androidDiscoveryEnabled: retiredNativeAppFlag,
      winuiDiscoveryEnabled: retiredNativeAppFlag,
      ios: IosClientSchema.prefault({}),
      android: AndroidClientSchema.prefault({}),
      passkeyLoginEnabled: zBool.default(false),
      passkeyStepUpEnabled: zBool.default(false),
      totpEnabled: zBool.default(false),
      requireBrokeredBrowserAuth: zBool.default(false),
    }).passthrough().optional(),
    desktop: z.object({
      winui: z.object({ selfHostedSignInEnabled: retiredNativeAppFlag }).loose().optional(),
      enabled: zBool.default(false),
      appIds: zStringArray.default([]),
      passkeyLoginEnabled: zBool.default(false),
      passkeyStepUpEnabled: zBool.default(false),
      totpEnabled: zBool.default(false),
      systemBrowserOnly: zBool.default(true),
    }).passthrough().optional(),
  }).passthrough().optional(),
  providers: z.object({
    msentra: z.object({
      appClientId: z.string().optional(),
      appIdentityMetadataUrl: z.string().optional(),
      appIssuerUrl: z.string().optional(),
      appAudience: z.string().optional(),
      appRegistrationTenantId: z.string().optional(),
      msaTenantId: z.string().optional(),
      enablePersonalAccounts: zBool.optional(),
      personalAccountIssuer: z.string().optional(),
      enforceScopes: zBool.optional(),
      requiredDelegatedScopes: zStringArray.default([]),
      organizationTenantPolicy: z.object({
        mode: z.enum(['single', 'allowlist', 'any_organization']).default('single'),
        allowedTenantIds: zStringArray.default([]),
      }).default({ mode: 'single', allowedTenantIds: [] }),
    }).passthrough().optional(),
    apple: z.object({
      clientId: z.string().optional(),
      teamId: z.string().optional(),
      keyId: z.string().optional(),
      privateKey: z.string().optional(),
      callbackUrl: z.string().optional(),
      bundleId: z.string().optional(),
    }).passthrough().optional(),
    google: z.object({
      enabled: zBool.default(false),
      clientId: z.string().trim().optional(),
      redirectUri: optionalExactHttpsEndpoint(
        ['/api/v1/auth/google/redirect', '/v1/auth/google/redirect'],
        'Google redirect URI',
      ),
      redirectCompletionUri: optionalExactHttpsEndpoint(
        ['/auth/google/redirect-complete'],
        'Google redirect completion URI',
      ),
      stateCookieDomain: z.preprocess(
        value => typeof value === 'string' && value.trim() === '' ? undefined : value,
        z.string().trim().toLowerCase().superRefine((value, ctx) => {
          if (!DNS_DOMAIN_PATTERN.test(value) || value.includes('..')) {
            ctx.addIssue({ code: "custom", message: 'Must be a DNS domain without a scheme or path' });
          }
        }).optional(),
      ),
      allowedHostedDomains: zStringArray.default([]),
      challengeTtlMinutes: zNum.pipe(z.number().int().min(1).max(60)).default(5),
    }).passthrough().optional(),
    discord: z.object({
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      callbackUrl: z.string().optional(),
      scopes: zStringArray.default(["identify"]),
    }).passthrough().optional(),
    slack: z.object({
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      callbackUrl: z.string().optional(),
      scopes: zStringArray.default(["openid", "profile", "email"]),
    }).passthrough().optional(),
    telegram: z.object({
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      callbackUrl: z.string().optional(),
      scopes: zStringArray.default(["openid", "profile"]),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const DatabaseSchema = z.object({
  type: z.enum(["sqlite", "pg"]).default("sqlite"),
  migrations: z.object({
    mode: z.enum(["auto", "validate", "disabled"]).default("auto"),
    application: z.object({
      directory: z.string().trim().min(1),
      tableName: z.string().max(58).regex(/^[a-z][a-z0-9_]*$/)
        .refine(name => !["knex_migrations", "knex_migrations_lock"].includes(name),
          "Choose a migration history table separate from GAIA's tables"),
    }).optional(),
  }).passthrough().prefault({}),
  postgres: z.object({
    host: z.string().optional(),
    user: z.string().optional(),
    password: z.string().optional(),
    database: z.string().optional(),
    ssl: z.object({
      enabled: zBool.optional(),
      caCertPath: z.string().optional(),
      rejectUnauthorized: zBool.optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),
  sqlite: z.object({
    filename: z.string().default(":memory:"),
  }).passthrough().optional(),

}).passthrough().default({
  type: "sqlite",
  migrations: { mode: "auto" },
  sqlite: { filename: ":memory:" },
});

const RuntimeSchema = z.object({
  deploymentMode: z.enum(["standalone", "distributed"]).default("standalone"),
  processRole: z.enum(["combined", "api", "worker"]).default("combined"),
  instanceId: z.preprocess(
    value => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
  routing: z.object({
    provider: z.enum(["local", "redis"]).default("local"),
    ownershipTtlMs: zNum.pipe(z.number().int().min(5_000)).default(60_000),
    heartbeatIntervalMs: zNum.pipe(z.number().int().min(1_000)).default(20_000),
    requestTimeoutMs: zNum.pipe(z.number().int().min(1_000)).default(30_000),
    streamRetentionMs: zNum.pipe(z.number().int().min(10_000)).default(300_000),
  }).passthrough().prefault({}),
  rateLimiting: z.object({
    provider: z.enum(["memory", "redis"]).default("memory"),
  }).passthrough().prefault({}),
  health: z.object({
    workerPort: zNum.pipe(z.number().int().min(1).max(65_535)).default(3002),
    drainFilePath: z.string().trim().min(1).default(".gaia-draining"),
  }).passthrough().prefault({}),
}).passthrough().prefault({});

const CacheSchema = z.object({
  redis: z.object({
    enabled: zBool.default(false),
    url: z.string().default("redis://localhost:6379"),
    password: z.string().optional(),
    mode: z.enum(["standalone", "cluster"]).default("standalone"),
    servername: z.string().optional(),
  }).passthrough().default({ enabled: false, url: "redis://localhost:6379", mode: "standalone" }),
}).passthrough().default({ redis: { enabled: false, url: "redis://localhost:6379", mode: "standalone" } });

const QueueProvider = z.enum(["bullmq", "memory"]);

const BullMQQueueConfig = z.object({
  prefix: z.string().optional(),
  removeOnComplete: zNum.optional(),
  removeOnFail: zNum.optional(),
}).passthrough();

const QueueRegistryEntryConfig = z.object({
  enabled: zBool.default(true),
  queueName: z.string().optional(),
  provider: QueueProvider.optional(), // Optional per-queue override
  bullmq: BullMQQueueConfig.optional(),
}).passthrough();

const RunQueueAgingConfig = z.object({
  enabled: zBool.default(false),
  intervalMs: zNum.optional(),
  maxBoost: zNum.optional(),
}).passthrough();

const RunDispatchQueueConfig = QueueRegistryEntryConfig.extend({
  concurrency: zNum.optional(),
  priority: zNum.optional(),
  aging: RunQueueAgingConfig.optional(),
}).passthrough();

const RunsQueueConfig = QueueRegistryEntryConfig.extend({
  concurrency: zNum.optional(),
  leaseDurationMs: zNum.optional(),
  recovery: z.object({
    enabled: zBool.default(true),
    intervalMs: zNum.optional(),
    batchSize: zNum.optional(),
    projection: z.object({
      enabled: zBool.default(true),
      refreshOnStaleRead: zBool.default(true),
    }).passthrough().optional(),
  }).passthrough().optional(),
  intake: z.object({
    maxInteractiveQueueDepthBeforeDefer: zNum.optional(),
    maxInteractiveActiveCountBeforeDefer: zNum.optional(),
    maxOldestQueuedAgeMsBeforeDefer: zNum.optional(),
  }).passthrough().optional(),
  execution: z.object({
    maxDurationMs: zNum.optional(),
  }).passthrough().optional(),
  scheduling: z.object({
    interactive: RunDispatchQueueConfig.optional(),
    recovery: RunDispatchQueueConfig.optional(),
  }).passthrough().optional(),
}).passthrough();

const QueueRegistryConfig = z.object({
  runs: RunsQueueConfig.optional(),
}).catchall(QueueRegistryEntryConfig).default({});

const QueuesConfig = z.object({
  defaultProvider: QueueProvider.default("bullmq"),
  providers: z.object({
    bullmq: BullMQQueueConfig.default({}),
    memory: z.object({}).default({}),
  }).passthrough(),
  registry: QueueRegistryConfig.default({}),
}).passthrough();

const RunRetentionConfig = z.object({
  enabled: zBool.default(true),
  batchSize: zNum.optional(),
  maxBatchesPerRun: zNum.optional(),
  leasesMaxAgeMs: zNum.optional(),
  snapshotsMaxAgeMs: zNum.optional(),
  recoveryProjectionsMaxAgeMs: zNum.optional(),
  toolInvocationProviderRefsMaxAgeMs: zNum.optional(),
  eventsMaxAgeMs: zNum.optional(),
  runsMaxAgeMs: zNum.optional(),
}).passthrough();

const SubagentCumulativeLimitSchema = z.preprocess(value => {
  if (typeof value !== 'string') return value;

  const text = value.trim().toLowerCase();

  if (text === 'null' || text === 'unlimited' || text === '') return null;

  return Number.isNaN(Number(text)) ? value : Number(text);
}, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable()).default(null);

const RunsSchema = z.object({
  subagents: z.object({
    enabled: zBool.default(true),
    teams: z.object({
      enabled: zBool.default(false),
      messaging: zBool.default(false),
      maxTasks: zNum.pipe(z.number().int().min(1).max(64)).default(32),
      maxDependencies: zNum.pipe(z.number().int().min(1).max(256)).default(96),
      maxAttempts: zNum.pipe(z.number().int().min(1).max(5)).default(3),
      leadRequestReserve: zNum.pipe(z.number().int().min(0).max(1000)).default(0),
      maxNotes: zNum.pipe(z.number().int().min(1).max(512)).default(128),
    }).strict().optional(),
    maxConcurrent: zNum.pipe(z.number().int().min(1).max(32)).default(3),
    maxTotal: SubagentCumulativeLimitSchema.default(8),
    scheduling: z.object({
      maxConcurrent: zNum.pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).default(100),
      maxConcurrentPerUser: zNum.pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).default(20),
      userLimits: z.record(z.string().min(1), zNum.pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER))).default({}),
    }).strict().default({ maxConcurrent: 100, maxConcurrentPerUser: 20, userLimits: {} }),
    userLimits: z.record(z.string().min(1), z.object({
      maxConcurrent: zNum.pipe(z.number().int().min(1).max(32)).optional(),
      maxTotal: zNum.pipe(z.number().int().min(1).max(100)).optional(),
    }).strict()).default({}),
    maxDepth: z.literal(1).default(1),
    allowedTools: z.array(z.string().min(1)).default([]),
    maxModelRequests: SubagentCumulativeLimitSchema,
    maxAdmissions: SubagentCumulativeLimitSchema,
    progress: z.object({
      maxReportsPerRun: SubagentCumulativeLimitSchema,
      maxPendingReportsPerRun: zNum.pipe(z.number().int().min(1).max(4096)).default(256),
      minIntervalMs: zNum.pipe(z.number().int().min(0).max(60000)).default(2000),
    }).default({ maxReportsPerRun: null, maxPendingReportsPerRun: 256, minIntervalMs: 2000 }),
    maxTaskDurationMs: SubagentCumulativeLimitSchema,
    maxReservedOutputTokens: SubagentCumulativeLimitSchema,
    maxReservedInputTokens: SubagentCumulativeLimitSchema,
    maxReservedCostMicroUnits: SubagentCumulativeLimitSchema,
    modelReservations: z.record(z.string(), z.object({
      tokenPricingCoversAllUsage: zBool.optional(),
      inputTokenCeiling: zNum.pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).optional(),
      inputMicroUnitsPerMillion: zNum.pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).optional(),
      outputMicroUnitsPerMillion: zNum.pipe(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).optional(),
    }).strict()).default({}),
  }).strict().optional(),
  inMemory: z.object({
    failInterruptedRunsOnStartup: z.object({
      enabled: zBool.default(true),
      staleAfterMs: zNum.default(60_000),
      batchSize: zNum.default(100),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const ScheduledTasksConfig = z.object({
  enabled: zBool.default(true),
  pollIntervalMs: zNum.default(15_000),
  maxTasksPerPoll: zNum.default(50),
  leaseDurationMs: zNum.default(60_000),
}).passthrough();

const ScheduledTaskRetentionConfig = z.object({
  enabled: zBool.default(true),
  batchSize: zNum.optional(),
  maxBatchesPerRun: zNum.optional(),
  leasesMaxAgeMs: zNum.optional(),
  executionsMaxAgeMs: zNum.optional(),
  deliveryAttemptsMaxAgeMs: zNum.optional(),
}).passthrough();

const ConnectedDeviceEventRetentionConfig = z.object({
  enabled: zBool.default(true),
  batchSize: zNum.default(1_000),
  maxBatchesPerRun: zNum.default(10),
  eventsMaxAgeMs: zNum.default(30 * 24 * 60 * 60 * 1000),
  maxEventsPerDevice: zNum.default(10_000),
}).passthrough();

const ConnectedDeviceMqttConfig = z.object({
  enabled: zBool.default(false),
  provider: z.enum(["mosquitto", "azure_event_grid"]).default("mosquitto"),
  internalBrokerUrl: z.string().default(""),
  publicBrokerUrl: z.string().default(""),
  topicRoot: z.string().regex(/^[a-z0-9][a-z0-9/_-]{0,127}$/).default("gaia/v1"),
  keepAliveSeconds: zNum.pipe(z.number().int().min(5).max(300)).default(30),
  sessionExpirySeconds: zNum.pipe(z.number().int().min(0).max(86_400)).default(3_600),
  maximumPacketBytes: zNum.pipe(z.number().int().min(16_384).max(8 * 1024 * 1024)).default(262_144),
  tlsCaPath: z.string().default(""),
  gateway: z.object({
    clientId: z.string().min(1).max(128).default("gaia-gateway"),
    subscriptionGroup: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).default("gaia-connected-device-gateways-v1"),
    username: z.string().max(256).default(""),
    password: z.string().max(4_096).default(""),
  }).passthrough().default({
    clientId: "gaia-gateway",
    subscriptionGroup: "gaia-connected-device-gateways-v1",
    username: "",
    password: "",
  }),
  provisioning: z.object({
    provider: z.enum(["mosquitto_dynamic_security", "azure_event_grid_arm"]).default("mosquitto_dynamic_security"),
    adminUsername: z.string().max(256).default(""),
    adminPassword: z.string().max(4_096).default(""),
  }).passthrough().default({
    provider: "mosquitto_dynamic_security",
    adminUsername: "",
    adminPassword: "",
  }),
  azureEventGrid: z.object({
    namespaceResourceId: z.string().max(512).default(""),
    endpoint: z.string().max(512).default(""),
    certificateValidityDays: zNum.pipe(z.number().int().min(1).max(365)).default(90),
    gatewayManagedIdentityClientId: z.string().max(128).default(""),
    provisionerManagedIdentityClientId: z.string().max(128).default(""),
  }).passthrough().default({
    namespaceResourceId: "",
    endpoint: "",
    certificateValidityDays: 90,
    gatewayManagedIdentityClientId: "",
    provisionerManagedIdentityClientId: "",
  }),
}).passthrough().superRefine((value, context) => {
  if (!value.enabled)
    return;

  const brokerUrls: ReadonlyArray<{ path: string[]; url: string }> = value.provider === "azure_event_grid"
    ? [{ path: ["azureEventGrid", "endpoint"], url: value.azureEventGrid.endpoint }]
    : [
      { path: ["internalBrokerUrl"], url: value.internalBrokerUrl },
      { path: ["publicBrokerUrl"], url: value.publicBrokerUrl },
    ];

  for (const { path, url } of brokerUrls) {
    try {
      const parsed = new URL(url);

      if (!(["mqtt:", "mqtts:", "ws:", "wss:"] as string[]).includes(parsed.protocol)) {
        context.addIssue({ code: "custom", path, message: "MQTT broker URL must use mqtt, mqtts, ws, or wss" });
      }

      if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        context.addIssue({
          code: "custom",
          path,
          message: "MQTT broker URL must not contain credentials, query parameters, or a fragment",
        });
      }
    } catch {
      context.addIssue({ code: "custom", path, message: "MQTT broker URL is required when MQTT is enabled" });
    }
  }

  if (value.provider === "mosquitto") {
    if (value.provisioning.provider !== "mosquitto_dynamic_security") {
      context.addIssue({
        code: "custom",
        path: ["provisioning", "provider"],
        message: "Mosquitto requires the dynamic-security provisioner"
      });
    }

    if (!value.gateway.username || !value.gateway.password) {
      context.addIssue({
        code: "custom",
        path: ["gateway"],
        message: "MQTT gateway credentials are required when MQTT is enabled"
      });
    }

    if (!value.provisioning.adminUsername || !value.provisioning.adminPassword) {
      context.addIssue({
        code: "custom",
        path: ["provisioning"],
        message: "MQTT provisioning credentials are required when MQTT is enabled"
      });
    }
  } else {
    if (value.provisioning.provider !== "azure_event_grid_arm") {
      context.addIssue({
        code: "custom",
        path: ["provisioning", "provider"],
        message: "Azure Event Grid requires the ARM credential provisioner"
      });
    }

    if (!/^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.EventGrid\/namespaces\/[^/]+$/i.test(value.azureEventGrid.namespaceResourceId)) {
      context.addIssue({
        code: "custom",
        path: ["azureEventGrid", "namespaceResourceId"],
        message: "Azure Event Grid namespace resource ID is required"
      });
    }

    try {
      const endpoint = new URL(value.azureEventGrid.endpoint);

      if (!(["mqtts:", "wss:"] as string[]).includes(endpoint.protocol)) {
        context.addIssue({
          code: "custom",
          path: ["azureEventGrid", "endpoint"],
          message: "Azure Event Grid requires mqtts or wss"
        });
      }
    } catch {
      // The shared broker URL validation above reports the malformed endpoint.
    }

    if (value.maximumPacketBytes > 524_288) {
      context.addIssue({
        code: "custom",
        path: ["maximumPacketBytes"],
        message: "Azure Event Grid MQTT packets cannot exceed 512 KiB"
      });
    }

    if (value.sessionExpirySeconds > 28_800) {
      context.addIssue({
        code: "custom",
        path: ["sessionExpirySeconds"],
        message: "Azure Event Grid MQTT sessions cannot exceed eight hours"
      });
    }
  }
});

const ConnectedDeviceArtifactConfig = z.object({
  inlineThresholdBytes: zNum.pipe(z.number().int().min(0).max(1024 * 1024)).default(32_768),
  chunkBytes: zNum.pipe(z.number().int().min(4_096).max(1024 * 1024)).default(131_072),
  transferTtlSeconds: zNum.pipe(z.number().int().min(30).max(3_600)).default(600),
  maximumConcurrentPerDevice: zNum.pipe(z.number().int().min(1).max(16)).default(2),
}).passthrough();

const ConnectedDevicesConfig = z.object({
  enrollment: z.object({
    redeemRateLimit: zNum.pipe(z.number().int().min(1).max(1_000)).default(20),
  }).passthrough().optional(),
  mqtt: ConnectedDeviceMqttConfig.optional(),
  artifacts: ConnectedDeviceArtifactConfig.optional(),
  events: z.object({
    maxPayloadBytes: zNum.default(16_384),
  }).passthrough().optional(),
  eventEvaluation: z.object({
    pollIntervalMs: zNum.pipe(z.number().int().positive()).default(500),
    batchSize: zNum.pipe(z.number().int().positive().max(500)).default(50),
    leaseDurationMs: zNum.pipe(z.number().int().min(1_000)).default(60_000),
  }).passthrough().optional(),
  liveness: z.object({
    heartbeatIntervalMs: zNum.default(25_000),
    sweepIntervalMs: zNum.default(60_000),
    offlineGraceMs: zNum.default(90_000),
    leaseDurationMs: zNum.default(120_000),
  }).passthrough().optional(),
  media: z.object({
    enabled: zBool.default(true),
    uploadMode: z.literal("backend_proxy").default("backend_proxy"),
    maxImageBytes: zNum.default(5 * 1024 * 1024),
    allowedMimeTypes: z.array(z.string()).default(["image/jpeg", "image/png"]),
    maxUploadsPerMinute: zNum.default(10),
  }).passthrough().optional(),
}).passthrough();

const RealtimeMediaConfigBase = z.object({
  enabled: zBool.default(false),
  provider: z.literal("livekit").default("livekit"),
  deployment: z.enum(["self_hosted", "cloud"]).default("self_hosted"),
  apiUrl: z.string().max(512).default(""),
  websocketUrl: z.string().max(512).default(""),
  webhookPublicUrl: z.string().max(512).default(""),
  allowInsecureClusterEndpoints: zBool.default(false),
  apiKey: z.string().max(256).default(""),
  apiSecret: z.string().max(4_096).default(""),
  providerRequestTimeoutSeconds: zNum.pipe(z.number().int().min(1).max(30)).default(5),
  sessionLeaseSeconds: zNum.pipe(z.number().int().min(10).max(600)).default(60),
  maximumSessionSeconds: zNum.pipe(z.number().int().min(30).max(86_400)).default(1_800),
  recordingMaximumSeconds: zNum.pipe(z.number().int().min(30).max(86_400)).default(1_800),
  recordingFinalizationSeconds: zNum.pipe(z.number().int().min(15).max(900)).default(120),
  recordingMaximumBytes: zNum.pipe(z.number().int().min(1_048_576).max(10_737_418_240)).default(1_073_741_824),
  ffprobePath: z.string().min(1).max(1_024).default("ffprobe"),
  maximumConcurrentSessionsPerUser: zNum.pipe(z.number().int().min(1).max(32)).default(4),
  maximumViewersPerSession: zNum.pipe(z.number().int().min(1).max(100)).default(8),
  viewerTokenTtlSeconds: zNum.pipe(z.number().int().min(30).max(900)).default(120),
  stagingProvider: z.enum(["s3", "azure"]).default("s3"),
  staging: z.object({
    bucketOrContainer: z.string().max(255).default(""),
    endpoint: z.string().max(512).default(""),
    region: z.string().max(80).default("us-east-1"),
    accessKey: z.string().max(512).default(""),
    secretKey: z.string().max(4_096).default(""),
    accountName: z.string().max(255).default(""),
    accountKey: z.string().max(4_096).default(""),
    forcePathStyle: zBool.default(false),
    tlsCaPath: z.string().max(1_024).default(""),
  }).passthrough().default({
    bucketOrContainer: "",
    endpoint: "",
    region: "us-east-1",
    accessKey: "",
    secretKey: "",
    accountName: "",
    accountKey: "",
    forcePathStyle: false,
    tlsCaPath: "",
  }),
  visionEnabled: zBool.default(false),
  visionModel: z.string().max(255).default("openai/gpt-6-astra"),
  analysisMaximumSeconds: zNum.pipe(z.number().int().min(30).max(900)).default(120),
}).passthrough();

type RealtimeMediaConfiguration = z.infer<typeof RealtimeMediaConfigBase>;

const RealtimeMediaConfig = RealtimeMediaConfigBase.superRefine(validateRealtimeMediaConfiguration);

function validateRealtimeMediaConfiguration(value: RealtimeMediaConfiguration, context: z.RefinementCtx): void {
  if (!value.enabled)
    return;

  validateRealtimeMediaUrls(value, context);
  validateRealtimeMediaCredentials(value, context);
  validateRealtimeMediaStaging(value, context);
}

function validateRealtimeMediaUrls(value: RealtimeMediaConfiguration, context: z.RefinementCtx): void {
  const urls: Array<{ path: string; value: string; protocols: readonly string[] }> = [
    { path: "apiUrl", value: value.apiUrl, protocols: ["http:", "https:"] },
    { path: "websocketUrl", value: value.websocketUrl, protocols: ["ws:", "wss:"] },
    { path: "webhookPublicUrl", value: value.webhookPublicUrl, protocols: ["http:", "https:"] },
  ];

  for (const item of urls) {
    try {
      const parsed = new URL(item.value);

      if (!item.protocols.includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error("invalid realtime media URL");
      }

      if (value.deployment === "cloud" && !["https:", "wss:"].includes(parsed.protocol)) {
        context.addIssue({ code: "custom", path: [item.path], message: "LiveKit Cloud requires TLS URLs" });
      }
    } catch {
      context.addIssue({
        code: "custom",
        path: [item.path],
        message: "A valid realtime media URL is required when enabled"
      });
    }
  }
}

function validateRealtimeMediaCredentials(value: RealtimeMediaConfiguration, context: z.RefinementCtx): void {
  if (!value.apiKey || !value.apiSecret) {
    context.addIssue({
      code: "custom",
      path: ["apiKey"],
      message: "LiveKit API credentials are required when realtime media is enabled"
    });
  }

  if (value.maximumSessionSeconds < value.sessionLeaseSeconds) {
    context.addIssue({
      code: "custom",
      path: ["maximumSessionSeconds"],
      message: "Maximum session duration must cover at least one lease"
    });
  }

  if (value.providerRequestTimeoutSeconds >= value.sessionLeaseSeconds) {
    context.addIssue({
      code: "custom",
      path: ["providerRequestTimeoutSeconds"],
      message: "Provider request timeout must be shorter than the session lease"
    });
  }
}

function validateRealtimeMediaStaging(value: RealtimeMediaConfiguration, context: z.RefinementCtx): void {
  const staging = value.staging;

  if (!staging.bucketOrContainer) {
    context.addIssue({
      code: "custom",
      path: ["staging", "bucketOrContainer"],
      message: "Realtime media staging destination is required"
    });
  }

  if (value.stagingProvider === "s3" && (!staging.accessKey || !staging.secretKey)) {
    context.addIssue({ code: "custom", path: ["staging"], message: "S3 staging credentials are required" });
  }

  if (value.deployment === "cloud" && value.stagingProvider === "s3" && staging.endpoint) {
    try {
      if (new URL(staging.endpoint).protocol !== "https:")
        throw new Error("insecure staging endpoint");
    } catch {
      context.addIssue({
        code: "custom",
        path: ["staging", "endpoint"],
        message: "Cloud S3 staging requires an HTTPS endpoint"
      });
    }
  }

  if (value.stagingProvider === "azure" && (!staging.accountName || !staging.accountKey)) {
    context.addIssue({ code: "custom", path: ["staging"], message: "Azure staging credentials are required" });
  }

  if (value.stagingProvider === "azure" && staging.endpoint.trim()) {
    context.addIssue({
      code: "custom",
      path: ["staging", "endpoint"],
      message: "Azure realtime media staging does not support custom endpoints",
    });
  }
}

function isKubernetesServiceHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");

  return !normalized.includes(".")
    || normalized.endsWith(".svc")
    || normalized.endsWith(".svc.cluster.local");
}

const UserEventsConfig = z.object({
  deliveryMode: z.enum(['auto', 'direct', 'durable']).default('auto'),
  recoveryPollIntervalMs: zNum.default(750),
  recoveryBatchSize: zNum.default(200),
  claimLeaseDurationMs: zNum
    .pipe(z.number().int().min(1_000))
    .default(30_000),
}).passthrough();

const MaintenanceSchema = z.object({
  enabled: zBool.default(true),
  hostMode: z.enum(['inline', 'dedicated-worker']).default('inline'),
  runOnStartup: zBool.default(true),
  intervalMs: zNum.default(3_600_000),
  lock: z.object({
    enabled: zBool.default(true),
    ttlMs: zNum.pipe(z.number().int().min(1_000)).optional(),
    keyPrefix: z.string().optional(),
  }).passthrough().optional(),
  tasks: z.object({
    runs: z.object({
      retention: RunRetentionConfig.optional(),
    }).passthrough().optional(),
    scheduledTasks: z.object({
      retention: ScheduledTaskRetentionConfig.optional(),
    }).passthrough().optional(),
    media: z.object({
      orphanCleanup: z.object({
        enabled: zBool.default(true),
        gracePeriodMs: zNum.pipe(z.number().int().min(60_000)).default(86_400_000),
        batchSize: zNum.pipe(z.number().int().min(1).max(500)).default(100),
        maxBatchesPerRun: zNum.pipe(z.number().int().min(1).max(100)).default(5),
      }).passthrough().optional(),
    }).passthrough().optional(),
    connectedDevices: z.object({
      eventRetention: ConnectedDeviceEventRetentionConfig.optional(),
      artifactCleanup: z.object({
        enabled: zBool.default(true),
        batchSize: zNum.pipe(z.number().int().min(1).max(1_000)).default(100),
      }).passthrough().optional(),
    }).passthrough().optional(),
    auth: z.object({
      passkeyMetadataSync: z.object({
        enabled: zBool.default(true),
      }).passthrough().optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const ObjectStorageSchema = z.object({
  enabled: zBool.default(false),
  provider: z.enum(["azure", "filesystem"]).default("filesystem"),
  maxGeneratedVideoBytes: zNum.pipe(z.number().int().positive().safe()).default(128 * 1024 ** 2),
  maxVideoUploadBytes: zNum.pipe(z.number().int().positive().max(1024 ** 3)).default(1024 ** 3),
  maxAudioUploadBytes: zNum.pipe(z.number().int().positive().max(1024 ** 3)).default(256 * 1024 ** 2),
  maxAudioDurationSeconds: zNum.pipe(z.number().int().positive().max(28800)).default(7200),
  maxAudioRecordingSeconds: zNum.pipe(z.number().int().positive().max(1200)).default(120),
  uploadStagingDirectory: z.string().optional(),
  maxInputMediaBytes: zNum.default(25 * 1024 * 1024),
  mediaFetchTimeoutMs: zNum.default(30_000),
  upload: z.object({
    leaseDurationMs: zNum.pipe(z.number().int().min(5_000).max(3_600_000)).default(120_000),
    contentionWaitMs: zNum.pipe(z.number().int().min(0).max(600_000)).default(30_000),
    pollIntervalMs: zNum.pipe(z.number().int().min(25).max(5_000)).default(200),
  }).passthrough().prefault({}),
  delivery: z.object({
    signedUrlTtlSeconds: zNum.pipe(z.number().int().min(60).max(86_400)).default(3_600),
    signingKey: z.string().optional(),
  }).passthrough().prefault({}),
  filesystem: z.object({
    rootDirectory: z.string().default("./data/blobs"),
    bucketName: z.string().default("private"),
  }).passthrough().prefault({}),
  azure: z.object({
    mode: z.enum(["cloud", "azurite", "recovery-owned"]).default("cloud"),
    accountName: z.string().optional(),
    accountKey: z.string().optional(),
    connectionString: z.string().optional(),
    container: z.string().optional(),
    recoveryOwned: z.object({
      sourceAccount: z.string().regex(/^[a-z0-9]{3,24}$/),
      recipientAccount: z.string().regex(/^[a-z0-9]{3,24}$/),
      role: z.enum(['source', 'recipient']),
      enrollmentId: z.string().check(z.uuid()),
      generation: z.string().regex(/^[1-9][0-9]{0,14}$/),
      writerOrigin: z.string().check(z.url()),
      readOrigin: z.string().check(z.url()),
      containers: z.string().min(3).max(1023),
      allowedReadOrigins: z.string().min(1).max(8192),
      serverCertificateSha256: z.string().regex(/^[a-f0-9]{64}$/),
      tlsCa: z.string().min(1),
      tlsCertificate: z.string().min(1),
      tlsPrivateKey: z.string().min(1),
    }).strict().optional(),
    azurite: z.object({
      blobEndpoint: z.string().url().default("http://127.0.0.1:10000/devstoreaccount1"),
      publicBlobEndpoint: z.string().url().default("http://127.0.0.1:10000/devstoreaccount1"),
    }).passthrough().prefault({}),
  }).passthrough().optional(),
}).passthrough();

const EmailSchema = z.object({
  enabled: zBool.default(false),
  user: z.string().optional(),
  password: z.string().optional(),
  host: z.string().optional(),
  port: zNum.default(587),
  secure: zBool.default(false),
  secret: z.string().optional(),
  features: z.object({
    welcome: z.object({
      enabled: zBool.default(false),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const KnowledgeGraphSchema = z.object({
  enabled: zBool.default(false),
  neo4j: z.object({
    uri: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
  }).passthrough().optional(),
}).passthrough();

const McpSchema = z.object({
  executionMode: z.enum(["in-process", "gateway"]).default("in-process"),
  privateOrigins: z.string().optional(),
  gateway: z.object({ url: z.string(), caFile: z.string(), certFile: z.string(), keyFile: z.string() }).optional(),
  userServers: z.object({ mode: z.enum(["approved-origins", "any-public-https"]).default("approved-origins"), enabled: zBool.default(false), origins: z.string().optional() }).optional(),
  enabled: zBool.default(false),
  configPath: z.string().optional(),
  transports: z.object({
    stdio: z.object({ enabled: zBool.default(false) }).passthrough().default({ enabled: false }),
    remote: z.object({ enabled: zBool.default(false) }).passthrough().default({ enabled: false }),
  }).passthrough().default({ stdio: { enabled: false }, remote: { enabled: false } }),
  env: z.object({
    githubPat: z.string().optional(),
  }).passthrough().default({}),
}).passthrough();

const NewsProviderSchema = z.object({
  apiKey: z.string().optional(),
}).passthrough();

const NewsIntegrationsSchema = z
  .record(z.string(), NewsProviderSchema)
  .default({});

const GithubApp = z.object({
  appSlug: z.string().optional(),
  privateKeyPath: z.string().optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  webhookSecret: z.string().optional(),
  privateKey: z.string().optional(),
  appId: z.string().optional(),
  oauthRedirectUri: z.string().optional(),
}).passthrough();

const IntegrationsSchema = z.object({
  desk: z.object({
    contactWrites: zBool.default(false),
    mailDrafts: zBool.default(false),
    mailOrganization: zBool.default(false),
    mailSend: zBool.default(false),
    fileCreation: zBool.default(false),
    fileChanges: zBool.default(false),
  }).optional(),
  oauthTokenEncryptionKey: z.string().optional(),

  x: Integration.optional(),
  github: Integration.extend({
    app: GithubApp.optional(),
    appProfiles: z.object({
      codeReview: z.lazy(() => GithubAppProfile).optional(),
    }).passthrough().optional(),
  }).optional(),
  spotify: Integration.optional(),
  google: Integration.extend({ enabled: zBool.default(false), returnUris: zStringArray.default([]) }).optional(),
  microsoft: Integration.extend({
    enabled: zBool.default(false), returnUris: zStringArray.default([]),
    tenantId: z.string().regex(/^(common|organizations|consumers|[a-fA-F0-9-]{36})$/).default('common'),
  }).optional(),

  news: NewsIntegrationsSchema.optional(),

  perplexity: z.object({
    apiKey: z.string().trim().default(""),
    apiUrl: z.url({ protocol: /^https$/ }).default("https://api.perplexity.ai"),
  }).strict().optional(),
  tavily: z.object({
    apiKey: z.string().optional(),
    requestTimeoutMs: zNum.pipe(z.number().int().min(1_000).max(120_000)).default(30_000),
  }).passthrough().optional(),
  firecrawl: z.object({ apiKey: z.string().optional() }).passthrough().optional(),

  weather: z.object({
    openWeather: z.object({ apiKey: z.string().optional() }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const ToolsSchema = z.object({
  defaults: z.object({
    enabled: zBool.default(true),
  }).passthrough().default({ enabled: true }),

  capabilities: z.record(z.string(), ToolCapability).default({}),
  puppeteer: z.object({
    requireSandbox: zBool.optional()
      .describe("Require a sandboxed Chromium launch even in production Linux containers."),
    blockedCidrs: z.array(z.union([z.cidrv4(), z.cidrv6()])).optional()
      .describe("Additional IPv4 or IPv6 networks the Puppeteer browser must never contact."),
  }).strict().optional(),
  web: z.object({
    provider: z.enum(["tavily"]).default("tavily"),
    firecrawlFallbackEnabled: zBool.default(false),
    maxProviderCalls: zNum.pipe(z.number().int().nonnegative()).optional(),
    maxEstimatedCostUsd: zNum.pipe(z.number().nonnegative()).optional(),
    retentionDays: zNum.pipe(z.number().int().min(1).max(365)).default(30),
    auditVerifier: z.object({
      model: z.string().trim().regex(/^[^\s/]+\/[^\s]+$/),
      maxTokens: zNum.pipe(z.number().int().positive()).optional(),
      reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    }).strict().optional(),
    estimatedCosts: z.object({
      tavilySearch: zNum.pipe(z.number().nonnegative()).optional(),
      tavilyAdvancedSearch: zNum.pipe(z.number().nonnegative()).optional(),
      tavilyExtract: zNum.pipe(z.number().nonnegative()).optional(),
      firecrawlExtract: zNum.pipe(z.number().nonnegative()).optional(),
    }).strict().optional(),
  }).strict().optional(),
}).passthrough();

const GithubAppProfile = z.object({
  appId: z.string().optional(),
  appSlug: z.string().optional(),
  webhookSecret: z.string().optional(),
  privateKey: z.string().optional(),
  privateKeyPath: z.string().optional(),
}).passthrough().superRefine((profile, ctx) => {
  const hasInlineKey = !isEmptyStringLike(profile.privateKey);
  const hasKeyPath = !isEmptyStringLike(profile.privateKeyPath);

  if (hasInlineKey && hasKeyPath) {
    ctx.addIssue({
      code: "custom",
      path: ["privateKey"],
      message: "Configure only one of privateKey or privateKeyPath",
    });
  }
});

const MemoryRecordLimit = zNum.pipe(z.number().int().positive().max(100));
const MemoryContextCharacterLimit = zNum.pipe(z.number().int().positive().max(32_768));
const MemorySearchResultLimit = zNum.pipe(z.number().int().positive().max(20));
const MemorySearchQueryLimit = zNum.pipe(z.number().int().positive().max(512));
const MemoryCandidateLimit = zNum.pipe(z.number().int().positive().max(1_000));
const MemoryPositiveInteger = zNum.pipe(z.number().int().positive());

const MemorySchema = z.object({
  consolidation: z.object({
    enabled: zBool.default(false),
    model: z.string().nullish(),
    hostMode: z.enum(['inline','dedicated-worker']).default('inline'),
    dailyLimit: MemoryPositiveInteger.default(100),
    shadow: zBool.default(false),
    pollIntervalMs: MemoryPositiveInteger.default(30000),
  }).strict().optional(),
  context: z.object({
    enabled: zBool.default(true),
    fullSetMaxRecords: MemoryRecordLimit.default(20),
    fullSetMaxCharacters: MemoryContextCharacterLimit.default(8_192),
    baselineMaxRecords: MemoryRecordLimit.default(8),
    baselineMaxCharacters: MemoryContextCharacterLimit.default(4_096),
  }).passthrough().optional(),
  search: z.object({
    defaultResults: MemorySearchResultLimit.default(8),
    maxResults: MemorySearchResultLimit.default(20),
    maxQueryCharacters: MemorySearchQueryLimit.default(512),
    lexicalCandidates: MemoryCandidateLimit.default(24),
    semanticCandidates: MemoryCandidateLimit.default(24),
    minSemanticSimilarity: zNum.pipe(z.number().min(-1).max(1)).default(0.35),
    semantic: z.object({
      mode: z.enum(["auto", "required", "disabled"]).default("auto"),
      model: z.string().default("openai/text-embedding-3-small"),
    }).passthrough().optional(),
  }).passthrough().optional(),
  indexing: z.object({
    enabled: zBool.default(true),
    hostMode: z.enum(["inline", "dedicated-worker"]).default("inline"),
    pollIntervalMs: MemoryPositiveInteger.default(5_000),
    batchSize: MemoryCandidateLimit.default(50),
    leaseDurationMs: MemoryPositiveInteger.default(60_000),
    maxAttempts: MemoryPositiveInteger.default(8),
  }).passthrough().optional(),
}).passthrough();

const ConversationRecallPositiveInteger = zNum.pipe(z.number().int().positive());
const ConversationRecallCandidateLimit = ConversationRecallPositiveInteger.pipe(z.number().max(1_000));
const ConversationRecallSchema = z.object({
  enabled: zBool.default(false),
  userDefaultEnabled: zBool.default(true),
  chunking: z.object({
    targetTokens: ConversationRecallPositiveInteger.default(600),
    maximumTokens: ConversationRecallPositiveInteger.default(900),
    overlapTokens: zNum.pipe(z.number().int().nonnegative()).default(150),
    maximumTurns: ConversationRecallPositiveInteger.default(8),
    version: ConversationRecallPositiveInteger.default(2),
    projectionSchemaVersion: ConversationRecallPositiveInteger.default(2),
    extractionPolicyVersion: ConversationRecallPositiveInteger.default(1),
  }).passthrough().optional(),
  search: z.object({
    defaultResults: ConversationRecallPositiveInteger.pipe(z.number().max(10)).default(5),
    maxResults: ConversationRecallPositiveInteger.pipe(z.number().max(10)).default(10),
    maxQueryCharacters: ConversationRecallPositiveInteger.pipe(z.number().max(512)).default(512),
    lexicalCandidates: ConversationRecallCandidateLimit.default(24),
    semanticCandidates: ConversationRecallCandidateLimit.default(24),
    minSemanticSimilarity: zNum.pipe(z.number().min(-1).max(1)).default(0.4),
    rrfK: ConversationRecallPositiveInteger.default(60),
    lexicalWeight: zNum.pipe(z.number().nonnegative()).default(1),
    semanticWeight: zNum.pipe(z.number().nonnegative()).default(1),
    maxExcerptTokens: ConversationRecallPositiveInteger.default(1_000),
    maxTotalTokens: ConversationRecallPositiveInteger.default(4_000),
    maxSerializedResultTokens: ConversationRecallPositiveInteger.default(6_000),
    semantic: z.object({
      mode: z.enum(["disabled", "auto", "required"]).default("auto"),
      model: z.string().default("openai/text-embedding-3-small"),
    }).passthrough().optional(),
  }).passthrough().optional(),
  indexing: z.object({
    enabled: zBool.default(true),
    hostMode: z.enum(["inline", "dedicated-worker", "disabled"]).default("inline"),
    pollIntervalMs: ConversationRecallPositiveInteger.default(5_000),
    batchSize: ConversationRecallCandidateLimit.default(25),
    leaseDurationMs: ConversationRecallPositiveInteger.default(60_000),
    maxAttempts: ConversationRecallPositiveInteger.default(8),
    backfillBatchSize: ConversationRecallCandidateLimit.default(250),
  }).passthrough().optional(),
  recap: z.object({
    enabled: zBool.default(false),
    model: z.string().default("openai/gpt-6-astra"),
    maximumConversations: ConversationRecallPositiveInteger.pipe(z.number().max(10)).default(10),
    maximumInputTokens: ConversationRecallPositiveInteger.default(24_000),
    maximumOutputTokens: ConversationRecallPositiveInteger.default(4_000),
    maximumSerializedResultTokens: ConversationRecallPositiveInteger.default(6_000),
    requestTimeoutMs: ConversationRecallPositiveInteger.default(60_000),
  }).passthrough().optional(),
}).passthrough();

const CodeReviewPositiveInteger = zNum.pipe(z.number().int().positive());
const CodeReviewLeaseDuration = zNum.pipe(z.number().int().min(1_000));
const CodeReviewSchema = z.object({
  enabled: zBool.default(false),
  appProfile: z.string().default("codeReview"),
  oidc: z.object({
    issuer: z.string().default("https://token.actions.githubusercontent.com"),
    audience: z.string().default("gaia-code-review"),
    approvedWorkflows: z.array(z.object({
      ref: z.string(),
    }).strict()).max(20).optional(),
    clockToleranceSeconds: zNum.pipe(z.number().int().nonnegative().max(300)).default(30),
  }).strict().prefault({}),
  worker: z.object({
    hostMode: z.enum(["inline", "dedicated-worker", "disabled"]).default("inline"),
    pollIntervalMs: CodeReviewPositiveInteger.default(2_000),
    leaseDurationMs: CodeReviewLeaseDuration.default(120_000),
    maxAttempts: CodeReviewPositiveInteger.default(5),
    batchSize: CodeReviewPositiveInteger.pipe(z.number().max(50)).default(5),
  }).passthrough().prefault({}),
  defaults: z.object({
    mode: z.enum(["advisory", "blocking"]).default("advisory"),
    model: z.string().default("openai/gpt-6-astra"),
    evidenceMode: z.enum(["refetch", "encrypted-snapshot"]).default("refetch"),
    verifier: z.enum(["required-for-blocking", "always", "disabled"]).default("required-for-blocking"),
  }).passthrough().prefault({}),
  limits: z.object({
    maximumChangedFiles: CodeReviewPositiveInteger.default(500),
    maximumFileBytes: CodeReviewPositiveInteger.default(1_048_576),
    maximumFetchedSourceBytes: CodeReviewPositiveInteger.default(52_428_800),
    maximumChangedLines: CodeReviewPositiveInteger.default(100_000),
    maximumEvidenceTokensPerWorkUnit: CodeReviewPositiveInteger.default(32_000),
    maximumFilesPerWorkUnit: CodeReviewPositiveInteger.pipe(z.number().max(100)).default(20),
    maximumAgentAttempts: CodeReviewPositiveInteger.pipe(z.number().max(2)).default(2),
    maximumAgentOutputTokens: CodeReviewPositiveInteger.pipe(z.number().max(16_384)).default(16_384),
    maximumFindings: CodeReviewPositiveInteger.default(100),
    maximumInlineComments: CodeReviewPositiveInteger.pipe(z.number().max(50)).default(50),
    maximumRepositoryInstructionBytes: CodeReviewPositiveInteger.default(65_536),
    maximumRepositoryInstructionTotalBytes: CodeReviewPositiveInteger.default(262_144),
    maximumRepositoryInstructionDepth: CodeReviewPositiveInteger.pipe(z.number().max(128)).default(32),
    maximumRepositoryInstructionCandidates: CodeReviewPositiveInteger.pipe(z.number().max(2_000)).default(512),
    maximumReportInputTokens: CodeReviewPositiveInteger.default(24_000),
    maximumReviewBodyCharacters: CodeReviewPositiveInteger.pipe(z.number().max(65_535)).default(60_000),
    maximumSuggestionLines: CodeReviewPositiveInteger.pipe(z.number().max(100)).default(20),
    maximumSuggestionBytes: CodeReviewPositiveInteger.default(8_192),
  }).passthrough().prefault({}),
  publication: z.object({
    dryRun: zBool.default(false),
  }).passthrough().prefault({}),
  testing: z.object({
    failAfterCheckCreation: zBool.default(false),
    failAfterReviewCreation: zBool.default(false),
  }).passthrough().prefault({}),
}).passthrough();

const ToolApprovalsSchema = z.object({
  enabled: zBool.default(true),
  providerContinuationEncryptionKey: z.string().default(""),
  parallelToolCalls: z.object({
    enabled: zBool.default(true),
  }).passthrough().default({ enabled: true }),
  functions: z.record(
    z.string(),
    z.object({
      mode: z.enum(["allow", "always"]).default("allow"),
      approvalCategory: z.string().optional(),
      summary: z.string().optional(),
    }).passthrough()
  ).default({}),
}).passthrough();

const ComputeSchema = z.object({
  azure: z.object({
    aci: z.object({
      subscriptionId: z.string().optional(),
      resourceGroup: z.string().optional(),
      region: z.string().optional(),
      registry: z.object({
        acrLoginServer: z.string().optional(),
        acrUsername: z.string().optional(),
        acrPassword: z.string().optional(),
      }).passthrough().optional(),
      fileShare: z.object({
        accountName: z.string().optional(),
        accountKey: z.string().optional(),
        connectionString: z.string().optional(),
        shareName: z.string().optional(),
        url: z.string().optional(),
      }).passthrough().optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();

const WorkspaceExecutorSchema = z.object({
  enabled: zBool.default(false),
  provider: z.literal("docker").default("docker"),
  image: z.string().default("gaia-workspace-executor:latest"),
  guiImage: z.string().default("gaia-workspace-executor-gui:latest"),
  vncBindAddress: z.union([z.ipv4(), z.ipv6()]).default('127.0.0.1'),
  jwtSecret: z.string().optional(),
  callbackHttpUrl: z.string().url().refine(value => value.startsWith('http://') || value.startsWith('https://'), {
    message: 'workspace executor callback HTTP URL must use http or https',
  }).default('http://host.docker.internal:3001/api/v1'),
  callbackWebSocketUrl: z.string().url().refine(value => value.startsWith('ws://') || value.startsWith('wss://'), {
    message: 'workspace executor callback WebSocket URL must use ws or wss',
  }).default('ws://host.docker.internal:3001/runner'),
  tokenGraceSeconds: zNum.pipe(z.number().int().min(30).max(3600)).default(300),
  durable: z.object({
    enabled: zBool.default(false),
    accessTokenSeconds: zNum.pipe(z.number().int().min(60).max(3600)).default(3600),
    reconciliationIntervalMs: zNum.pipe(z.number().int().min(5_000)).default(30_000),
    startupTimeoutMs: zNum.pipe(z.number().int().min(10_000).max(1_800_000)).default(600_000),
  }).default({ enabled: false, accessTokenSeconds: 3600, startupTimeoutMs: 600_000, reconciliationIntervalMs: 30_000 }),
  artifacts: z.object({
    maxFiles: zNum.pipe(z.number().int().min(1).max(100)).default(20),
    maxFileBytes: zNum.pipe(z.number().int().min(1).max(1_073_741_824)).default(104_857_600),
    maxTotalBytes: zNum.pipe(z.number().int().min(1).max(5_368_709_120)).default(262_144_000),
    uploadTimeoutMs: zNum.pipe(z.number().int().min(1_000).max(900_000)).default(120_000),
    stagingRetentionMs: zNum.pipe(z.number().int().min(60_000).max(604_800_000)).default(86_400_000),
  }).default({
    maxFiles: 20,
    maxFileBytes: 104_857_600,
    maxTotalBytes: 262_144_000,
    uploadTimeoutMs: 120_000,
    stagingRetentionMs: 86_400_000,
  }),
}).passthrough().superRefine((workspaceExecutor, context) => {
  if (workspaceExecutor.enabled && !workspaceExecutor.jwtSecret?.trim()) {
    context.addIssue({
      code: "custom",
      path: ["jwtSecret"],
      message: "enabled workspace execution requires workspace-executor.jwtSecret",
    });
  }
  if (workspaceExecutor.artifacts.maxTotalBytes < workspaceExecutor.artifacts.maxFileBytes) {
    context.addIssue({
      code: "custom",
      path: ['artifacts', 'maxTotalBytes'],
      message: 'workspace artifact total-byte limit must be at least the per-file limit',
    });
  }
});

const AzureSupportedApiSchema = z.enum([
  "responses",
  "messages",
  "chat_completions",
]);

const AzureConnectionName = z.string().min(1).refine(name => name === name.trim(), {
  message: "Azure connection names cannot start or end with whitespace",
});

const AzureConnectionEndpoint = z.string().trim().refine(value => {
  const url = URL.parse(value);

  return url !== null && ["https:", "http:"].includes(url.protocol)
    && !url.username && !url.password && !value.includes("?") && !value.includes("#");
}, { message: "Expected an HTTP(S) base URL without credentials, query, or fragment" });

const AzureDeploymentSchema = z
  .object({
    connection: AzureConnectionName.optional(),
    template: z.string().optional(),
    deploymentName: z.string().optional(),
    enabled: z.boolean().optional(),

    displayName: z.string().optional(),
    supportsTools: z.boolean().optional(),
    supportedApis: z.array(AzureSupportedApiSchema).optional(),
    api: AzureSupportedApiSchema.optional(),
    maxContextLength: z.number().optional(),
    maxOutputTokens: z.number().optional(),
    defaultSettings: z.any().optional(),
  })
  .passthrough();

const AzureLlmProviderSchema = Enabled.extend({
  project: z.object({
    endpoint: z.string().optional(),
    apiKey: z.string().optional(),
  }).passthrough().optional(),
  connections: z.record(AzureConnectionName, z.object({
    endpoint: AzureConnectionEndpoint,
    apiKey: z.string().trim().min(1),
  })).optional(),
  endpoints: z.record(z.string(), AzureEndpoint).optional(),
  deployments: z.record(z.string(), AzureDeploymentSchema).optional(),
}).loose().superRefine(({ project, connections, deployments }, ctx) => {
  if (project && connections) {
    ctx.addIssue({ code: "custom", path: ["connections"], message: "Configure either project or connections" });
  }

  const names = Object.keys(connections ?? {});

  for (const [id, deployment] of Object.entries(deployments ?? {})) {
    if (deployment.enabled === false) continue;

    const name = deployment.connection;
    if (name ? !names.includes(name) : connections && names.length !== 1) {
      ctx.addIssue({
        code: "custom",
        path: ["deployments", id, "connection"],
        message: name ? "Unknown Azure connection" : "Select an Azure connection for this deployment",
      });
    }
  }
}).transform(azure => {
  // Preserve environment-only single-resource installations without introducing an
  // implicit project into the YAML layers that operators override with connections.
  if (azure.connections) return azure;

  const endpoint = process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT;
  const apiKey = process.env.AZURE_FOUNDRY_PROJECT_API_KEY;
  return endpoint || apiKey ? { ...azure, project: { endpoint, apiKey, ...azure.project } } : azure;
});

const VertexLocation = z.union([z.literal(''), z.string().trim().regex(/^[a-z][a-z0-9-]{0,62}$/)]);
const VertexBucket = z.union([z.literal(''), z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/)]);
const VertexConnection = z.object({
  project: z.union([z.literal(''), z.string().trim().regex(/^[a-z0-9][a-z0-9.:-]{0,127}$/)]).optional(),
  location: VertexLocation.optional(),
  stagingBucket: VertexBucket.optional(),
}).strict();

const LlmProvidersSchema = z.object({
  vertex: Enabled.strict().optional(),
  meta: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  openai: Enabled.extend({
    apiKey: z.string().optional(),
    audioSegmentSeconds: zNum.pipe(z.number().int().min(60).max(900)).optional(),
    videoUnderstanding: z.object({
      maxHostedVideoBytes: zNum.pipe(z.number().int().positive().max(500_000_000)).optional(),
      allowedExecutionModes: z.array(z.enum(['client', 'server'])).min(1).max(2),
      defaultExecutionMode: z.enum(['client', 'server']).optional(),
      hostedFileExpirySeconds: zNum.pipe(z.number().int().min(3600).max(2592000)).optional(),
    }).strict().optional(),
  }).passthrough().optional(),
  anthropic: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),

  azure: AzureLlmProviderSchema.optional(),

  cerebras: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  cloudflare: Enabled.extend({ accountId: z.string().optional(), aiToken: z.string().optional() }).passthrough().optional(),
  cohere: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  deepseek: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  "foundry-local": Enabled.extend({ endpoint: z.string().optional() }).passthrough().optional(),
  github: Enabled.extend({ pat: z.string().optional() }).passthrough().optional(),
  google: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  groq: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  lambdalabs: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional()
    .describe("Legacy settings for the retired Lambda hosted inference provider. Existing configurations may remove this entry."),
  lmstudio: Enabled.extend({
    baseUrl: LocalProviderBaseUrl.default("http://localhost:1234"),
    apiToken: z.string().default(""),
    defaultContextLength: LocalProviderContextLength.default(8192),
    requestTimeoutMs: LocalProviderRequestTimeout.default(120_000),
    maximumRetries: LocalProviderRetries.default(1),
  }).passthrough().optional(),
  mistral: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  minimax: MiniMaxProvider.optional(),
  empero: EmperoProvider.optional(),
  silkcompute: Enabled.extend({
    apiKey: z.string().trim().default(""),
    apiUrl: z.url({ protocol: /^https$/ }).refine(value => {
      const url = URL.parse(value);
      return url !== null && !url.username && !url.password && !/[?#]/.test(value);
    }, "Expected an HTTPS API base URL without credentials, query or fragment").default("https://api.silkcompute.com"),
  }).strict().refine(provider => !provider.enabled || Boolean(provider.apiKey), {
    path: ["apiKey"], message: "An API key is required when Silk Compute is enabled",
  }).optional(),
  abliteration: Enabled.extend({
    apiKey: z.string().optional(),
    apiUrl: z.url({ protocol: /^https$/ }).default('https://api.abliteration.ai/v1'),
  }).strict().optional(),
  huggingface: Enabled.extend({ apiKey: z.string().optional() }).strict().optional(),
  requesty: Enabled.extend({
    apiKey: z.string().optional(),
    apiUrl: z.url({ protocol: /^https$/ }).default("https://router.requesty.ai/v1"),
    additionalResponsesModels: z.array(z.string().trim().min(1)).default([]),
  }).strict().optional(),
  alibaba: AlibabaWorkspaceProvider.optional(),
  nvidia: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  ollama: Enabled.extend({
    baseUrl: LocalProviderBaseUrl.default("http://localhost:11434"),
    authToken: z.string().default(""),
    defaultContextLength: LocalProviderContextLength.default(4096),
    requestTimeoutMs: LocalProviderRequestTimeout.default(120_000),
    maximumRetries: LocalProviderRetries.default(1),
  }).passthrough().optional(),
  "ollama-cloud": Enabled.extend({
    apiKey: z.string().trim().default(""),
    defaultContextLength: LocalProviderContextLength.default(32_768),
    requestTimeoutMs: LocalProviderRequestTimeout.default(120_000),
    maximumRetries: LocalProviderRetries.default(1),
  }).strict().refine(provider => !provider.enabled || Boolean(provider.apiKey), {
    path: ["apiKey"],
    message: "An API key is required when Ollama Cloud is enabled",
  }).optional(),
  perplexity: Enabled.strict().optional(),
  togetherai: Enabled.extend({ apiKey: z.string().trim().default("") }).strict()
    .refine(provider => !provider.enabled || Boolean(provider.apiKey), {
      path: ["apiKey"],
      message: "An API key is required when Together AI is enabled",
    }).optional(),
  amazon: Enabled.extend({
    region: z.string().regex(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/).default("us-east-2"),
    apiKey: z.string().trim().default(""),
  }).strict().refine(provider => !provider.enabled || Boolean(provider.apiKey), {
    path: ["apiKey"], message: "An API key is required when Amazon Bedrock is enabled",
  }).optional(),
  zai: Enabled.extend({
    apiKey: z.string().trim().default(""),
    apiUrl: z.string().trim().url().refine(value => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
    }, "Expected an HTTPS API base URL without credentials, query or fragment").default("https://api.z.ai/api/paas/v4"),
    requestTimeoutMs: LocalProviderRequestTimeout.default(180_000),
    maximumRetries: LocalProviderRetries.default(1),
  }).strict().refine(provider => !provider.enabled || Boolean(provider.apiKey), {
    path: ["apiKey"], message: "An API key is required when Z.ai is enabled",
  }).optional(),
  opencode: Enabled.extend({
    apiKey: z.string().trim().default(""),
    requestTimeoutMs: LocalProviderRequestTimeout.default(120_000),
    maximumRetries: LocalProviderRetries.default(1),
  }).strict().refine(provider => !provider.enabled || Boolean(provider.apiKey), {
    path: ["apiKey"],
    message: "An API key is required when OpenCode is enabled",
  }).optional(),
  openrouter: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
  xai: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
}).passthrough();

const AzureSpeechResourceName = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);
const AzureMaiTranscriptionModel = z.object({
  enabled: zBool.default(false),
  resource: z.object({
    region: z.string().trim().regex(/^[a-z0-9-]{1,64}$/),
    apiKey: z.string().trim().min(1),
    resourceName: AzureSpeechResourceName.optional(),
  }).optional(),
});

const AiSchema = z.object({
  vertex: VertexConnection.optional(),
  llm: z.object({
    options: z.object({
      maxToolCallIterations: zNum.default(10),
      fallbackOutputTokens: zNum.pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional(),
      execution: z.object({
        // Deprecated compatibility fields. New task admission always uses checkpointed execution.
        enabled: zBool.optional(),
        durableByDefault: zBool.optional(),
        maxToolCallRounds: zNum.pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
        maxDurationMs: zNum.pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
        maximumToolCallRounds: zNum.pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional(),
        maximumDurationMs: zNum.pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional(),
        budget: z.object({
          maxRequests: zNum.pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
          maxAdmissions: zNum.pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
          maxReservedInputTokens: zNum.pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
          maxReservedOutputTokens: zNum.pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
          maxReservedCostMicroUnits: zNum.pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).nullable().optional(),
        }).strict().optional(),
        context: z.object({
          mode: z.enum(['disabled', 'auto']).default('auto'),
          unsupportedContent: z.enum(['pause', 'preserve', 'compact_text']).optional(),
          contextWindowTokens: zNum.pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).optional(),
          triggerRatio: zNum.pipe(z.number().gt(0).lt(1)).default(0.75),
          targetRatio: zNum.pipe(z.number().gt(0).lt(1)).default(0.5),
        }).optional(),
      }).optional(),
    }).passthrough().prefault({}),
    providers: LlmProvidersSchema.optional(),
  }).passthrough().prefault({}),

  embeddings: z.object({
    defaultProfile: z.string().min(1).default("defaultTextRetrieval"),
    requestTimeoutMs: zNum.pipe(z.number().int().min(1_000).max(600_000)).default(30_000),
    generationRetentionDays: zNum.pipe(z.number().int().min(0).max(90)).default(7),
    activationSoakMs: zNum.pipe(z.number().int().min(0).max(86_400_000)).default(0),
    profiles: z.record(
      z.string(),
      z.object({
        model: z.string().regex(/^[a-z0-9-]+\/[A-Za-z0-9._-]+$/),
        dimension: zNum.pipe(z.number().int().positive()),
        modality: z.enum(["text", "image", "multimodal"]).default("text"),
        metric: z.enum(["cosine", "dot_product", "euclidean"]).default("cosine"),
        normalization: z.enum(["provider", "l2"]).default("provider"),
        documentProfile: z.string().min(1).default("retrieval_document"),
        queryProfile: z.string().min(1).default("retrieval_query"),
        profileVersion: zNum.pipe(z.number().int().positive()).default(1),
      }).passthrough()
    ).default({
      defaultTextRetrieval: {
        model: "openai/text-embedding-3-small",
        dimension: 1536,
        modality: "text",
        metric: "cosine",
        normalization: "provider",
        documentProfile: "retrieval_document",
        queryProfile: "retrieval_query",
        profileVersion: 1,
      },
    }),
    features: z.object({
      knowledge: z.string().min(1).default("defaultTextRetrieval"),
      memory: z.string().min(1).default("defaultTextRetrieval"),
      conversationRecall: z.string().min(1).default("defaultTextRetrieval"),
    }).default({
      knowledge: "defaultTextRetrieval",
      memory: "defaultTextRetrieval",
      conversationRecall: "defaultTextRetrieval",
    }),
    indexing: z.object({
      enabled: zBool.default(true),
      hostMode: z.enum(["inline", "dedicated-worker", "disabled"]).default("inline"),
      leaseMs: zNum.pipe(z.number().int().min(1_000).max(3_600_000)).default(120_000),
      batchSize: zNum.pipe(z.number().int().min(1).max(1_000)).default(50),
      pollIntervalMs: zNum.pipe(z.number().int().min(250).max(3_600_000)).default(5_000),
      maxAttempts: zNum.pipe(z.number().int().min(1).max(100)).default(8),
    }).default({
      enabled: true,
      hostMode: "inline",
      leaseMs: 120_000,
      batchSize: 50,
      pollIntervalMs: 5_000,
      maxAttempts: 8
    }),
    providers: z.object({
      openai: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      google: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      cohere: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      vertex: Enabled.extend({ location: VertexLocation.optional() }).strict().optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),

  images: z.object({
    defaultModel: z.string().min(1).default('openai/gpt-image-2.5-flare'),
    editing: z.object({
      enabled: zBool.default(false),
      defaultModel: z.enum(['openai/gpt-image-2', 'openai/gpt-image-2.5-flare', 'openai/gpt-image-2.5-sunburst',
        'openai/gpt-image-2.6-flare', 'openai/gpt-image-2.6-sunburst', 'meta/muse-image-1.0', 'meta/muse-image-2.0', 'bfl/flux-3.1-image', 'alibaba/qwen-image-3.0',
        'requesty/openai/gpt-image-2', 'requesty/azure/openai/gpt-image-1', 'requesty/azure/openai/gpt-image-1.5',
        'requesty/azure/openai/gpt-image-2', 'requesty/azure/mai-image-2.5',
        'requesty/openai/gpt-image-2.5-flare', 'requesty/openai/gpt-image-2.5-sunburst',
        'minimax/MiniMax-H3-Image', 'minimax/MiniMax-H3-Image-Highspeed', 'vidu/viduq2',
        'ideogram/ideogram-4-6', 'ideogram/ideogram-4-5', 'ideogram/ideogram-4', 'ideogram/ideogram-3', 'ideogram/ideogram-2', 'ideogram/ideogram-2a',
        'ideogram/gpt-image-2-5-flare', 'ideogram/gpt-image-2-5-sunburst', 'ideogram/gpt-image-2',
        'ideogram/nano-banana-2', 'ideogram/nano-banana-2-1', 'ideogram/nano-banana-pro'])
        .default('openai/gpt-image-2.5-sunburst'),
      maxInputImages: zNum.pipe(z.number().int().min(1).max(10)).default(4),
      maxOutputImages: zNum.pipe(z.number().int().min(1).max(10)).default(4),
      maxInputBytes: zNum.pipe(z.number().int().min(1024).max(10_485_760)).default(10_485_760),
      maxTotalInputBytes: zNum.pipe(z.number().int().min(1024).max(26_214_400)).default(26_214_400),
      maxInputPixels: zNum.pipe(z.number().int().min(1).max(defaultImageEditLimits.maxInputPixels)).default(defaultImageEditLimits.maxInputPixels),
      timeoutMs: zNum.pipe(z.number().int().min(1000).max(180_000)).default(180_000),
      concurrency: zNum.pipe(z.number().int().min(1).max(2)).default(2),
    }).optional(),
    providers: z.object({
      meta: MetaMediaProvider.passthrough().optional(),
      google: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      alibaba: AlibabaWorkspaceProvider.optional(),
      togetherai: Enabled.extend({ apiKey: z.string().optional() }).strict().optional(),
      vertex: Enabled.extend({ location: VertexLocation.optional() }).strict().optional(),
      requesty: Enabled.extend({
        apiKey: z.string().optional(),
        apiUrl: z.url({ protocol: /^https$/ }).default("https://router.requesty.ai/v1"),
      }).strict().optional(),
      blackforestlabs: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      ideogram: IdeogramProvider.optional(),
      vidu: ViduProvider.optional(),
      minimax: MiniMaxProvider.optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),

  youtube: z.object({
    decipherTimeoutMs: zNum.pipe(z.number().int().min(10).max(30_000)).default(1_000),
  }).strict().optional(),

  music: z.object({
    providers: z.object({
      google: Enabled.extend({ apiKey: z.string().optional() }).strict().optional(),
    }).optional(),
  }).optional(),

  videos: z.object({
    providers: z.object({
      meta: MetaMediaProvider.strict().optional(),
      'sand-ai': Enabled.extend({
        apiKey: z.string().optional(),
        apiUrl: z.url({ protocol: /^https$/ }).default('https://api.sand.ai'),
      }).strict().optional(),
      ideogram: IdeogramProvider.optional(),
      blackforestlabs: Enabled.extend({ apiKey: z.string().optional() }).strict().optional(),
      vidu: ViduProvider.optional(),
      minimax: MiniMaxProvider.optional(),
      togetherai: Enabled.extend({ apiKey: z.string().optional() }).strict().optional(),
      google: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      alibaba: AlibabaWorkspaceProvider.optional(),
      vertex: Enabled.extend({
        veoLocation: VertexLocation.optional(),
        omniLocation: VertexLocation.optional(),
        outputBucket: VertexBucket.optional(),
      }).strict().optional(),
      azure: Enabled.extend({ endpoint: z.string().optional(), apiKey: z.string().optional() }).passthrough().optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),

  speech: z.object({
    enableVoiceCloning: zBool.default(false),
    cloning: z.object({
      maxFileBytes: zNum.pipe(z.number().int().min(1).max(1_073_741_824)).default(10_485_760),
      maxFiles: zNum.pipe(z.number().int().min(1).max(100)).default(3),
      maxTotalBytes: zNum.pipe(z.number().int().min(1).max(1_073_741_824)).default(31_457_280),
    }).strict().optional(),
    live: z.object({
      enabled: zBool.default(false),
      openai: z.object({
        videoEnabled: zBool.default(true)
          .describe('Allow users to share their camera with GPT-Live 1.2 over managed provider WebRTC. Capture starts only on request.'),
        videoStreamFps: zNum.pipe(z.number().int().min(1).max(60)).default(30)
          .describe('Maximum H.264 frame rate for GPT-Live 1.2. Device capabilities and network conditions can lower the actual rate.'),
        includeInputAudio: zBool.default(false)
          .describe('Include up to 15 seconds of caller audio on hosted GPT-Live 1.2 delegations to gpt-6.3-astra.'),
      }).strict().optional(),
      azure: z.object({
        deployment: z.string().trim().max(128).optional(),
        endpoint: z.string().trim().optional(),
        apiKey: z.string().trim().optional(),
      }).strict().optional(),
      google: z.object({
        enabled: zBool.default(false),
        videoEnabled: zBool.default(true),
        thinkingLevel: z.enum(['low', 'medium', 'high']).optional(),
      }).strict().optional(),
      meta: z.object({
        enabled: zBool.default(false)
          .describe('Enable Muse Realtime Voice using ai.llm.providers.meta.apiKey. Meta chat can stay disabled.'),
        endpointingDelayMs: zNum.pipe(z.number().int().min(200).max(1000).multipleOf(200)).default(600)
          .describe('Silence before Muse ends a turn, in milliseconds. Choose 200, 400, 600, 800 or 1000.'),
        maxOutputTokens: z.preprocess(
          value => typeof value === 'string' && !value.trim() ? undefined : value,
          zNum.pipe(z.number().int().positive()).optional(),
        ).describe('Optional maximum tokens per spoken reply. Leave blank to use the Muse default.'),
        responsesModel: z.string().trim().max(128).regex(/^muse-[a-z0-9][a-z0-9._-]*$/).default('muse-ember-1.1')
          .describe('Muse model ID for Meta-hosted Responses delegation. The voice API key needs access to this model.'),
        reasoningEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low')
          .describe('Reasoning effort for Meta-hosted Responses delegation.'),
      }).strict().optional(),
      familiar: z.object({
        enabled: zBool.default(false),
        apiKey: z.string().trim().optional(),
        apiUrl: z.url({ protocol: /^https$/ }).default('https://api.familiar.io/v1'),
      }).strict().optional(),
      clientTransport: z.enum(['websocket', 'webrtc']).default('websocket'),
      websocketFallbackEnabled: zBool.default(true),
      fullCallRecordingEnabled: zBool.default(false),
      sessionMs: zNum.pipe(z.number().int().min(10_000).max(3_600_000)).default(1_800_000),
      idleMs: zNum.pipe(z.number().int().min(5_000).max(120_000)).default(30_000),
      recordingSegmentMs: zNum.pipe(z.number().int().min(1_000).max(60_000)).default(60_000),
      recordingSpoolBytes: zNum.pipe(z.number().int().min(1_048_576).max(67_108_864)).default(16_777_216),
      recordingTotalSpoolBytes: zNum.pipe(z.number().int().min(8_388_608).max(1_073_741_824)).default(268_435_456),
      recordingSpoolDirectory: z.string().min(1).optional(),
      transcriptGroupingMs: zNum.pipe(z.number().int().min(250).max(5_000)).default(1_500),
    }).strict().optional(),
    transcription: z.object({
      maxUploadBytes: zNum.pipe(z.number().int().min(1_048_576).max(262_144_000)).default(26_214_400),
      live: z.object({
        sessionMs: zNum.pipe(z.number().int().min(10_000).max(900_000)).default(900_000),
        idleMs: zNum.pipe(z.number().int().min(5_000).max(120_000)).default(120_000),
        finalizationMs: zNum.pipe(z.number().int().min(1_000).max(30_000)).default(30_000),
      }).optional(),
    }).passthrough().default({ maxUploadBytes: 26_214_400 }),
    providers: z.object({
      empero: EmperoProvider.optional(),
      togetherai: Enabled.extend({ apiKey: z.string().optional() }).strict().optional(),
      meta: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      deepgram: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      elevenlabs: Enabled.extend({ apiKey: z.string().optional() }).passthrough().optional(),
      cohere: Enabled.extend({ apiKey: z.string().optional() }).strict().refine(
        provider => !provider.enabled || !!provider.apiKey?.trim(),
        { message: 'An API key is required when Cohere speech is enabled', path: ['apiKey'] },
      ).optional(),
      minimax: MiniMaxProvider.optional(),
      vertex: Enabled.extend({ location: VertexLocation.optional(), realtimeLocation: VertexLocation.optional() }).strict().optional(),
      polly: z.object({
        accessKeyId: z.string().optional(),
        secretAccessKey: z.string().optional(),
        region: z.string().optional(),
      }).passthrough().optional(),
      azure: Enabled.extend({
        region: z.string().optional(),
        apiKey: z.string().optional(),
        speechToText: z.object({
          resourceName: AzureSpeechResourceName.optional(),
          mai: z.object({
            transcribe25: AzureMaiTranscriptionModel.optional(),
            transcribe2: AzureMaiTranscriptionModel.optional(),
          }).optional(),
          enabled: zBool.default(false),
          requestTimeoutMs: zNum.pipe(z.number().int().min(1_000).max(600_000)).default(120_000),
        }).passthrough().default({ enabled: false, requestTimeoutMs: 120_000 }),
      }).passthrough().optional(),
    }).passthrough().optional(),
  }).passthrough().prefault({}),
}).passthrough();

const WorkflowsConfigSchema = z.object({
  enabled: zBool.default(true),
  historyRetentionDays: zNum.pipe(z.number().int().min(1).max(3650)).default(90),
  defaultProfile: z.enum(['native', 'temporal-self-hosted', 'temporal-cloud']).default('native'),
  pollIntervalMs: zNum.pipe(z.number().int().min(100).max(60_000)).default(1500),
  suspendExternalWrites: zBool.default(false),
  'temporal-self-hosted': WorkflowTemporalProfile.optional(),
  'temporal-cloud': WorkflowTemporalProfile.extend({ tls: zBool.default(true) }).optional(),
}).superRefine((value, ctx) => {
  if (!value.enabled) return;
  if (value.defaultProfile !== 'native' && !value[value.defaultProfile]?.enabled) {
    ctx.addIssue({ code: 'custom', path: [value.defaultProfile, 'enabled'], message: 'The default workflow profile must be enabled' });
  }
});

function validateWorkflowProfiles(
  config: z.infer<typeof WorkflowsConfigSchema> | undefined,
  connectsInline: boolean,
  ctx: z.RefinementCtx,
) {
  if (!config?.enabled) return;
  // Dedicated worker entry points validate credentials when they start the scheduling host.
  const usage = connectsInline ? 'connection' : 'admission';
  for (const id of ['temporal-self-hosted', 'temporal-cloud'] as const) {
    const profile = config[id];
    if (profile?.enabled) checkWorkflowConnection(id, profile, usage, (field, message) => {
      ctx.addIssue({ code: 'custom', path: ['workflows', id, field], message });
    });
  }
}

/*
 * Backend Configuration Schema
 */
export const BackendConfigSchema = z.object({
  service: ServiceSchema.optional(),

  appName: z.string().default("GAIA Framework"),
  nodeEnv: z.string().default("development"),
  port: zNum.default(3001),

  apiBaseUrl: z.string().default("http://localhost:3001"),
  apiBasePath: z.string().default("/api/v1"),
  openapi: z.object({
    enabled: zBool.default(false),
  }).default({ enabled: false }),
  publicApiBaseUrl: z.string().optional(),
  useHttps: zBool.default(false),
  allowedOrigins: z.string().default(""),

  frontendBaseUrl: z.string().default("http://localhost:3000"),
  frontendAllowedUrls: zStringArray.default(["http://localhost:3000"]),
  frontendSuccessUrl: z.string().default("/"),
  frontendRedirectUrl: z.string().default("http://localhost:3000"),

  defaultModel: z.string().default("openai/gpt-6.2-sol"),

  gaiaAccessMode: z.enum(["restricted", "open"]).default("restricted"),
  gaiaAuthEmailEnabled: zBool.default(true),
  gaiaAuthAzureEnabled: zBool.default(true),
  gaiaAuthAppleEnabled: zBool.default(false),

  initialOwnerEmail: z.string().optional(),
  initialOwnerPassword: z.string().optional(),

  runtimeExecutor: RuntimeExecutorSchema,
  runtimeExecutorMode: z.enum(["docker", "aci"]).optional(),
  runtimeExecutorEnabled: zBool.optional(),

  gaiaFrameworkServiceApiKey: z.string().optional(),
  gaiaFrameworkMetricsApiKey: z.string().optional(),

  logging: LoggingSchema.optional(),
  observability: ObservabilitySchema.optional(),
  runtime: RuntimeSchema,
  auth: AuthSchema.optional(),
  database: DatabaseSchema,
  cache: CacheSchema,
  objectStorage: ObjectStorageSchema.optional(),
  email: EmailSchema.optional(),
  knowledgeGraph: KnowledgeGraphSchema.optional(),
  mcp: McpSchema.optional(),
  integrations: IntegrationsSchema.optional(),
  tools: ToolsSchema.optional(),
  adaptiveIdentity: z.object({
    enabled: zBool.default(false),
    model: z.string().nullish(),
    hostMode: z.enum(['inline', 'dedicated-worker']).default('inline'),
    dailyLimit: MemoryPositiveInteger.default(100),
    pollIntervalMs: MemoryPositiveInteger.default(30_000),
    shadow: zBool.default(false),
  }).strict().optional(),
  memory: MemorySchema.optional(),
  conversationNavigation: z.object({
    pins: zBool.default(true),
    paging: zBool.default(true),
    budgetedHistory: zBool.default(true),
    continuation: zBool.default(true),
  }).strict().optional(),
  conversationRecall: ConversationRecallSchema.optional(),
  codeReview: CodeReviewSchema.optional(),
  toolApprovals: ToolApprovalsSchema.optional(),
  compute: ComputeSchema.optional(),
  "workspace-executor": WorkspaceExecutorSchema.optional(),
  'workspace-machines': WorkspaceMachinesSchema.optional(),
  "workspace-execution": z.object({
    desktopStreaming: DesktopStreamingConfig.optional(),
    hostedAzure: AzureHostedComputersSchema.optional(),
    defaultProfile: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
    profiles: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,62}$/).refine(id => !id.startsWith('legacy-'), 'Legacy profile identities are reserved'), z.object({
      provider: z.enum(['docker', 'kubernetes']),
      enabled: zBool.default(true),
      machine: WorkspaceMachineProfileSchema.optional(),
      kubernetes: WorkspaceKubernetesProfileSchema.optional(),
    }).strict().superRefine((profile, context) => {
      if ((profile.provider === 'kubernetes') !== Boolean(profile.kubernetes)) {
        context.addIssue({ code: 'custom', path: ['kubernetes'], message: 'Kubernetes execution requires a matching namespace and pod policy' });
      }
      if (profile.machine && profile.provider !== 'docker') {
        context.addIssue({ code: 'custom', path: ['machine'], message: 'Machine execution requires the Docker engine' });
      }
    })),
  }).strict().superRefine((value, context) => {
    const desktop = value.desktopStreaming;
    if (desktop?.provider === 'livekit' && desktop.profileIds?.some(id => value.profiles[id]?.machine?.guiProfile !== 'gui-v1')) {
      context.addIssue({ code: 'custom', path: ['desktopStreaming', 'profileIds'], message: 'Desktop streaming profiles must refer to configured GUI machine profiles' });
    }
    for (const size of value.hostedAzure ? hostedSizePolicies(value.hostedAzure) : []) {
      const profile = value.profiles[size.profileId];
      if (size.profileId === value.defaultProfile || !profile?.enabled || profile.machine?.architecture !== 'linux/amd64') {
        context.addIssue({ code: 'custom', path: ['hostedAzure', 'profileId'], message: 'Hosted Computers require a separate enabled amd64 machine profile' });
      }
    }
    if (!value.profiles[value.defaultProfile]?.enabled) {
      context.addIssue({ code: 'custom', path: ['defaultProfile'], message: 'Default workspace profile must exist and be enabled' });
    }
  }).optional(),
  ai: AiSchema.prefault({}),
  knowledge: KnowledgeConfigSchema,
  runs: RunsSchema.optional(),
  queues: QueuesConfig.optional(),
  userEvents: UserEventsConfig.optional(),
  connectedDevices: ConnectedDevicesConfig.optional(),
  realtimeMedia: RealtimeMediaConfig.prefault({}),
  voiceMedia: VoiceMediaConfig,
  scheduledTasks: ScheduledTasksConfig.optional(),
  workflows: WorkflowsConfigSchema.optional(),
  delegation: z.object({
    mode: z.enum(['off', 'observe', 'prepare', 'execute']).default('off'),
    workflows: zBool.default(false),
    reminders: zBool.default(false),
    selectedReminders: zBool.default(false),
    resolverImage: z.string().regex(/^(?:disabled|(?:[a-z0-9][a-z0-9._:/-]*@)?sha256:[a-f0-9]{64})$/).default('disabled'),
    releaseActions: z.string().refine(
      (value) => value === 'none' || value.split(',').every((entry) =>
        ['branch', 'apply-patch', 'merge', 'rerun', 'publish', 'dispatch', 'tag', 'draft-release'].includes(entry.trim()),
      ),
      'Choose a comma-separated list of supported release actions or none.',
    ).default('none'),
    releases: zBool.default(false),
    suspendWrites: zBool.default(false),
    planning: z.object({
      enabled: zBool.default(false),
      maxReplansPerProblem: zNum.pipe(z.number().int().min(0).max(10)).default(3),
      shadow: zBool.default(false),
    }).optional(),
    dailyChangeLimit: zNum.pipe(z.number().int().min(0).max(1000)).default(20),
    drafts: zBool.default(false),
    context: zBool.default(false),
  }).optional(),
  proactiveIntelligence: z.object({
    enabled: zBool.default(false),
    shadow: zBool.default(false),
    visibleCategories: insightCategories.default("all"),
    interruptionCategories: insightCategories.default("commitment"),
    memoryEnabled: zBool.default(true),
    deliveryEnabled: zBool.default(true),
    notificationsEnabled: zBool.default(true),
    voiceEnabled: zBool.default(true),
    personalizationEnabled: zBool.default(true),
    actionsEnabled: zBool.default(false),
    githubEnabled: zBool.default(true),
    calendarEnabled: zBool.default(true),
    mailEnabled: zBool.default(true),
    deviceEnabled: zBool.default(true),
    model: z.string().default(""),
    dailyModelLimit: zNum.pipe(z.number().int().min(0).max(1000)).default(100),
    dailyNotificationLimit: zNum.pipe(z.number().int().min(0).max(1000)).default(25),
    reconcileIntervalMs: zNum.pipe(z.number().int().min(1000).max(3600000)).default(60000),
  }).optional(),
  watchers: z.object({
    enabled: zBool.default(true),
    pollIntervalMs: zNum.pipe(z.number().int().min(250).max(3_600_000)).default(15_000),
  }).optional(),
  notifications: NotificationsConfig.optional(),
  maintenance: MaintenanceSchema.optional(),
})
  .passthrough()
  .superRefine((cfg, ctx) => {
    const runtimeExecutorEnabled = cfg.runtimeExecutorEnabled ?? cfg.runtimeExecutor.enabled;
    const runtimeExecutorMode = cfg.runtimeExecutorMode ?? cfg.runtimeExecutor.mode;
    const runtime = cfg.runtime;
    const dedicatedScheduling = cfg.cache.redis.enabled && cfg.queues?.defaultProvider === 'bullmq';
    validateWorkflowProfiles(cfg.workflows, runtime.processRole === 'combined' && !dedicatedScheduling, ctx);

    validateVoiceHostingConfiguration(cfg, ctx);
    if ((['llm', 'embeddings', 'images', 'videos', 'speech'] as const).some(kind => cfg.ai[kind]?.providers?.vertex?.enabled)) {
      for (const field of ['project', 'location'] as const) {
        if (!cfg.ai.vertex?.[field]) ctx.addIssue({ code: 'custom', path: ['ai', 'vertex', field], message: `Set ai.vertex.${field} when enabling a Vertex AI provider.` });
      }
    }
    const desktop = cfg['workspace-execution']?.desktopStreaming;
    const execution = cfg['workspace-execution'];
    if (Object.values(execution?.profiles ?? {}).some(profile => profile.enabled && profile.kubernetes)) {
      const runner = cfg['workspace-executor'];
      if (!runner?.enabled || !runner.durable.enabled || !runner.callbackHttpUrl.startsWith('https://')
          || !runner.callbackWebSocketUrl.startsWith('wss://')) {
        ctx.addIssue({ code: 'custom', path: ['workspace-execution', 'profiles'],
          message: 'Kubernetes workspaces require durable execution and HTTPS/WSS callbacks' });
      }
    }
    if (desktop?.provider === 'livekit') {
      try { desktopRoomConnection(desktop, cfg.realtimeMedia, cfg.voiceMedia); }
      catch { ctx.addIssue({ code: 'custom', path: ['workspace-execution', 'desktopStreaming'],
        message: 'Configure valid LiveKit credentials and TLS endpoints for desktop streaming' }); }
    }
    if (cfg['workspace-execution']?.hostedAzure) {
      const executor = cfg['workspace-executor'];
      if (cfg.database.type !== 'pg' || !cfg['workspace-machines']?.enabled || !executor?.enabled || !executor.durable.enabled
        || !executor.callbackHttpUrl.startsWith('https://') || !executor.callbackWebSocketUrl.startsWith('wss://')) {
        ctx.addIssue({ code: 'custom', path: ['workspace-execution', 'hostedAzure'],
          message: 'Hosted Computers require PostgreSQL, enabled machine management, durable workspaces and TLS callback routes' });
      }
    }

    const clients = cfg.auth?.clients;
    if (clients?.enabledNativeApps.includes('android')) {
      const callbacks = clients.mobile?.android.redirectUris ?? [];
      if (!callbacks.length || callbacks.some(uri => URL.canParse(uri) && new URL(uri).hostname === 'app.example.test')) {
        ctx.addIssue({
          code: 'custom',
          path: ['auth', 'clients', 'mobile', 'android', 'redirectUris'],
          message: 'Android discovery requires explicit callback URLs for the distributed app. Replace the example callback.',
        });
      }
    }

    if (clients?.enabledNativeApps.length) {
      for (const key of ['apiBaseUrl', 'frontendBaseUrl'] as const) {
        const url = URL.canParse(cfg[key]) ? new URL(cfg[key]) : undefined;
        if (url?.protocol !== 'https:' || url.username || url.password || url.href !== url.origin + '/') {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Native app discovery requires a canonical HTTPS origin.',
          });
        }
      }
    }


    const standaloneWorker = runtime.processRole === "worker"
      && cfg.cache.redis.enabled && cfg.queues?.defaultProvider === "bullmq";
    if (runtime.deploymentMode === "standalone" && standaloneWorker && cfg.database.type === "sqlite"
      && (!cfg.database.sqlite?.filename?.trim() || cfg.database.sqlite.filename === ":memory:")) {
      ctx.addIssue({
        code: "custom",
        path: ["database", "sqlite", "filename"],
        message: "Standalone workers require a shared SQLite file or PostgreSQL.",
      });
    }
    if (runtime.deploymentMode === "standalone" && runtime.processRole !== "combined" && !standaloneWorker) {
      ctx.addIssue({
        code: "custom",
        path: ["runtime", "processRole"],
        message: "Standalone APIs require processRole=combined. A separate worker requires Redis and BullMQ.",
      });
    }

    if (runtime.deploymentMode === "distributed") {
      const execution = cfg['workspace-execution'];
      const enabledProfiles = Object.values(execution?.profiles ?? {}).filter(profile => profile.enabled);
      const remoteDockerDefault = execution?.profiles[execution.defaultProfile]?.machine !== undefined
        && cfg['workspace-machines']?.enabled === true && cfg['workspace-executor']?.durable.enabled === true;
      const distributedRequirements: Array<{
        path: (string | number)[];
        valid: boolean;
        message: string;
      }> = [
          {
            path: ["runtime", "processRole"],
            valid: runtime.processRole !== "combined",
            message: "distributed deploymentMode requires processRole=api or processRole=worker",
          },
          {
            path: ["database", "type"],
            valid: cfg.database.type === "pg",
            message: "distributed deploymentMode requires PostgreSQL (database.type=pg)",
          },
          {
            path: ["cache", "redis", "enabled"],
            valid: cfg.cache.redis.enabled === true,
            message: "distributed deploymentMode requires Redis",
          },
          {
            path: ["queues", "defaultProvider"],
            valid: cfg.queues?.defaultProvider === "bullmq",
            message: "distributed deploymentMode requires queues.defaultProvider=bullmq",
          },
          {
            path: ["runtime", "routing", "provider"],
            valid: runtime.routing.provider === "redis",
            message: "distributed deploymentMode requires runtime.routing.provider=redis",
          },
          {
            path: ["runtime", "rateLimiting", "provider"],
            valid: runtime.rateLimiting.provider === "redis",
            message: "distributed deploymentMode requires runtime.rateLimiting.provider=redis",
          },
          {
            path: ["userEvents", "deliveryMode"],
            valid: cfg.userEvents?.deliveryMode === "durable",
            message: "distributed deploymentMode requires userEvents.deliveryMode=durable",
          },
          {
            path: ["maintenance", "hostMode"],
            valid: cfg.maintenance?.hostMode === "dedicated-worker",
            message: "distributed deploymentMode requires maintenance.hostMode=dedicated-worker",
          },
          {
            path: ["maintenance", "lock", "enabled"],
            valid: cfg.maintenance?.lock?.enabled === true,
            message: "distributed deploymentMode requires maintenance.lock.enabled=true",
          },
          {
            path: ["runtimeExecutor", "mode"],
            valid: runtimeExecutorEnabled !== true || runtimeExecutorMode === "aci",
            message: "distributed deploymentMode prohibits local Docker runtime execution; use runtimeExecutor.mode=aci or disable it",
          },
          {
            path: ["workspace-executor", "provider"],
            valid: cfg["workspace-executor"]?.enabled !== true
              || ((remoteDockerDefault || execution?.profiles[execution.defaultProfile]?.provider === 'kubernetes')
                && enabledProfiles.every(profile => profile.provider !== 'docker' || profile.machine !== undefined)),
            message: "distributed deploymentMode requires a durable enrolled-machine default or a Kubernetes pool default and prohibits backend-host Docker profiles",
          },
          {
            path: ["ai", "embeddings", "indexing", "hostMode"],
            valid: cfg.ai?.embeddings?.indexing?.enabled === false
              || cfg.ai?.embeddings?.indexing?.hostMode === "dedicated-worker"
              || cfg.ai?.embeddings?.indexing?.hostMode === "disabled",
            message: "distributed deploymentMode requires ai.embeddings.indexing.hostMode=dedicated-worker or disabled",
          },
          {
            path: ["memory", "indexing", "hostMode"],
            valid: cfg.memory?.indexing?.enabled === false
              || cfg.memory?.indexing?.hostMode === "dedicated-worker",
            message: "distributed deploymentMode requires memory.indexing.hostMode=dedicated-worker when indexing is enabled",
          },
          {
            path: ["conversationRecall", "indexing", "hostMode"],
            valid: cfg.conversationRecall?.indexing?.enabled === false
              || cfg.conversationRecall?.indexing?.hostMode === "dedicated-worker"
              || cfg.conversationRecall?.indexing?.hostMode === "disabled",
            message: "distributed deploymentMode requires conversationRecall.indexing.hostMode=dedicated-worker or disabled",
          },
          {
            path: ["codeReview", "worker", "hostMode"],
            valid: cfg.codeReview?.enabled !== true
              || cfg.codeReview?.worker?.hostMode === "dedicated-worker"
              || cfg.codeReview?.worker?.hostMode === "disabled",
            message: "distributed deploymentMode requires codeReview.worker.hostMode=dedicated-worker or disabled",
          },
          {
            path: ["runs", "inMemory", "failInterruptedRunsOnStartup", "enabled"],
            valid: cfg.runs?.inMemory?.failInterruptedRunsOnStartup?.enabled !== true,
            message: "distributed deploymentMode prohibits interrupted in-memory Run cleanup",
          },
          {
            path: ["objectStorage", "provider"],
            valid: cfg.objectStorage?.enabled !== true || cfg.objectStorage?.provider !== "filesystem",
            message: "distributed deploymentMode prohibits filesystem object storage; use Azure Blob Storage",
          },
        ];

      for (const requirement of distributedRequirements) {
        if (!requirement.valid) {
          ctx.addIssue({
            code: "custom",
            path: requirement.path,
            message: requirement.message,
          });
        }
      }
    }

    const redis = (cfg as any).cache?.redis;

    if (cfg.runtime.rateLimiting.provider === "redis" && redis?.enabled !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["runtime", "rateLimiting", "provider"],
        message: "Redis-backed rate limiting requires cache.redis.enabled=true",
      });
    }

    if (redis?.enabled === true) {
      requireNonEmpty(ctx, ["cache", "redis", "url"], redis.url, "Required when cache.redis.enabled is true");
    }

    const authorizationConfig = cfg.auth;

    if (authorizationConfig) {
      requireNonEmpty(ctx, ["auth", "jwtIssuer"], authorizationConfig.jwtIssuer, "An access-token issuer is required");
      requireNonEmpty(
        ctx,
        ["auth", "accessTokens", "publicKeysJson"],
        authorizationConfig.accessTokens?.publicKeysJson,
        "At least one ES256 public verification key is required"
      );
      const issuesAccessTokens = runtime.processRole === "api" || runtime.processRole === "combined";

      if (issuesAccessTokens) {
        requireNonEmpty(
          ctx,
          ["auth", "accessTokens", "activeKid"],
          authorizationConfig.accessTokens?.activeKid,
          "An active ES256 key ID is required for API processes"
        );
        requireNonEmpty(
          ctx,
          ["auth", "accessTokens", "privateKeyPemBase64"],
          authorizationConfig.accessTokens?.privateKeyPemBase64,
          "An ES256 private signing key is required for API processes"
        );

        for (const [path, value, label] of [
          [["auth", "refreshTokens", "hmacKey"], authorizationConfig.refreshTokens?.hmacKey, "Refresh-token HMAC key"],
          [["auth", "csrfHmacKey"], authorizationConfig.csrfHmacKey, "CSRF HMAC key"],
        ] as const) {
          requireNonEmpty(ctx, [...path], value, `${label} is required for API processes`);

          if (typeof value === "string" && value.trim().length > 0 && value.trim().length < 32) {
            ctx.addIssue({ code: "custom", path: [...path], message: `${label} must contain at least 32 characters` });
          }
        }
      }
    }

    const db = (cfg as any).database;

    if (db?.type === "pg") {
      requireNonEmpty(ctx, ["database", "postgres", "host"], db?.postgres?.host, "Required when database.type is 'pg'");
      requireNonEmpty(ctx, ["database", "postgres", "user"], db?.postgres?.user, "Required when database.type is 'pg'");
      requireNonEmpty(
        ctx,
        ["database", "postgres", "password"],
        db?.postgres?.password,
        "Required when database.type is 'pg'"
      );
      requireNonEmpty(
        ctx,
        ["database", "postgres", "database"],
        db?.postgres?.database,
        "Required when database.type is 'pg'"
      );
    }

    const os = (cfg as any).objectStorage;

    if (runtimeExecutorEnabled === true
      && runtimeExecutorMode === "aci"
      && os?.enabled === true
      && os?.provider === "filesystem") {
      ctx.addIssue({
        code: "custom",
        path: ["objectStorage", "provider"],
        message: "ACI runtime execution requires shared Azure Blob Storage",
      });
    }

    if (runtimeExecutorEnabled && runtimeExecutorMode === "aci") {
      const aci = cfg.compute?.azure?.aci;
      const connectionFields = [
        ["subscriptionId", aci?.subscriptionId],
        ["resourceGroup", aci?.resourceGroup],
        ["registry.acrLoginServer", aci?.registry?.acrLoginServer],
        ["registry.acrUsername", aci?.registry?.acrUsername],
        ["registry.acrPassword", aci?.registry?.acrPassword],
        ["fileShare.accountName", aci?.fileShare?.accountName],
        ["fileShare.accountKey", aci?.fileShare?.accountKey],
      ] as const;
      for (const [field, value] of connectionFields) {
        requireNonEmpty(ctx, ["compute", "azure", "aci", ...field.split(".")], value,
          `ACI runtime execution requires compute.azure.aci.${field}`);
      }

      requireNonEmpty(
        ctx,
        ["runtimeExecutor", "aci", "subnetResourceId"],
        cfg.runtimeExecutor.aci.subnetResourceId,
        "ACI runtime execution requires a protected subnet"
      );

      for (const runtimeType of ["node", "python", "ubuntu"] as const) {
        requireNonEmpty(
          ctx,
          ["runtimeExecutor", "aci", "images", runtimeType],
          cfg.runtimeExecutor.aci.images[runtimeType],
          `ACI runtime execution requires runtimeExecutor.aci.images.${runtimeType}`,
        );
      }
    }

    if (os?.enabled === true) {
      if (os?.provider === "azure") {
        const azure = os?.azure;
        requireNonEmpty(
          ctx,
          ["objectStorage", "azure", "container"],
          azure?.container,
          "Required when objectStorage.enabled is true and provider=azure"
        );

        if (azure?.mode === "cloud") {
          const hasConn = !isEmptyStringLike(azure?.connectionString);
          const hasAccountName = !isEmptyStringLike(azure?.accountName);
          const hasAccountKey = !isEmptyStringLike(azure?.accountKey);

          if (hasConn && (hasAccountName || hasAccountKey)) {
            ctx.addIssue({
              code: "custom",
              path: ["objectStorage", "azure"],
              message: "Configure either connectionString or accountName+accountKey for Azure Blob Storage, not both",
            });
          } else if (!hasConn && !(hasAccountName && hasAccountKey)) {
            ctx.addIssue({
              code: "custom",
              path: ["objectStorage", "azure"],
              message: "When objectStorage.provider=azure and mode=cloud, provide either connectionString or accountName+accountKey",
            });
          } else if (hasAccountName !== hasAccountKey) {
            ctx.addIssue({
              code: "custom",
              path: ["objectStorage", "azure"],
              message: "Azure Blob Storage accountName and accountKey must be configured together",
            });
          }

          if (
            hasConn
            && /(?:^|;)\s*(?:DefaultEndpointsProtocol=http(?:;|$)|BlobEndpoint=http:\/\/)/iu.test(
              azure?.connectionString?.trim() ?? "",
            )
          ) {
            ctx.addIssue({
              code: "custom",
              path: ["objectStorage", "azure", "connectionString"],
              message: "Azure Blob Storage cloud connections must use HTTPS endpoints",
            });
          }
        } else if (azure?.mode === "recovery-owned") {
          const base = ["objectStorage", "azure"];
          const issue = (field: string[], message: string) => ctx.addIssue({ code: 'custom', path: [...base, ...field], message });
          requireNonEmpty(ctx, [...base, "accountName"], azure.accountName, "Recovery-owned Blob mode requires its exact enrolled account");
          requireNonEmpty(ctx, [...base, "accountKey"], azure.accountKey, "Recovery-owned Blob mode requires its exact signing credential");
          if (!isEmptyStringLike(azure.connectionString)) issue(["connectionString"], "Recovery-owned Blob mode forbids connection-string fallback");
          const recovery = azure.recoveryOwned;
          if (!recovery) issue(["recoveryOwned"], "Recovery-owned Blob mode requires its complete independent route and TLS profile");
          else {
            if (recovery.sourceAccount === recovery.recipientAccount
              || azure.accountName !== (recovery.role === 'source' ? recovery.sourceAccount : recovery.recipientAccount)) {
              issue(["accountName"], "Recovery-owned Blob account must match its distinct enrolled source/recipient role");
            }
            const origin = (value: string): boolean => {
              try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value
                && !url.username && !url.password && !url.hostname.endsWith('.blob.core.windows.net'); }
              catch { return false; }
            };
            for (const field of ['writerOrigin', 'readOrigin'] as const) {
              if (!origin(recovery[field])) issue(['recoveryOwned', field], "Recovery-owned Blob mode requires an exact independent HTTPS origin");
            }
            if (recovery.writerOrigin === recovery.readOrigin) issue(['recoveryOwned', 'readOrigin'], "Recovery-owned Blob writer and reader origins must be distinct");
            const containers: string[] = recovery.containers.split(','), browserOrigins: string[] = recovery.allowedReadOrigins.split(',');
            if (containers.length > 16 || new Set(containers).size !== containers.length
              || containers.some(name => !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name) || name.includes('--'))
              || !containers.includes(azure.container ?? '')) {
              issue(['recoveryOwned', 'containers'], "Recovery-owned Blob mode requires its exact bounded container set including the configured container");
            }
            // These are browser CORS origins, not the independent data-delivery endpoint.
            if (browserOrigins.length > 16 || new Set(browserOrigins).size !== browserOrigins.length || !browserOrigins.every(origin)) {
              issue(['recoveryOwned', 'allowedReadOrigins'], "Recovery-owned Blob mode requires exact bounded HTTPS browser origins");
            }
            for (const field of ['tlsCa', 'tlsCertificate', 'tlsPrivateKey'] as const) {
              requireNonEmpty(ctx, [...base, 'recoveryOwned', field], recovery[field], "Recovery-owned Blob mode requires its complete mutual TLS inputs");
            }
          }
        } else if (
          !isEmptyStringLike(azure?.connectionString)
          || !isEmptyStringLike(azure?.accountName)
          || !isEmptyStringLike(azure?.accountKey)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["objectStorage", "azure"],
            message: "Azurite mode uses its documented development identity; remove Azure cloud credentials",
          });
        }

        if (azure?.mode === "azurite") {
          const internalEndpoint = new URL(azure.azurite.blobEndpoint);
          const publicEndpoint = new URL(azure.azurite.publicBlobEndpoint);
          const internalPath = removeTrailingSlashes(internalEndpoint.pathname);
          const publicPath = removeTrailingSlashes(publicEndpoint.pathname);

          if (
            !["http:", "https:"].includes(internalEndpoint.protocol)
            || !["http:", "https:"].includes(publicEndpoint.protocol)
            || internalPath !== "/devstoreaccount1"
            || publicPath !== internalPath
            || internalEndpoint.username
            || internalEndpoint.password
            || publicEndpoint.username
            || publicEndpoint.password
            || internalEndpoint.search
            || publicEndpoint.search
            || internalEndpoint.hash
            || publicEndpoint.hash
          ) {
            ctx.addIssue({
              code: "custom",
              path: ["objectStorage", "azure", "azurite"],
              message: "Azurite Blob endpoints must use HTTP(S), the same /devstoreaccount1 path, and no credentials, query parameters, or fragments",
            });
          }
        }
      } else if (os?.provider === "filesystem") {
        requireNonEmpty(
          ctx,
          ["objectStorage", "filesystem", "rootDirectory"],
          os?.filesystem?.rootDirectory,
          "Required when objectStorage.enabled is true and provider=filesystem"
        );
        requireNonEmpty(
          ctx,
          ["objectStorage", "filesystem", "bucketName"],
          os?.filesystem?.bucketName,
          "Required when objectStorage.enabled is true and provider=filesystem"
        );
        requireNonEmpty(
          ctx,
          ["objectStorage", "delivery", "signingKey"],
          os?.delivery?.signingKey,
          "Required when objectStorage.enabled is true and provider=filesystem"
        );

        if (typeof os?.delivery?.signingKey === "string" && os.delivery.signingKey.trim().length < 32) {
          ctx.addIssue({
            code: "custom",
            path: ["objectStorage", "delivery", "signingKey"],
            message: "Filesystem media delivery requires a signing key of at least 32 characters",
          });
        }
      }
    }

    const email = (cfg as any).email;

    if (email?.enabled === true) {
      requireNonEmpty(ctx, ["email", "host"], email.host, "Required when email.enabled is true");
      requireNonEmpty(ctx, ["email", "user"], email.user, "Required when email.enabled is true");
      requireNonEmpty(ctx, ["email", "password"], email.password, "Required when email.enabled is true");
    }

    const turnstile = (cfg as any).auth?.turnstile;

    if (turnstile?.enabled === true) {
      requireNonEmpty(
        ctx,
        ["auth", "turnstile", "siteKey"],
        turnstile.siteKey,
        "Required when auth.turnstile.enabled is true"
      );
      requireNonEmpty(
        ctx,
        ["auth", "turnstile", "secretKey"],
        turnstile.secretKey,
        "Required when auth.turnstile.enabled is true"
      );
    }

    const kg = (cfg as any).knowledgeGraph;

    if (kg?.enabled === true) {
      requireNonEmpty(ctx, ["knowledgeGraph", "neo4j", "uri"], kg?.neo4j?.uri, "Required when knowledgeGraph.enabled is true");
      requireNonEmpty(
        ctx,
        ["knowledgeGraph", "neo4j", "username"],
        kg?.neo4j?.username,
        "Required when knowledgeGraph.enabled is true"
      );
      requireNonEmpty(
        ctx,
        ["knowledgeGraph", "neo4j", "password"],
        kg?.neo4j?.password,
        "Required when knowledgeGraph.enabled is true"
      );
    }

    const integrations = (cfg as any).integrations;

    if (cfg.ai?.llm?.providers?.perplexity?.enabled || cfg.tools?.capabilities?.perplexity?.enabled) {
      requireNonEmpty(ctx, ["integrations", "perplexity", "apiKey"], integrations?.perplexity?.apiKey,
        "Required when ai.llm.providers.perplexity.enabled or tools.capabilities.perplexity.enabled is true");
    }

    if (cfg.tools?.capabilities?.tavily?.enabled === true) {
      requireNonEmpty(
        ctx,
        ["integrations", "tavily", "apiKey"],
        integrations?.tavily?.apiKey,
        "Required when tools.capabilities.tavily.enabled is true",
      );
    }

    if (cfg.tools?.capabilities?.web?.enabled === true) {
      requireNonEmpty(ctx, ["integrations", "tavily", "apiKey"], integrations?.tavily?.apiKey,
        "Required when tools.capabilities.web.enabled is true");

      if (cfg.tools.web?.firecrawlFallbackEnabled === true) {
        requireNonEmpty(ctx, ["integrations", "firecrawl", "apiKey"], integrations?.firecrawl?.apiKey,
          "Required when managed web Firecrawl fallback is enabled");
      }
    }

    const toolApprovals = (cfg as any).toolApprovals;
    const llmProviders = (cfg as any).ai?.llm?.providers;
    const directAnthropicEnabled = llmProviders?.anthropic?.enabled === true;
    const azureClaudeEnabled = llmProviders?.azure?.enabled === true
      && Object.values(llmProviders.azure.deployments ?? {}).some((deployment: any) => (
        deployment?.enabled !== false
        && (
          deployment?.api === "messages"
          || deployment?.supportedApis?.includes?.("messages")
          || String(deployment?.template ?? deployment?.deploymentName ?? "").toLowerCase().includes("claude")
        )
      ));

    if (toolApprovals?.enabled !== false && (directAnthropicEnabled || azureClaudeEnabled)) {
      const encryptionKey = toolApprovals?.providerContinuationEncryptionKey;

      if (typeof encryptionKey !== "string" || !/^[a-fA-F0-9]{64}$/.test(encryptionKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["toolApprovals", "providerContinuationEncryptionKey"],
          message: "Approval-enabled Anthropic providers require a 64-character hexadecimal continuation encryption key",
        });
      }
    }

    const azureSpeech = (cfg as any).ai?.speech?.providers?.azure;

    if (azureSpeech?.speechToText?.enabled === true) {
      requireNonEmpty(
        ctx,
        ["ai", "speech", "providers", "azure", "apiKey"],
        azureSpeech.apiKey,
        "Required when Azure speech-to-text is enabled",
      );
      requireNonEmpty(
        ctx,
        ["ai", "speech", "providers", "azure", "region"],
        azureSpeech.region,
        "Required when Azure speech-to-text is enabled",
      );

      const region = typeof azureSpeech.region === "string" ? azureSpeech.region.trim() : "";

      if (region && !/^[a-z0-9-]{1,64}$/.test(region)) {
        ctx.addIssue({
          code: "custom",
          path: ["ai", "speech", "providers", "azure", "region"],
          message: "Azure speech region must contain only lowercase letters, digits, and hyphens",
        });
      }
    }

    const embeddings = (cfg as any).ai?.embeddings;
    const embeddingProviders = embeddings?.providers ?? {};

    for (const providerName of ["openai", "google", "cohere"] as const) {
      if (embeddingProviders[providerName]?.enabled === true) {
        requireNonEmpty(
          ctx,
          ["ai", "embeddings", "providers", providerName, "apiKey"],
          embeddingProviders[providerName]?.apiKey,
          `Required when the ${providerName} embedding provider is enabled`,
        );
      }
    }

    const supportedEmbeddingModels: Record<string, { dimensions: readonly number[]; modalities: readonly string[] }> = {
      "openai/text-embedding-3-small": { dimensions: [256, 512, 1024, 1536], modalities: ["text"] },
      "openai/text-embedding-3-large": { dimensions: [256, 512, 1024, 1536, 3072], modalities: ["text"] },
      "google/gemini-embedding-001": { dimensions: [768, 1536, 3072], modalities: ["text"] },
      "google/gemini-embedding-2": { dimensions: [768, 1536, 3072], modalities: ["text", "image", "multimodal"] },
      "cohere/embed-v4.0": { dimensions: [256, 512, 1024, 1536], modalities: ["text", "image", "multimodal"] },
    };

    for (const [profileName, profile] of Object.entries(embeddings?.profiles ?? {}) as Array<[string, any]>) {
      const support = supportedEmbeddingModels[profile.model];

      if (!support) {
        ctx.addIssue({
          code: "custom",
          path: ["ai", "embeddings", "profiles", profileName, "model"],
          message: "Unsupported embedding model"
        });
      } else if (!support.dimensions.includes(Number(profile.dimension))) {
        ctx.addIssue({
          code: "custom",
          path: ["ai", "embeddings", "profiles", profileName, "dimension"],
          message: "Unsupported embedding dimension for model"
        });
      } else if (!support.modalities.includes(String(profile.modality))) {
        ctx.addIssue({
          code: "custom",
          path: ["ai", "embeddings", "profiles", profileName, "modality"],
          message: "Unsupported embedding modality for model"
        });
      }
    }

    for (const [featureName, profileName] of Object.entries(embeddings?.features ?? {})) {
      if (!embeddings?.profiles?.[String(profileName)]) {
        ctx.addIssue({
          code: "custom",
          path: ["ai", "embeddings", "features", featureName],
          message: "Embedding feature references an unknown profile"
        });
      }
    }

    for (const name of ["x", "spotify", "google", "microsoft"] as const) {
      const integ = integrations?.[name];

      if (integ?.enabled === true) {
        requireNonEmpty(
          ctx,
          ["integrations", name, "oauth", "clientId"],
          integ?.oauth?.clientId,
          "Required when integration.enabled is true"
        );
        requireNonEmpty(
          ctx,
          ["integrations", name, "oauth", "clientSecret"],
          integ?.oauth?.clientSecret,
          "Required when integration.enabled is true"
        );
        requireNonEmpty(
          ctx,
          ["integrations", name, "oauth", "redirectUri"],
          integ?.oauth?.redirectUri,
          "Required when integration.enabled is true"
        );
      }
    }

    const github = integrations?.github;
    if (github?.enabled === true) {
      const oauthConfigured = GITHUB_OAUTH_FIELDS.some(field => github.oauth?.[field]?.trim());
      const appOAuthConfigured = GITHUB_APP_OAUTH_FIELDS.some(field => github.app?.[field]?.trim());
      const appSignerConfigured = ['appId', 'privateKey', 'privateKeyPath']
        .some(field => github.app?.[field]?.trim());
      const independentAppRole = github.app?.appSlug?.trim() || github.app?.webhookSecret?.trim();
      if (!oauthConfigured && !appOAuthConfigured && !appSignerConfigured && !independentAppRole) {
        ctx.addIssue({ code: 'custom', path: ['integrations', 'github'],
          message: 'Configure a GitHub authorization method, App signer, bot identity or webhook verifier when enabled' });
      }
      if (oauthConfigured) {
        for (const field of GITHUB_OAUTH_FIELDS) {
          requireNonEmpty(ctx, ['integrations', 'github', 'oauth', field], github.oauth?.[field],
            'Required when GitHub OAuth is configured');
        }
      }
      if (appOAuthConfigured) {
        for (const field of GITHUB_APP_OAUTH_FIELDS) {
          requireNonEmpty(ctx, ['integrations', 'github', 'app', field], github.app?.[field],
            'Required when GitHub App user OAuth is configured');
        }
      }
      if (appSignerConfigured) {
        requireNonEmpty(ctx, ['integrations', 'github', 'app', 'appId'], github.app?.appId,
          'Required when the GitHub App signer is configured');
        if (Boolean(github.app?.privateKey?.trim()) === Boolean(github.app?.privateKeyPath?.trim())) {
          ctx.addIssue({ code: 'custom', path: ['integrations', 'github', 'app', 'privateKey'],
            message: 'Configure exactly one GitHub App signer privateKey or privateKeyPath' });
        }
      }
    }

    if ((integrations?.google?.enabled === true || integrations?.microsoft?.enabled === true)
      && !/^[a-fA-F0-9]{64}$/.test(integrations.oauthTokenEncryptionKey ?? '')) {
      ctx.addIssue({
        code: "custom",
        path: ['integrations', 'oauthTokenEncryptionKey'],
        message: `${integrations?.google?.enabled ? 'Google' : 'Microsoft'} integration requires a 64-character hexadecimal OAuth token encryption key`,
      });
    }

    const nodeEnv = String((cfg as any).nodeEnv ?? "").toLowerCase();
    const isProd = nodeEnv === "production";

    if (isProd && cfg.connectedDevices?.mqtt?.enabled) {
      for (const [field, brokerUrl] of [
        ["internalBrokerUrl", cfg.connectedDevices.mqtt.internalBrokerUrl],
        ["publicBrokerUrl", cfg.connectedDevices.mqtt.publicBrokerUrl],
      ] as const) {
        try {
          const protocol = new URL(brokerUrl).protocol;

          if (protocol === "mqtt:" || protocol === "ws:") {
            ctx.addIssue({
              code: "custom",
              path: ["connectedDevices", "mqtt", field],
              message: "Production MQTT broker URLs must use TLS",
            });
          }
        } catch {
          // The nested MQTT schema reports malformed and missing URLs.
        }
      }
    }

    if (cfg.realtimeMedia.enabled && os?.enabled !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["objectStorage", "enabled"],
        message: "Object storage must be enabled when realtime media is enabled",
      });
    }

    if (isProd && cfg.realtimeMedia.enabled) {
      for (const [field, endpoint, requiredProtocol] of [
        ["apiUrl", cfg.realtimeMedia.apiUrl, "https:"],
        ["websocketUrl", cfg.realtimeMedia.websocketUrl, "wss:"],
        ["webhookPublicUrl", cfg.realtimeMedia.webhookPublicUrl, "https:"],
      ] as const) {
        try {
          const parsed = new URL(endpoint);
          const trustedClusterHttp = field !== "websocketUrl"
            && cfg.realtimeMedia.allowInsecureClusterEndpoints
            && parsed.protocol === "http:"
            && isKubernetesServiceHost(parsed.hostname);

          if (parsed.protocol !== requiredProtocol && !trustedClusterHttp) {
            ctx.addIssue({
              code: "custom",
              path: ["realtimeMedia", field],
              message: "Production realtime media endpoints must use TLS",
            });
          }
        } catch {
          // The nested realtime-media schema reports malformed and missing URLs.
        }
      }

      if (cfg.realtimeMedia.staging.endpoint) {
        try {
          if (new URL(cfg.realtimeMedia.staging.endpoint).protocol !== "https:") {
            ctx.addIssue({
              code: "custom",
              path: ["realtimeMedia", "staging", "endpoint"],
              message: "Production realtime media staging endpoints must use TLS",
            });
          }
        } catch {
          ctx.addIssue({
            code: "custom",
            path: ["realtimeMedia", "staging", "endpoint"],
            message: "Production realtime media staging endpoint is invalid",
          });
        }
      }
    }

    if (isProd) {
      if (os?.enabled === true && os?.provider === "azure" && os?.azure?.mode === "azurite") {
        ctx.addIssue({
          code: "custom",
          path: ["objectStorage", "azure", "mode"],
          message: "Azurite is development-only and cannot be enabled in production",
        });
      }

      const llmProviders = (cfg as any).ai?.llm?.providers;

      if (llmProviders && typeof llmProviders === "object") {
        for (const [name, p] of Object.entries(llmProviders)) {
          if (!p || typeof p !== "object")
            continue;

          if ((p as any).enabled !== true)
            continue;

          if ("apiKey" in (p as any)) {
            requireNonEmpty(
              ctx,
              ["ai", "llm", "providers", name, "apiKey"],
              (p as any).apiKey,
              "Required when provider.enabled is true in production"
            );
          }

          if ("pat" in (p as any)) {
            requireNonEmpty(
              ctx,
              ["ai", "llm", "providers", name, "pat"],
              (p as any).pat,
              "Required when provider.enabled is true in production"
            );
          }

          if ("aiToken" in (p as any)) {
            requireNonEmpty(
              ctx,
              ["ai", "llm", "providers", name, "aiToken"],
              (p as any).aiToken,
              "Required when provider.enabled is true in production"
            );
          }
        }
      }
    }

    const auth = (cfg as any).auth;

    if (auth?.turnstile?.enabled === true) {
      requireNonEmpty(
        ctx,
        ['auth', 'turnstile', 'siteKey'],
        auth?.turnstile?.siteKey,
        'Required when auth.turnstile.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['auth', 'turnstile', 'secretKey'],
        auth?.turnstile?.secretKey,
        'Required when auth.turnstile.enabled is true'
      );
    }

    if (auth?.webauthn?.enabled === true) {
      requireNonEmpty(ctx, ['auth', 'webauthn', 'rpId'], auth?.webauthn?.rpId, 'Required when auth.webauthn.enabled is true');

      const webEnabled = auth?.clients?.web?.enabled !== false;
      const hasOrigin = (auth?.webauthn?.origins?.length ?? 0) > 0
        || (auth?.clients?.web?.allowedOrigins?.length ?? 0) > 0;

      if (webEnabled && !hasOrigin) {
        ctx.addIssue({
          code: "custom",
          path: ['auth', 'webauthn', 'origins'],
          message: 'At least one web origin is required when auth.webauthn.enabled is true and auth.clients.web.enabled is not false',
        });
      }
    }

    if (auth?.totp?.enabled === true) {
      requireNonEmpty(
        ctx,
        ['auth', 'totp', 'secretEncryptionKey'],
        auth?.totp?.secretEncryptionKey,
        'Required when auth.totp.enabled is true'
      );
    }

    if (auth?.providers?.google?.enabled === true) {
      requireNonEmpty(
        ctx,
        ['auth', 'providers', 'google', 'clientId'],
        auth.providers.google.clientId,
        'Required when Google sign-in is enabled'
      );
      const redirectConfiguration = [
        ['redirectUri', auth.providers.google.redirectUri],
        ['redirectCompletionUri', auth.providers.google.redirectCompletionUri],
        ['stateCookieDomain', auth.providers.google.stateCookieDomain],
      ] as const;

      if (redirectConfiguration.some(([, value]) => Boolean(value))) {
        for (const [key, value] of redirectConfiguration) {
          requireNonEmpty(
            ctx,
            ['auth', 'providers', 'google', key],
            value,
            'Required when the Google redirect flow is configured',
          );
        }
      }

      if (auth.providers.google.clientId
        && !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(auth.providers.google.clientId)) {
        ctx.addIssue({
          code: "custom",
          path: ['auth', 'providers', 'google', 'clientId'],
          message: 'Must be a Google Web OAuth client ID ending in .apps.googleusercontent.com',
        });
      }

      for (const [index, domain] of (auth.providers.google.allowedHostedDomains ?? []).entries()) {
        if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(String(domain).toLowerCase()) || String(domain).includes('..')) {
          ctx.addIssue({
            code: "custom",
            path: ['auth', 'providers', 'google', 'allowedHostedDomains', index],
            message: 'Must be a DNS hosted-domain name without a scheme or path',
          });
        }
      }

      if (auth.providers.google.redirectCompletionUri) {
        const completionOrigin = new URL(auth.providers.google.redirectCompletionUri).origin;
        const allowedOrigins = (cfg.frontendAllowedUrls ?? []).flatMap((value: string) => {
          try {
            return [new URL(value).origin];
          } catch {
            return [];
          }
        });

        if (!allowedOrigins.includes(completionOrigin)) {
          ctx.addIssue({
            code: "custom",
            path: ['auth', 'providers', 'google', 'redirectCompletionUri'],
            message: 'Google redirect completion origin must be present in frontendAllowedUrls',
          });
        }
      }

      if (auth.providers.google.stateCookieDomain) {
        const domain = String(auth.providers.google.stateCookieDomain).toLowerCase();

        for (const [key, value] of [
          ['redirectUri', auth.providers.google.redirectUri],
          ['redirectCompletionUri', auth.providers.google.redirectCompletionUri],
        ] as const) {
          if (!value)
            continue;

          const hostname = new URL(value).hostname.toLowerCase();

          if (hostname !== domain && !hostname.endsWith(`.${domain}`)) {
            ctx.addIssue({
              code: "custom",
              path: ['auth', 'providers', 'google', key],
              message: 'Google redirect hosts must be within stateCookieDomain',
            });
          }
        }
      }
    }

    const notifications = (cfg as any).notifications;

    if (notifications?.push?.webPush?.enabled === true) {
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'webPush', 'publicKey'],
        notifications?.push?.webPush?.publicKey,
        'Required when notifications.push.webPush.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'webPush', 'privateKey'],
        notifications?.push?.webPush?.privateKey,
        'Required when notifications.push.webPush.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'webPush', 'subject'],
        notifications?.push?.webPush?.subject,
        'Required when notifications.push.webPush.enabled is true'
      );
    }

    if (notifications?.push?.apns?.enabled === true) {
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'apns', 'teamId'],
        notifications?.push?.apns?.teamId,
        'Required when notifications.push.apns.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'apns', 'keyId'],
        notifications?.push?.apns?.keyId,
        'Required when notifications.push.apns.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'apns', 'bundleId'],
        notifications?.push?.apns?.bundleId,
        'Required when notifications.push.apns.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'apns', 'privateKey'],
        notifications?.push?.apns?.privateKey,
        'Required when notifications.push.apns.enabled is true'
      );
    }

    if (notifications?.push?.windows?.enabled === true) {
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'windows', 'tenantId'],
        notifications?.push?.windows?.tenantId,
        'Required when notifications.push.windows.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'windows', 'clientId'],
        notifications?.push?.windows?.clientId,
        'Required when notifications.push.windows.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'windows', 'clientSecret'],
        notifications?.push?.windows?.clientSecret,
        'Required when notifications.push.windows.enabled is true'
      );
    }

    if (notifications?.push?.fcm?.enabled === true) {
      const fcm = notifications.push.fcm;
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'fcm', 'projectId'],
        fcm.projectId,
        'Required when notifications.push.fcm.enabled is true'
      );
      requireNonEmpty(
        ctx,
        ['notifications', 'push', 'fcm', 'serviceAccountEmail'],
        fcm.serviceAccountEmail,
        'Required when notifications.push.fcm.enabled is true'
      );

      if (fcm.projectId && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(fcm.projectId)) {
        ctx.addIssue({
          code: "custom",
          path: ['notifications', 'push', 'fcm', 'projectId'],
          message: 'Must be a valid Google Cloud project ID',
        });
      }

      if (fcm.serviceAccountEmail
        && !/^[a-z0-9][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/.test(fcm.serviceAccountEmail)) {
        ctx.addIssue({
          code: "custom",
          path: ['notifications', 'push', 'fcm', 'serviceAccountEmail'],
          message: 'Must be a Google service-account email',
        });
      }

      if (fcm.credentialMode === 'azure_workload_identity') {
        requireNonEmpty(
          ctx,
          ['notifications', 'push', 'fcm', 'workloadIdentityProviderAudience'],
          fcm.workloadIdentityProviderAudience,
          'Required for Azure Workload Identity Federation'
        );
        requireNonEmpty(
          ctx,
          ['notifications', 'push', 'fcm', 'azureManagedIdentityAudience'],
          fcm.azureManagedIdentityAudience,
          'Required for Azure Workload Identity Federation'
        );

        if (fcm.workloadIdentityProviderAudience
          && !/^\/\/iam\.googleapis\.com\/projects\/[0-9]+\/locations\/global\/workloadIdentityPools\/[A-Za-z0-9_-]+\/providers\/[A-Za-z0-9_-]+$/.test(fcm.workloadIdentityProviderAudience)) {
          ctx.addIssue({
            code: "custom",
            path: ['notifications', 'push', 'fcm', 'workloadIdentityProviderAudience'],
            message: 'Must identify an exact Google Workload Identity Pool provider',
          });
        }
      }
    }
  });

/*
 * BackendConfig is the inferred type of BackendConfigSchema.
 */
export type BackendConfig = z.infer<typeof BackendConfigSchema>;
