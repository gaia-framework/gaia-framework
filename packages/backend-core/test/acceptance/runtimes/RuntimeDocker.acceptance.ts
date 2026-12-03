import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { MessageContentInput, ToolInvocationContentItem } from '../../../src/core/domain/models/messages/Message.js';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.ts';
import { clearDockerAcceptanceEnvironment } from '../support/dockerAcceptanceEnvironment.ts';

assert.equal(process.env.GAIA_RUN_RUNTIME_DOCKER_ACCEPTANCE, 'true', 'Explicit Docker opt-in is required');
const images = {
  NODE: process.env.GAIA_TEST_NODE_IMAGE,
  PYTHON: process.env.GAIA_TEST_JUPYTER_IMAGE,
  UBUNTU: process.env.GAIA_TEST_UBUNTU_IMAGE,
};
assert(Object.values(images).every(Boolean), 'Provide all three candidate image references');

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-runtime-acceptance-'));
const outcomes: Array<Record<string, RunApprovalJsonValue>> = [];
let stopBackend = () => Promise.resolve();

function updateInvocation(content: MessageContentInput[], invocation: ToolInvocationContentItem): void {
  const index = content.findIndex(item => item.type === 'tool_invocation'
    && item.toolInvocationId === invocation.toolInvocationId);

  if (index >= 0) content[index] = invocation;
  else content.push(invocation);
}

