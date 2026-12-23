import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { z } from 'zod';
import { BackendConfigSchema } from '../../packages/backend-core/src/config/schema.js';
import { joinStock, schemaSettings, type Setting } from './schema.js';

test('new schema fields, optional parents and inherited defaults appear without editing the reference', () => {
  const shape = z.object({
    futureProvider: z.object({ token: z.string(), enabled: z.boolean().default(false) }).optional(),
    timeout: z.object({ seconds: z.number().default(10) }).default({ seconds: 20 }),
    models: z.record(z.string(), z.object({ regions: z.array(z.string()) })),
  });
  const fields = schemaSettings(shape.extend({ models: shape.shape.models.optional() }));
  assert.equal(fields.get('futureProvider')?.presence, 'Optional');
  assert.equal(fields.get('futureProvider.token')?.presence, 'Required in parent');
  assert.equal(fields.get('futureProvider.enabled')?.core, false);
  assert.equal(fields.get('timeout.seconds')?.core, 10);
  assert.equal(fields.get('timeout.seconds')?.emptyConfig, 20);
  const stock = { extra: true, models: { 'v1.2': {regions: ['east', 'west']} } };
  const rows = joinStock(fields, stock);
  const entry = (path: string) => rows.find(row => row.path === path);
  assert.equal(entry('extra')?.presence, 'Stock only');
  assert.equal(entry('models.*')?.presence, 'Map entry');
  assert.equal(entry('models.*.regions[]')?.presence, 'Array item');
  assert.deepEqual(entry('models["v1.2"].regions[]')?.stockItems, ['east', 'west']);
  assert.ok(!Object.hasOwn(fields.get('models')!, 'stock'));
  assert.deepEqual(joinStock(fields, stock), rows);
});

test('structured alternatives preserve nested paths and branch-specific defaults, types and presence', () => {
  const shared = z.string().default('both');
  const options = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('small'), size: z.number().default(1), shared }),
    z.object({
      kind: z.literal('large'), size: z.string(), shared,
      disk: z.union([z.array(z.string()), z.record(z.string(), z.object({ capacity: z.number() }))]),
    }),
  ]);
  const fields = schemaSettings(z.object({ nodes: z.array(options) }));
  assert.equal(fields.get('nodes[]')?.type, 'object');
  assert.equal(fields.get('nodes[].kind')?.type, '"small" | "large"');
  assert.equal(fields.get('nodes[].shared')?.core, 'both');
  assert.equal(fields.get('nodes[].shared')?.conditions, undefined);
  const size = fields.get('nodes[].size');
  assert.equal(size?.core, undefined);
  assert.equal(size?.presence, 'Varies by variant');
  assert.equal(size?.type, 'number | string');
  assert.deepEqual(size?.conditions, [
    'nodes[].kind = "small" — number · Optional · Default 1',
    'nodes[].kind = "large" — string · Required in parent · No field default',
  ]);
  const nested = fields.get('nodes[].disk.*.capacity');
  assert.equal(nested?.presence, 'Required in parent');
  assert.ok(nested?.conditions?.some(note => note.includes('kind = "large"') && note.includes('alternative 2')));
  assert.ok(fields.has('nodes[].disk[]'));
});

test('the reference agrees with the defaults produced by parsing an empty app configuration', () => {
  const rows: Setting[] = JSON.parse(readFileSync(new URL('../../docs/static/config-reference.json', import.meta.url), 'utf8'));
  const fields = new Map(rows.map(row => [row.path, row]));
  function check(value: unknown, path: string) {
    const field = fields.get(path);
    assert.ok(field, path);
    assert.deepEqual(Object.hasOwn(field, 'emptyConfig') ? field.emptyConfig : field.core, value, path);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) check(child, path + '.' + key);
    }
  }
  for (const [key, value] of Object.entries(BackendConfigSchema.parse({}))) check(value, key);
});

test('every Vertex capability requires an explicit billing project and processing location', () => {
  for (const capability of ['llm', 'embeddings', 'images', 'videos', 'speech']) {
    const providers = { [capability]: { providers: { vertex: { enabled: true } } } };
    const missing = BackendConfigSchema.safeParse({ ai: providers });

    assert.equal(missing.success, false);
    assert.deepEqual(missing.error?.issues.map(issue => issue.path.join('.')), ['ai.vertex.project', 'ai.vertex.location']);
    assert.equal(BackendConfigSchema.safeParse({
      ai: { ...providers, vertex: { project: 'example-project', location: 'us-central1' } },
    }).success, true);
  }
});

test('the bundled configuration cannot reintroduce a retired key as a documented setting', () => {
  const fields = schemaSettings(z.object({ clients: z.object({ old: z.never().optional() }) }));
  assert.throws(() => joinStock(fields, { clients: { old: true } }), /retired setting clients\.old/);
});

test('the reference lists current native-client settings and omits retired keys', () => {
  const rows: Setting[] = JSON.parse(readFileSync(new URL('../../docs/static/config-reference.json', import.meta.url), 'utf8'));
  const fields = new Map(rows.map(row => [row.path, row]));
  for (const [oldKey, replacement] of [
    ['mobile.iosBundleIds', 'mobile.ios.bundleIds'],
    ['mobile.ios.selfHostedSignInEnabled', 'enabledNativeApps'],
    ['mobile.android.selfHostedSignInEnabled', 'enabledNativeApps'],
    ['desktop.winui.selfHostedSignInEnabled', 'enabledNativeApps'],
  ]) {
    const retired = 'auth.clients.' + oldKey;
    const next = 'auth.clients.' + replacement;
    assert.ok(!fields.has(retired), retired);
    assert.ok(fields.has(next), next);
    assert.ok(!fields.has(retired + '[]'));
  }
  assert.ok(rows.every(row => row.presence !== 'Must be omitted'));
});

