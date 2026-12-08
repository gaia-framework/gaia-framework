import { BackendConfigSchema } from '../../packages/backend-core/src/config/schema.js';
import { schemaPath, type Setting } from './schema.js';
import { workspaceScenarios } from './workspaceScenarios.js';

type Assignment = [string, string | number | boolean | object];
export type Scenario = {
  when: Assignment[];
  with?: Record<string, unknown>;
  /** Valid setup shared by both parses, excluded from the displayed trigger. */
  baseline?: Record<string, unknown>;
};

function input(assignments: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const assignmentsByDepth = Object.entries(assignments).sort(([a], [b]) => a.split('.').length - b.split('.').length);
  for (const [path, value] of assignmentsByDepth) {
    const segments = path.split('.');
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      current[segment] ??= {};
      current = current[segment] as Record<string, unknown>;
    }
    current[segments.at(-1)!] = structuredClone(value);
  }
  return root;
}

function issues(settings: Record<string, unknown>) {
  const parsed = BackendConfigSchema.safeParse(input(settings));
  return parsed.success ? [] : parsed.error.issues.filter(issue => issue.code === 'custom');
}

function* fieldScenarios(fields: Map<string, Setting>): Generator<Scenario> {
  // Exercise switches against their disabled baseline so unrelated errors from an
  // optional parent (for example auth) are not attributed to the switch.
  const concreteFields = [...fields.values()].filter(row => !row.path.includes('[') && !row.path.includes('*'));
  for (const row of concreteFields) {
    if (row.path.endsWith('.enabled') && row.type === 'boolean') {
      yield { when: [[row.path, true]] };
    }
  }
  yield { when: [['auth', {}]] };
  yield { when: [['workflows.temporal-self-hosted.enabled', true], ['workflows.temporal-self-hosted.apiKey', 'example']] };
  yield { when: [['workflows.temporal-cloud.enabled', true], ['workflows.temporal-cloud.certificateFile', '/mounted/client.crt']] };
  for (const row of concreteFields) {
    if (!/^"[^"]+"(?: \| "[^"]+")+$/.test(row.type)) continue;
    for (const literal of row.type.split(' | ')) {
      yield { when: [[row.path, JSON.parse(literal) as string]] };
    }
  }
}

function* scenarios(fields: Map<string, Setting>): Generator<Scenario> {
  yield* fieldScenarios(fields);
  yield* workspaceScenarios();
  yield {
    when: [['runtime.processRole', 'worker'], ['queues.defaultProvider', 'bullmq'], ['cache.redis.enabled', true]],
    with: { 'runtime.deploymentMode': 'standalone', 'database.type': 'sqlite', 'queues.providers': {} },
  };
  yield { when: [['workspace-execution.desktopStreaming.provider', 'livekit'], ['workspace-execution.desktopStreaming.connectionSource', 'explicit']] };
  yield { when: [['workspace-execution.profiles.reference.provider', 'kubernetes']] };
  yield { when: [['objectStorage.enabled', true], ['objectStorage.provider', 'azure'], ['objectStorage.azure.mode', 'cloud']] };
  yield { when: [['objectStorage.enabled', true], ['objectStorage.provider', 'azure'], ['objectStorage.azure.mode', 'recovery-owned']] };
  yield { when: [['nodeEnv', 'production'], ['objectStorage.enabled', true], ['objectStorage.provider', 'azure'], ['objectStorage.azure.mode', 'azurite']] };
  for (const feature of ['codeReview.enabled', 'runs.inMemory.failInterruptedRunsOnStartup.enabled', 'runtimeExecutor.enabled', 'workspace-executor.enabled']) {
    yield { when: [['runtime.deploymentMode', 'distributed'], [feature, true]] };
  }
  yield { when: [['runtime.deploymentMode', 'distributed'], ['objectStorage.enabled', true], ['objectStorage.provider', 'filesystem']] };
  for (const provider of ['filesystem', 'azure']) {
    yield { when: [['objectStorage.enabled', true], ['objectStorage.provider', provider]] };
  }
  yield { when: [['tools.capabilities.perplexity.enabled', true]] };
  yield { when: [['ai.llm.providers.perplexity.enabled', true]] };
  yield { when: [['tools.capabilities.tavily.enabled', true]] };
  yield { when: [['tools.capabilities.web.enabled', true]] };
  yield { when: [['tools.capabilities.web.enabled', true], ['tools.web.firecrawlFallbackEnabled', true]] };
  yield { when: [['runtimeExecutor.enabled', true], ['runtimeExecutor.mode', 'aci']] };
  yield { when: [['ai.llm.providers.anthropic.enabled', true]], with: { 'toolApprovals.enabled': true } };

  yield { when: [['notifications.push.fcm.enabled', true], ['notifications.push.fcm.credentialMode', 'azure_workload_identity']] };
  // Credential fields are validated when present and empty. Never supply real credentials.
  for (const { path } of fields.values()) {
    if (/^ai\.llm\.providers\.[^.]+\.(apiKey|aiToken|pat)$/.test(path)) {
      const enabled = path.slice(0, path.lastIndexOf('.')) + '.enabled';
      yield { when: [['nodeEnv', 'production'], [enabled, true]], with: { [path]: '' } };
    }
  }
}

function issueKey(issue: { path: PropertyKey[]; message: string }): string {
  return JSON.stringify([issue.path, issue.message]);
}

function scenarioBaseline(scenario: Scenario): Record<string, unknown> {
  if (scenario.baseline) return { ...scenario.baseline, ...scenario.with };
  const base = { ...scenario.with };
  for (const [path, value] of scenario.when) {
    if (value === true) {
      base[path] = false;
    } else if (path.includes('.')) {
      // Keep the same parent present in both parses. Its own required fields
      // must not become requirements of an unrelated enum choice.
      const parent = path.slice(0, path.lastIndexOf('.'));
      base[parent] ??= {};
    }
  }
  return base;
}

export function addConditions(fields: Map<string, Setting>): void {
  for (const scenario of scenarios(fields)) {
    addScenarioConditions(fields, scenario);
  }
}

function addScenarioConditions(fields: Map<string, Setting>, scenario: Scenario): void {
  const changes = Object.fromEntries(scenario.when);
  for (const path of Object.keys(changes)) {
    if (!schemaPath(path, fields)) throw new Error('Unknown condition path: ' + path);
  }
  const base = scenarioBaseline(scenario);
  const before = new Set(issues(base).map(issueKey));
  const label = [...scenario.when, ...Object.entries(scenario.with ?? {})].map(([path, value]) => {
    // Built-in tool IDs select individual switches within the capabilities map.
    const field = path.startsWith('tools.capabilities.') ? path : schemaPath(path, fields) ?? path;
    return typeof value === 'object' ? field + ' is configured' : `${field} = ${JSON.stringify(value)}`;
  }).join(' and ');
  for (const issue of issues({ ...base, ...changes })) {
    if (before.has(issueKey(issue))) continue;
    const path = schemaPath(issue.path.join('.'), fields);
    const row = path && fields.get(path);
    if (!row) continue;
    const condition = label + ' — ' + issue.message;
    row.conditions ??= [];
    if (!row.conditions.includes(condition)) row.conditions.push(condition);
  }
}