try {
  const template = await readFile(join(root, 'apps/backend/config.yaml'), 'utf8');
  clearDockerAcceptanceEnvironment(process.env);

  for (const match of template.matchAll(/\$\{([A-Z0-9_]+)(?::-.*?)?\}/g)) {
    if (match[1].endsWith('_ENABLED')) process.env[match[1]] = 'false';
  }

  const { createServer } = await import('node:net');
  const reservation = createServer();
  await new Promise<void>(done => reservation.listen(0, '127.0.0.1', done));
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>(done => reservation.close(() => done()));
  assert(![3000, 3001, 3002].includes(port));
  const base = `http://127.0.0.1:${port}`;
  const nonce = randomBytes(32).toString('hex');
  const email = `runtime-${nonce.slice(0, 40)}@example.test`;
  const password = `Fixture-${nonce.slice(0, 48)}!`;

  Object.assign(process.env, createAcceptanceAuthEnvironment(base), {
    HOST: '127.0.0.1', PORT: String(port), USE_HTTPS: 'false', NODE_ENV: 'development',
    GAIA_ENV: 'development', GAIA_FRAMEWORK_CONFIG_DIR: directory,
    API_BASE_URL: base, PUBLIC_API_BASE_URL: `${base}/api/v1`, FRONTEND_BASE_URL: base,
    ALLOWED_ORIGINS: base, FRONTEND_ALLOWED_URLS: base, AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY: base,
    GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined',
    DATABASE_TYPE: 'sqlite', SQLITE_FILENAME: join(directory, 'candidate.sqlite'), DATABASE_MIGRATIONS_MODE: 'auto',
    REDIS_ENABLED: 'false', QUEUE_PROVIDER: 'memory', GAIA_ROUTING_PROVIDER: 'local', GAIA_RATE_LIMIT_PROVIDER: 'memory',
    INITIAL_OWNER_EMAIL: email, INITIAL_OWNER_PASSWORD: password, GAIA_AUTH_EMAIL_ENABLED: 'true', GAIA_ACCESS_MODE: 'restricted',
    PASSWORD_RESET_TOKEN_HMAC_KEY: nonce, EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: nonce, IDENTITY_LINK_TOKEN_HMAC_KEY: nonce,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: nonce,
    BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'filesystem',
    BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'), BLOB_STORAGE_DELIVERY_SIGNING_KEY: nonce,
    ENABLE_KNOWLEDGE_GRAPH: 'false', OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', LOG_LEVEL: 'error',
    OPENAI_API_KEY: 'fixture-unused', OPENAI_LLM_PROVIDER_ENABLED: 'true', DEFAULT_MODEL: 'runtime-fixture/actions',
    AZURE_SPEECH_KEY: 'fixture-unused', AZURE_SPEECH_REGION: 'eastus', AWS_DEFAULT_REGION: 'us-east-1',
    AWS_EC2_METADATA_DISABLED: 'true', VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: 'true',
    GAIA_CONFIG_voiceMedia_backendModels: '{}',
    RUNTIME_EXECUTOR_ENABLED: 'true', RUNTIME_EXECUTOR_MODE: 'docker',
    GAIA_CONFIG_tools_capabilities_runtimeExecutor_enabled: 'true',
    RUNTIME_EXECUTOR_DOCKER_NODE_IMAGE: images.NODE,
    RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE: images.PYTHON,
    RUNTIME_EXECUTOR_DOCKER_UBUNTU_IMAGE: images.UBUNTU,
  });
  await writeFile(join(directory, 'config.yaml'), template);

  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'No vendor HTTP in runtime acceptance');

    return nativeFetch(input, init);
  };

  const provider: LLMProviderFactoryRegistration = {
    id: 'runtime-fixture',
    toolApprovals: { continuationCodec: { version: 1, encode: () => [null], decode: () => null } },
    create: ({ toolCalls }) => ({
      id: 'runtime-fixture',
      getModels: () => Promise.resolve([{
        id: 'runtime-fixture/actions', providerModel: 'runtime-fixture/actions', displayName: 'Runtime fixture',
        provider: 'Fixture', type: 'llm' as const, maxContextLength: 32768,
      }]),
      isValidModel: model => Promise.resolve(model === 'runtime-fixture/actions'),
      getResponse: () => Promise.reject(new Error('Use the streaming fixture')),
      async *getResponseStream(options) {
        assert(options.runId && options.toolExecutionContext);
        const text = options.messages.at(-1)?.content.find(item => item.type === 'text');
        assert(text?.type === 'text');
        const content: MessageContentInput[] = [];

        for await (const event of toolCalls.execute({
          runId: options.runId, userId: options.userId, model: options.model, baseMessageCount: options.messages.length,
          selectedTools: options.tools ?? [], calls: [{ providerCallId: randomUUID(), toolName: 'execute_runtime', arguments: JSON.parse(text.text) }],
          continuation: null, context: options.toolExecutionContext, abortSignal: options.abortSignal,
        })) {
          assert(event.kind !== 'approval_required', 'Runtime fixture expects an ungated sandbox tool');

          if (event.kind === 'completed') {
            assert.equal(event.outcomes[0]?.status, 'completed', JSON.stringify(event.outcomes));
            const output = event.outcomes[0].output;
            assert(output && typeof output === 'object' && !Array.isArray(output));
            outcomes.push(output);
          }

          if (event.kind === 'tool_invocation') {
            updateInvocation(content, event.toolInvocation);

            yield { type: 'message.tool_invocation.updated', event: 'message.tool_invocation.updated', toolInvocation: event.toolInvocation };
          }
        }

        content.push({ type: 'text', text: 'Runtime fixture finished.' });
        yield { type: 'message.completed', event: 'message.completed', message: { role: 'assistant', content } };
      },
    }),
  };

  console.log('Loading candidate backend for runtime acceptance');
  const { createGaiaBackend } = await import(new URL('../../../build/src/index.js', import.meta.url).href);
  const backend = createGaiaBackend().addLLMProviderFactory(provider);
  stopBackend = () => backend.shutdown();
  console.log('Starting isolated runtime backend');
  await backend.start();
  console.log('Signing into disposable runtime account');

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const { csrfToken } = await login.json() as { csrfToken: string };
  const headers = {
    cookie: login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '),
    origin: base, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken, 'Content-Type': 'application/json',
  };

  async function request(route: string, body?: unknown) {
    const response = await fetch(`${base}/api/v1${route}`, {
      headers, method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const value = await response.json() as Record<string, unknown>;
    assert(response.ok, `${route}: ${response.status} ${JSON.stringify(value)}`);

    return value;
  }

  const conversation = await request('/conversations', { title: 'Disposable runtime acceptance', model: 'runtime-fixture/actions' });
  const cases = [
    { runtimeType: 'node', input: "require('fs').writeFileSync('/mnt/data/result.txt','verified node');console.log('node runtime ok')", expected: 'verified node' },
    { runtimeType: 'python', input: "from pathlib import Path\nfrom pypdf import PdfWriter, PdfReader\nfrom io import BytesIO\nw=PdfWriter();w.add_blank_page(width=72,height=72)\nb=BytesIO();w.write(b);b.seek(0)\nassert len(PdfReader(b).pages)==1\nPath('/mnt/data/result.txt').write_text('verified python')\nprint('python runtime ok')", expected: 'verified python' },
    { runtimeType: 'ubuntu', input: "printf 'verified ubuntu' > /mnt/data/result.txt\nprintf 'ubuntu runtime ok\\n'", expected: 'verified ubuntu' },
  ];

  for (const scenario of cases) {
    const run = await request('/runs', {
      conversationId: conversation.id, model: 'runtime-fixture/actions', tools: [{ name: 'runtimeExecutor' }],
      providerStreamingEnabled: true,
      content: [{ type: 'text', text: JSON.stringify({ runtimeType: scenario.runtimeType, input: scenario.input }) }],
    });
    const deadline = Date.now() + 150_000;
    let state = await request(`/runs/${run.runId}`);

    while (['queued', 'running'].includes(String(state.status)) && Date.now() < deadline) {
      await delay(250);
      state = await request(`/runs/${run.runId}`);
    }

    assert.equal(state.status, 'completed', JSON.stringify(state));
    const output = outcomes.at(-1);
    assert(output);
    assert.equal(output.runtimeType, scenario.runtimeType);
    assert.equal(output.exitCode, 0, JSON.stringify(output));
    assert(typeof output.stdout === 'string');
    assert.match(output.stdout, new RegExp(`${scenario.runtimeType} runtime ok`));
    assert(Array.isArray(output.outputs));
    assert.equal(output.outputs.length, 1);
    const file = output.outputs[0];
    assert(file && typeof file === 'object' && !Array.isArray(file) && typeof file.mediaId === 'string');
    const media = await request(`/media/${file.mediaId}`);
    assert(typeof media.signedUrl === 'string' && new URL(media.signedUrl).origin === base);
    const download = await fetch(media.signedUrl, { signal: AbortSignal.timeout(15_000) });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), scenario.expected);
    console.log(`${scenario.runtimeType}: authenticated Run, Docker execution and artifact download passed`);
  }

  assert.equal(outcomes.length, cases.length);
} finally {
  try {
    await stopBackend();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