test('generated reference preserves literal bindings and distinguishes conditional and stock-only settings', () => {
  const rows: Setting[] = JSON.parse(readFileSync(new URL('../../docs/static/config-reference.json', import.meta.url), 'utf8'));
  const fields = new Map(rows.map(row => [row.path, row]));
  assert.equal(fields.size, rows.length);
  assert.deepEqual(fields.get('codeReview.oidc.approvedWorkflows')?.stock, [
    { ref: '${CODE_REVIEW_APPROVED_WORKFLOW_REF:-""}' },
    { ref: '${CODE_REVIEW_ADDITIONAL_APPROVED_WORKFLOW_REF:-""}' },
  ]);
  assert.equal(fields.has('codeReview.oidc.approvedWorkflows[].sha'), false);
  const iterations = fields.get('ai.llm.options.maxToolCallIterations');
  assert.equal(iterations?.core, 10);
  assert.equal(iterations?.stock, '${GAIA_MAX_TOOL_CALL_ITERATIONS:-100}');
  assert.equal(fields.get('database.postgres.port')?.presence, 'Stock only');
  assert.equal(fields.get('ai.embeddings.profiles.*.dimension')?.presence, 'Required in parent');
  const streaming = 'workspace-execution.desktopStreaming';
  assert.equal(fields.get(streaming + '.provider')?.type, '"https" | "disabled" | "livekit"');
  assert.equal(fields.get(streaming + '.connectionSource')?.core, 'realtimeMedia');
  assert.equal(fields.get(streaming + '.connection.apiSecret')?.presence, 'Required in parent');
  const pool = 'workspace-execution.profiles.*.kubernetes';
  const machine = 'workspace-execution.profiles.*.machine';
  const hosted = 'workspace-execution.hostedAzure';
  assert.equal(fields.get(pool + '.architecture')?.core, 'linux/amd64');
  assert.equal(fields.get(pool + '.admission.maxActive')?.core, 8);
  for (const [path, trigger] of [
    ['workflows.temporal-cloud.address', 'workflows.temporal-cloud.enabled = true'],
    ['workflows.temporal-cloud.apiKey', 'Temporal Cloud requires an API key or a client certificate'],
    ['workflows.temporal-cloud.privateKeyFile', 'A client certificate requires its private key file'],
    ['workflows.temporal-self-hosted.tls', 'Temporal credentials and Cloud connections require TLS'],
    ['ai.llm.providers.ollama-cloud.apiKey', 'ai.llm.providers.ollama-cloud.enabled = true — An API key is required'],
    ['ai.llm.providers.amazon.apiKey', 'ai.llm.providers.amazon.enabled = true — An API key is required'],
    ['ai.llm.providers.zai.apiKey', 'ai.llm.providers.zai.enabled = true — An API key is required'],
    ['ai.llm.providers.silkcompute.apiKey', 'ai.llm.providers.silkcompute.enabled = true — An API key is required'],
    ['ai.llm.providers.opencode.apiKey', 'ai.llm.providers.opencode.enabled = true — An API key is required'],
    ['ai.llm.providers.togetherai.apiKey', 'ai.llm.providers.togetherai.enabled = true — An API key is required'],
    [pool, 'workspace-execution.profiles.*.provider = "kubernetes"'],
    ['workspace-execution.profiles', 'Kubernetes workspaces require durable execution and HTTPS/WSS callbacks'],
    [pool + '.sandbox', 'The Kata runtime requires signed in-guest policies and a process limit'],
    [machine + '.desktopMaxFps', 'High frame rate requires a GUI machine profile'],
    [machine, 'Machine execution requires the Docker engine'],
    [machine + '.guiProfile', 'GUI machine profile is below the supported workspace minimum'],
    ['workspace-execution.defaultProfile', 'Default workspace profile must exist and be enabled'],
    [machine + '.guiActivityVersion', 'GUI activity tracking requires a private GUI profile'],
    [hosted, 'Hosted Computers require PostgreSQL, enabled machine management, durable workspaces and TLS callback routes'],
    [hosted + '.profileId', 'Hosted Computers require a separate enabled amd64 machine profile'],
    [streaming, 'Configure valid LiveKit credentials and TLS endpoints for desktop streaming'],
    [streaming + '.profileIds', 'Desktop streaming profiles must refer to configured GUI machine profiles'],
    ['objectStorage.azure.recoveryOwned', 'Recovery-owned Blob mode requires its complete independent route and TLS profile'],
    [streaming + '.profileIds[]', streaming + '.provider = "livekit"'],
    [streaming + '.connection', streaming + '.connectionSource = "explicit"'],
    ['workspace-execution.hostedAzure.allocatorCredential.tokenFile', 'allocatorCredential.kind = "workload-identity"'],
    ['workspace-execution.hostedAzure.allocatorCredential.certificatePath', 'allocatorCredential.kind = "certificate"'],
    ['database.postgres.host', 'database.type = "pg"'],
    ['knowledge.extraction.azure', 'knowledge.extraction.provider = "azure"'],
    ['cache.redis.enabled', 'runtime.deploymentMode = "distributed"'],
    ['auth.webauthn.rpId', 'auth.webauthn.enabled = true'],
    ['integrations.perplexity.apiKey', 'tools.capabilities.perplexity.enabled = true'],
    ['integrations.perplexity.apiKey', 'ai.llm.providers.perplexity.enabled = true'],
    ['email.host', 'email.enabled = true'],
    ['ai.llm.providers.openai.apiKey', 'nodeEnv = "production"'],
  ]) {
    assert.ok(fields.get(path)?.conditions?.some(note => note.includes(trigger)), path);
  }
});
