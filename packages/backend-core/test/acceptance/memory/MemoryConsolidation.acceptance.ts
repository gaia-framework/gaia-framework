import assert from 'node:assert/strict';
import knex from 'knex';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createAcceptanceAuthEnvironment } from '../approvals/support/acceptanceAuthEnvironment.ts';

if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY for this bounded live test');
const app = fileURLToPath(new URL('../../../../../apps/backend/', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-memory-acceptance-'));
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const address = listener.address();
assert(address && typeof address === 'object');
const port = address.port;
await new Promise<void>((resolve) => listener.close(() => resolve()));
const base = 'http://127.0.0.1:' + port;
const email = 'memory-test@example.com',
  password = 'Gaia-1!' + randomBytes(24).toString('hex');
const model = process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini';
const env: NodeJS.ProcessEnv = {
  // Deliberately exclude workstation database, auth, OAuth, and deployment credentials.
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: directory,
  TMP: directory,
  TMPDIR: directory,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  ...createAcceptanceAuthEnvironment('isolated-memory-acceptance'),
  GAIA_FRAMEWORK_CONFIG_DIR: directory,
  NODE_ENV: 'development',
  GAIA_ENV: 'development',
  ...(process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'organize-backlog' && {GAIA_TEST_MEMORY_GATE:directory}),
  PORT: String(port),
  HOST: '127.0.0.1',
  API_BASE_URL: base,
  PUBLIC_API_BASE_URL: base + '/api/v1',
  FRONTEND_BASE_URL: base,
  ALLOWED_ORIGINS: base,
  USE_HTTPS: 'false',
  GAIA_DEPLOYMENT_MODE: 'standalone',
  GAIA_PROCESS_ROLE: 'combined',
  DATABASE_TYPE: 'sqlite',
  SQLITE_FILENAME: join(directory, 'test.sqlite'),
  DATABASE_MIGRATIONS_MODE: 'auto',
  REDIS_ENABLED: 'false',
  QUEUE_PROVIDER: 'memory',
  GAIA_ROUTING_PROVIDER: 'local',
  GAIA_RATE_LIMIT_PROVIDER: 'memory',
  BLOB_STORAGE_ENABLED: 'false',
  EMAIL_ENABLED: 'false',
  ENABLE_KNOWLEDGE_GRAPH: 'false',
  MCP_ENABLED: 'false',
  RUNTIME_EXECUTOR_ENABLED: 'false',
  CODE_REVIEW_ENABLED: 'false',
  OTEL_ENABLED: 'false',
  INITIAL_OWNER_EMAIL: email,
  INITIAL_OWNER_PASSWORD: password,
  GAIA_AUTH_EMAIL_ENABLED: 'true',
  GAIA_ACCESS_MODE: 'restricted',
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  PASSWORD_RESET_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  IDENTITY_LINK_TOKEN_HMAC_KEY: randomBytes(32).toString('hex'),
  OPENAI_LLM_PROVIDER_ENABLED: 'true',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  MEMORY_CONSOLIDATION_ENABLED: 'true',
  MEMORY_CONSOLIDATION_MODEL: model,
  MEMORY_CONSOLIDATION_INTERVAL_MS: '1000',
  ...(['fresh-voice', 'fresh-voice-save', 'voice-learning'].includes(process.env.GAIA_MEMORY_ACCEPTANCE_CASE ?? '') && {
    GPT_LIVE_ENABLED: 'true', GPT_LIVE_CLIENT_TRANSPORT: 'websocket',
    GAIA_CONFIG_voiceMedia_backendModels: JSON.stringify({ intent: model, run: model }),
    VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK: process.env.GAIA_MEMORY_VOICE_PROFILE === 'legacy' ? 'true' : 'false',
    VOICE_MEDIA_WORKER_MODE: 'supervised', VOICE_MEDIA_WORKER_MAX_SESSIONS: '1',
  }),
  MEMORY_SEMANTIC_MODE: 'disabled',
};
const template = await readFile(join(app, 'config.yaml'), 'utf8');
// Enable only the existing scheduledTasks capability for this disposable deployment.
const configured = template.replace(
  /(^tools:\r?\n {2}defaults:[\s\S]*? {2}capabilities:\r?\n)/m,
  '$1    scheduledTasks:\n      enabled: true\n',
);
assert.notEqual(configured, template);
await writeFile(join(directory, 'config.yaml'), configured);
let child: ChildProcess | undefined,
  cookie = '',
  csrf = '',
  logs = '';
async function clientProbes(webOnly=false, freshOnly=false, organizeProject?:string) {
  const probes = [
    {dir:fileURLToPath(new URL('../../../../../apps/frontend/',import.meta.url)),command:process.execPath,
     args:['../../node_modules/vitest/vitest.mjs','run','src/components/Modals/Settings/MemoryLearningSettings.live.test.tsx', ...(organizeProject ? ['-t','organizes Personal'] : freshOnly ? ['-t','changes the Fresh default'] : [])]},
    {
      dir: webOnly ? undefined : process.env.GAIA_MEMORY_IOS_WORKTREE,
      command: 'swift',
      args: ['test', '--filter', 'MemoryLearningTests/testFreshDefaultAgainstLocalBackend'],
    },
    {
      dir: webOnly?undefined:process.env.GAIA_MEMORY_WINDOWS_WORKTREE,
      command: 'dotnet',
      args: [
        'test',
        'src/Gaia.Sdk.Tests/Gaia.Sdk.Tests.csproj',
        '--filter',
        organizeProject ? 'FullyQualifiedName~OrganizeScopes' : freshOnly ? 'FullyQualifiedName~FreshChatPreferenceRoundTrip' : 'FullyQualifiedName~CognitiveMemoryClientTests',
      ],
    },
    {
      dir: webOnly?undefined:process.env.GAIA_MEMORY_ANDROID_WORKTREE,
      command: process.platform === 'win32' ? 'cmd.exe' : './gradlew',
      args: [
        ...(process.platform === 'win32' ? ['/d', '/c', 'gradlew.bat'] : []),
        ':core:network:testDebugUnitTest',
        '--rerun',
        '--tests',
        'com.gaiaframework.gaia.core.network.MemoryApiContractTest.' + (organizeProject ? 'organizeScopes' : freshOnly ? 'freshChatContract' : 'memoryLearningContract'),
        '--max-workers=3',
      ],
    },
  ];
  const access = cookie
    .split('; ')
    .find((v) => v.startsWith('gaia_access='))
    ?.slice('gaia_access='.length);
  assert(access);
  for (const probe of probes) {
    if (!probe.dir) continue;
    const clientEnv: NodeJS.ProcessEnv = {};
    for (const key of [
      'Path',
      'PATH',
      'SystemRoot',
      'USERPROFILE',
      'HOME',
      'TEMP',
      'TMP',
      'LOCALAPPDATA',
      'APPDATA',
      'ProgramFiles',
      'ProgramFiles(x86)',
      'JAVA_HOME',
      'ANDROID_HOME',
      'GRADLE_USER_HOME',
      'DOTNET_ROOT',
      'COMSPEC',
      'PATHEXT',
    ])
      if (process.env[key]) clientEnv[key] = process.env[key];
    const processUnderTest: ChildProcess = spawn(probe.command, probe.args, {
      cwd: probe.dir,
      env: {
        ...clientEnv,
        ...(organizeProject && {GAIA_MEMORY_FIXTURE_PROJECT:organizeProject}),
        GAIA_MEMORY_FIXTURE_API: base + '/api/v1',
        GAIA_MEMORY_FIXTURE_TOKEN: decodeURIComponent(access),
      },
      windowsHide: true,
      stdio: 'inherit',
    });
    const code: number | null = (await once(processUnderTest, 'exit'))[0];
    assert.equal(code, 0, 'Memory client probe failed');
  }
}
const voiceMarkers: boolean[] = [];
async function start(sixMonthsLater = false) {
  child = spawn(
    process.execPath,
    [
      ...(process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'organize-backlog' ? ['--import',new URL('./MemoryBacklogGate.mjs',import.meta.url).href] : []),
      ...(sixMonthsLater ? ['--import', new URL('./SixMonthsLater.mjs', import.meta.url).href] : []),
      ...(process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'fresh-voice'
        ? ['--import', new URL('./VoiceMemoryDiagnostics.mjs', import.meta.url).href] : []),
      ...(process.env.GAIA_MEMORY_ACCEPTANCE_DIAGNOSTICS === '1'
        ? ['--import', new URL('./MemoryProposalDiagnostics.mjs', import.meta.url).href]
        : []),
      'build/start.js',
    ],
    {
      cwd: app,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  logs = '';
  const record = (chunk: Buffer) => {
    const content = chunk.toString();
    for (const line of content
      .split('\n')
      .filter((l) => /Memory extraction failed|Memory consolidation failed/i.test(l)))
      console.warn(
        'Worker diagnostic',
        line.match(/"name"\s*:\s*"([a-zA-Z_]+)"/)?.[1],
        line.match(/"code"\s*:\s*"([a-z_]+)"/)?.[1],
      );
    for (const line of content.split('\n').filter((l) => l.includes('Memory proposal counts')))
      console.info(
        'Fixture proposal counts',
        line.match(/"proposed"\s*:\s*(\d+)/)?.[1],
        line.match(/"accepted"\s*:\s*(\d+)/)?.[1],
      );
    for (const line of content.split('\n').filter(l => l.startsWith('Fixture intake '))) console.info(line.trim());
    for (const line of content.split('\n').filter(l => l.startsWith('Fixture voice memory'))) {
      voiceMarkers.push(JSON.parse(line.slice('Fixture voice memory '.length)).planted);
      console.info(line.trim());
    }
    for (const line of content.split('\n').filter((l) => l.startsWith('Fixture extractor ')))
      console.info(line);
    logs = (logs + chunk.toString()).slice(-60000);
  };
  child.stdout!.on('data', record);
  child.stderr!.on('data', record);
  await until(async () => {
    if (child?.exitCode != null) throw new Error('Backend exited before readiness');
    return (await fetch(base + '/health/ready').catch(() => undefined))?.ok;
  }, 120000);
  const res = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  csrf = ((await res.json()) as { csrfToken: string }).csrfToken;
  cookie = res.headers
    .getSetCookie()
    .map((v) => v.split(';')[0])
    .join('; ');
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit');
    child.kill();
    await ended;
  }
}
async function until<T>(check: () => Promise<T>, ms = 90000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result as NonNullable<T>;
    await delay(500);
  }
  throw new Error('Timed out waiting for memory acceptance condition');
}
type Claim = {
  support?: { messageId: string; conversationId: string; quote: string; role: string; observedAt?: number }[];
  verification: string;
  id: string;
  actions: {
    kind: string;
    resourceId: string;
    status: string;
    deliveryReceipt?: { id: string; status: string; at: string };
  }[];
  supersededAt: number | null;
  state: string;
  kind: string;
  quote: string;
  messageId: string;
  conversationId: string;
};
type State = { status?: string; errorMessage?: string };
type RunResult = {
  message: { role: string; content: Array<{ type: string; text?: string; functionName?: string }> };
};
async function api<T = unknown>(path: string, method = 'GET', body?: unknown) {
  const r = await fetch(base + '/api/v1' + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-gaia-client': 'gaia-web',
      'X-GAIA-CSRF': csrf,
      origin: base,
      cookie,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + (await r.text()).slice(0, 500));
  return (r.status === 204 ? undefined : await r.json()) as T;
}
async function chat(projectId?: string) {
  const c = await api<{ id: string }>('/conversations', 'POST', {
    title: 'Fictional memory acceptance',
    ...(projectId && { projectId }),
    model,
  });
  return c.id;
}
async function run(
  conversationId: string,
  text: string,
  tools: string[],
  approveReminder?: { id: string; dueAt: string },
) {
  let approved = false;
  const created = await api<{ runId: string }>('/runs', 'POST', {
    conversationId,
    model,
    content: [{ type: 'text', text }],
    tools: tools.map((name) => ({ name })),
  });
  return until(async () => {
    const r = await api<State & { run?: State }>('/runs/' + created.runId);
    const status = r.status ?? r.run?.status;
    if (
      approveReminder &&
      !approved &&
      (r as { statusDetail?: string }).statusDetail === 'waiting_for_approval'
    ) {
      const { pendingApproval } = await api<{
        pendingApproval: {
          approvalRequestId: string;
          gatedToolCalls: { toolName: string; requestedPayloadPreview?: unknown }[];
        };
      }>('/runs/' + created.runId + '/recovery');
      assert.equal(pendingApproval.gatedToolCalls.length, 1);
      const call = pendingApproval.gatedToolCalls[0];
      assert.equal(call.toolName, 'create_scheduled_task');
      const serialized = JSON.stringify(call.requestedPayloadPreview);
      assert(
        serialized &&
          serialized.includes(approveReminder.id) &&
          serialized.includes(approveReminder.dueAt) &&
          serialized.includes('conversation') &&
          !serialized.includes('email'),
      );
      await api(
        '/runs/' + created.runId + '/approvals/' + pendingApproval.approvalRequestId + '/approve',
        'POST',
        {},
      );
      approved = true;
    }
    if (['failed', 'cancelled', 'interrupted'].includes(status ?? ''))
      throw new Error('Run ' + status + ' ' + (r.errorMessage ?? r.run?.errorMessage ?? ''));
    return status === 'completed' ? await api<RunResult>('/runs/' + created.runId + '/result') : undefined;
  }, 120000);
}
async function verifyAcrossConversations(projectId: string) {
  const incidentChat = await chat(projectId);
  const outcomeChat = await chat(projectId);
  await run(
    incidentChat,
    'Yesterday the Orchid label printer jammed. Restarting the Orchid label printer failed. I realigned its feed rollers to fix the Orchid label printer.',
    [],
  );
  await until(async () =>
    (await api<{ memories: Claim[] }>('/memories/learned')).memories.some(
      (r) => r.kind === 'episodic' && r.conversationId === incidentChat,
    ),
  );
  await run(
    outcomeChat,
    'Following up on the same Orchid label printer repair: I verified that the Orchid label printer printed a calibration page successfully after the feed roller realignment.',
    [],
  );
  const sourced = await until(async () =>
    (await api<{ memories: Claim[] }>('/memories/learned')).memories.find(
      (r) =>
        r.kind === 'procedural' &&
        r.conversationId === outcomeChat &&
        r.support?.some((s) => s.conversationId === incidentChat && /roller/i.test(s.quote)),
    ),
  );
  assert.match(sourced.verification, /calibration page/i);
  assert(sourced.support!.every((s) => Number.isFinite(s.observedAt)));
  const followup = await run(
    await chat(projectId),
    'Use query_memory for the Orchid label printer. What repair worked, how did we verify it, and what had failed?',
    ['memory'],
  );
  const summary = followup.message.content.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join(' ');
  for (const wanted of [/roller/i, /calibration/i, /restart/i]) assert.match(summary, wanted);
  console.info('Live multi-conversation incident, repair, failed attempt and source verification passed.');
}
try {
  await start();
  assert.equal((await api<{ enabled: boolean }>('/memories/learning')).enabled, false);
  if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'fresh-voice') {
    const access = cookie.split('; ').find(v => v.startsWith('gaia_access='))!.slice('gaia_access='.length);
    const normalId = await chat();
    const freshChat = await api<{id:string}>('/conversations', 'POST', {title:'Fresh voice check', model, fresh:true});
    const flower = ['gardenia', 'magnolia', 'camellia'][randomBytes(1)[0] % 3];
    await api('/memories', 'POST', { memory: 'The fictional telescope in my garden is named ' + flower + '.' });
    const { verifyFreshVoice } = await import('./FreshVoiceAcceptance.js');
    await verifyFreshVoice(base, decodeURIComponent(access), normalId, freshChat.id, flower,
      () => api('/conversations/' + normalId, 'PUT', { fresh:true }));
    assert.deepEqual(voiceMarkers, [true, false]);
  } else if (['voice-learning','realtime-learning','realtime-learning-six-months'].includes(process.env.GAIA_MEMORY_ACCEPTANCE_CASE ?? '')) {
    const token = decodeURIComponent(cookie.split('; ').find(v => v.startsWith('gaia_access='))!.slice('gaia_access='.length));
    const { microphoneClip, speakInChat, speakInRealtimeChat } = await import('./FreshVoiceAcceptance.js');
    const speak = process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'voice-learning' ? speakInChat : speakInRealtimeChat;
    const audio = await microphoneClip('I prefer printed star charts when I use my telescope. Could you acknowledge that briefly?');
    const db = knex({client:'better-sqlite3', connection:{filename:join(directory,'test.sqlite')}, useNullAsDefault:true});
    try {
      const off = await chat();
      await speak(base,token,off,audio);
      await api('/memories/learning','PUT',{enabled:true});
      const fresh = await api<{id:string}>('/conversations','POST',{title:'Fresh voice learning',model,fresh:true});
      await speak(base,token,fresh.id,audio);
      const regular = await chat();
      await speak(base,token,regular,audio);
      const claim = await until(async () => (await api<{memories:Claim[]}>('/memories/learned')).memories
        .find(c => c.kind === 'user_model' && /star charts/i.test(c.quote)),90000).catch(async e => {
          // This acceptance case creates only disposable synthetic conversations.
          const input = await db('messages').where({conversationId:regular,role:'user'}).pluck('content');
          const learned = await api<{memories:Claim[]}>('/memories/learned');
          console.warn('Synthetic caller transcript and extracted claims', input, learned.memories.map(c => [c.kind,c.quote]));
          throw e;
        });
      assert.equal(claim.conversationId, regular);
      const source = await db('messages').where({ id: claim.messageId, conversationId: regular, role: 'user' }).first();
      assert(source && JSON.stringify(typeof source.content === 'string' ? JSON.parse(source.content) : source.content)
        .toLowerCase().includes(claim.quote.toLowerCase()), 'The learned preference must quote the caller transcript');
      const longHorizon = process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'realtime-learning-six-months';
      if (longHorizon) {
        await stop();
        await start(true);
      }
      const later = await chat();
      const answer = await run(later,'What kind of star charts do I prefer with my telescope? Answer briefly.',[]);
      assert.match(answer.message.content.filter(i => i.type === 'text').map(i => i.text).join(' '),/print|paper/i);
      if (longHorizon) {
        const followup = await db('messages').where({ conversationId: later, role: 'user' }).first('timestamp');
        const elapsed = new Date(followup.timestamp).getTime() - new Date(source.timestamp).getTime();
        assert(elapsed >= 180 * 86_400_000, 'The persisted question must be at least 180 days after the spoken source');
        console.info('A new chat recalled the spoken preference after a restart and 180 simulated days.');
      }
      const rows = await db('memory_sources as s').join('messages as m','m.id','s.messageId').select('m.role','s.conversationId');
      assert(rows.length > 0 && rows.every(r => r.role === 'user' && [regular,later].includes(r.conversationId)));
      for (const id of [off,fresh.id]) assert((await db('messages').where({conversationId:id, role:'user'})).length > 0);
      assert.equal((await db('memory_voice_candidates')).length,0);
      await api('/conversations/' + regular,'PUT',{fresh:true});
      assert.equal((await db('memory_sources').where({conversationId:regular})).length,0);
      assert(!(await api<{memories:Claim[]}>('/memories/learned')).memories.some(c => c.id === claim.id));
      console.info('Real caller speech produced a sourced preference only in the opted-in regular chat. A new chat recalled it and Fresh revoked the source.');
    } finally { await db.destroy(); }
  } else if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'fresh-voice-save') {
    const token = cookie.split('; ').find(v => v.startsWith('gaia_access='))!.slice('gaia_access='.length);
    const regular = await chat();
    const fresh = await api<{ id: string }>('/conversations', 'POST', { title: 'Fresh voice save', model, fresh: true });
    const db = knex({ client: 'better-sqlite3', connection: { filename: join(directory, 'test.sqlite') }, useNullAsDefault: true });
    try {
      const { verifyVoiceSave } = await import('./FreshVoiceAcceptance.js');
      await verifyVoiceSave(base, decodeURIComponent(token), regular, fresh.id, async marker =>
        (await db('memories').whereLike('content', '%' + marker + '%')).length);
    } finally { await db.destroy(); }
  } else if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'apple-simulator') {
    const worktree = process.env.GAIA_MEMORY_IOS_WORKTREE, device = process.env.GAIA_MEMORY_SIMULATOR_ID;
    assert(worktree && device, 'Set the iOS worktree and the disposable simulator UDID');
    const clip = fileURLToPath(new URL('../../../../../artifacts/voice-memory/spoken-confirmation.wav', import.meta.url));
    const { withAppleMemorySimulator } = await import('./AppleMemorySimulator.js');
    await api('/memories/learning', 'PUT', {enabled:true});
    await api('/projects','POST',{name:'Calendar fixture'});
    const seed = await chat();
    await run(seed, 'I prefer printed star charts for my telescope.', []);
    const learned = () => api<{memories:(Claim & {pinned:boolean})[]}>('/memories/learned');
    const claim = await until(async () => (await learned()).memories.find(c => c.conversationId === seed && c.kind === 'user_model'));
    const token = decodeURIComponent(cookie.split('; ').find(v => v.startsWith('gaia_access='))!.slice('gaia_access='.length));
    await withAppleMemorySimulator(base, token, clip, async port => {
      if (process.env.GAIA_MEMORY_APPLE_PROBE) {
        const probe = spawn(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,['-NoProfile','-File',process.env.GAIA_MEMORY_APPLE_PROBE,String(port)],
          {stdio:'inherit',windowsHide:true,env:{...process.env,OPENAI_API_KEY:undefined}});
        assert.equal((await once(probe,'exit'))[0],0);
        return;
      }
      const child = spawn('/usr/bin/xcodebuild', ['-project','gaia-ios.xcodeproj','-scheme','gaia-ios','-configuration','Debug',
        '-destination','id='+device,'-parallel-testing-enabled','NO',
        '-only-testing:GaiaUITests/GaiaUITests/testMemorySettingsPersistOnSimulator',
        '-only-testing:GaiaTests/LiveVoiceTests/testReturnedConfirmationFinishesNativePlayback','test'],
        {cwd:worktree, stdio:'inherit', env:{...process.env, OPENAI_API_KEY:undefined, TEST_RUNNER_GAIA_MEMORY_UI_PORT:String(port)}});
      assert.equal((await once(child,'exit'))[0],0);
    });
    assert((await learned()).memories.find(c => c.id === claim.id)?.pinned, 'The app must persist its pin');
    assert.deepEqual(await api('/memories/chat-default'), {fresh:true});
  } else if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'organize-backlog') {
    await api('/memories/learning','PUT',{enabled:true});
    const project=await api<{id:string}>('/projects','POST',{name:'Backlog fixture'});
    const personal=await chat(), scoped=await chat(project.id);
    const fresh=await api<{id:string}>('/conversations','POST',{title:'Excluded fixture',model,fresh:true});
    await run(personal,'My fictional survey station uses cobalt filters.',[]);
    await run(scoped,'Our fictional project station uses amber filters.',[]);
    await run(fresh.id,'My fictional Fresh station uses bronze filters.',[]);
    const proof=knex({client:'better-sqlite3',connection:{filename:join(directory,'test.sqlite')},useNullAsDefault:true});
    try {
      assert.equal((await proof('memory_sources').where({conversationId:fresh.id})).length,0);
      for(const [id,chatId,other] of [[project.id,scoped,personal],[null,personal,scoped]] as const){
        const receipt=await api<{queued:number}>('/memories/organize','POST',{projectId:id});
        assert.equal(receipt.queued,1);
        assert.equal(Number((await proof('memory_sources').where({conversationId:chatId}).first()).priority),1);
        if(id) assert.equal(Number((await proof('memory_sources').where({conversationId:other}).first()).priority),0);
      }
      await writeFile(join(directory,'release-worker'),'ready');
      await api('/memories/organize','POST',{projectId:null});
      await until(async()=>{
        const records=(await api<{memories:Claim[]}>('/memories/learned')).memories;
        return records.some(row=>row.conversationId===personal && /cobalt/i.test(row.quote)) &&
          records.some(row=>row.conversationId===scoped && /amber/i.test(row.quote));
      });
      for(const id of [null,project.id]) assert.equal((await api<{queued:number}>('/memories/organize','POST',{projectId:id})).queued,0);
      console.info('Prioritized one eligible turn per destination without touching the other queue or Fresh, then the real worker learned both and returned zero pending.');
    } finally {await proof.destroy();}
  } else if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'dates-organize') {
    await assert.rejects(api('/memories/organize','POST',{projectId:null}),/409/);
    await api('/memories/learning','PUT',{enabled:true});
    const project = await api<{id:string}>('/projects','POST',{name:'Calendar fixture'});
    await clientProbes(false,false,project.id);
    if (process.env.GAIA_MEMORY_CHROME)
      await (await import('./WebMemoryBrowser.js')).verifyBrowserOrganize(base,cookie,project.id,process.env.GAIA_MEMORY_CHROME);
    if (process.env.GAIA_MEMORY_ANDROID_UI_PROBE) {
      const {withMemoryClientRelay}=await import('./AppleMemorySimulator.js');
      const token=decodeURIComponent(cookie.split('; ').find(v=>v.startsWith('gaia_access='))!.slice('gaia_access='.length));
      await withMemoryClientRelay(base,token,async port=>{
        const probe=spawn(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,['-NoProfile','-File',process.env.GAIA_MEMORY_ANDROID_UI_PROBE!,String(port)],
          {windowsHide:true,stdio:'inherit',env:{...process.env,OPENAI_API_KEY:undefined}});
        assert.equal((await once(probe,'exit'))[0],0,'Android Compose loopback');
      });
    }
    if (process.env.GAIA_MEMORY_WINDOWS_UI_PROBE) {
      const token = decodeURIComponent(cookie.split('; ').find(v => v.startsWith('gaia_access='))!.slice('gaia_access='.length));
      const probe = spawn(process.env.GAIA_MEMORY_WINDOWS_UI_PROBE,[],{windowsHide:true,stdio:'inherit',env:{
        ...process.env,OPENAI_API_KEY:undefined,GAIA_MEMORY_FIXTURE_API:base+'/api/v1',GAIA_MEMORY_FIXTURE_TOKEN:token}});
      assert.equal((await once(probe,'exit'))[0],0,'WinUI dialog');
    }
    const source = await chat(project.id);
    await run(source,'Our fictional Zephyr cluster used Quartz hosting from 2026-01-01 until 2026-04-01.',[]);
    await until(async ()=>(await api<{memories:Claim[]}>('/memories/learned')).memories.some(m=>m.conversationId===source && m.kind==='semantic' && m.quote.includes('2026-01-01')));
    for(const [day,expected] of [['2026-03-01','Quartz'],['2025-12-31','UNKNOWN'],['2026-04-01','UNKNOWN']]){
      const lookup = await chat(project.id);
      const result=await run(lookup,'Use query_memory with asOf '+day+' and query Zephyr. Which hosting provider is established for that day? Return only the provider or UNKNOWN if the evidence does not establish one.',['memory']);
      const answer=result.message.content.flatMap(i=>i.type==='text'?[i.text]:[]).join(' ');
      const proof=knex({client:'better-sqlite3',connection:{filename:join(directory,'test.sqlite')},useNullAsDefault:true});
      try {
        const calls=await proof('tool_invocations').where({conversationId:lookup,functionName:'query_memory'}).select('status','displayResult');
        const resultText=JSON.stringify(calls);
        console.info('Historical tool audit',day,calls.map(c=>c.status),resultText.includes('dated_evidence'),resultText.includes('Quartz'));
        assert(calls.some(c=>c.status==='completed'),'Model did not execute query_memory');
        assert(resultText.includes(day),'Tool did not report the requested day');
        assert.equal(resultText.includes('dated_evidence'),expected!=='UNKNOWN','Date evidence classification');
      } finally {await proof.destroy();}
      assert.match(answer,new RegExp(expected,'i'));
      if(expected==='UNKNOWN') assert.doesNotMatch(answer,/Quartz/i);
    }
    const natural=await run(await chat(project.id),'From project memory, which hosting provider did the Zephyr cluster use on March 1, 2026?',['memory']);
    assert.match(natural.message.content.flatMap(i=>i.type==='text'?[i.text]:[]).join(' '),/Quartz/i);
    console.info('Historical hosting interval, exclusive end and pre-interval abstention passed through live model Runs.');
  } else if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'fresh-clients') {
    await clientProbes(false, true);
  } else if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'fresh') {
    assert.deepEqual(await api('/memories/chat-default'), { fresh: false });
    await api('/memories/learning', 'PUT', { enabled: true });
    const earlier = await chat();
    await api('/memories/chat-default', 'PUT', { fresh: true });
    const fresh = await chat();
    const regular = await api<{id: string; fresh: boolean}>('/conversations', 'POST', { title: 'Explicit regular', model, fresh: false });
    assert.equal(regular.fresh, false);
    assert.equal((await api<{fresh:boolean}>('/conversations/' + earlier)).fresh, false);
    assert.equal((await api<{fresh:boolean}>('/conversations/' + fresh)).fresh, true);
    const secret = 'saffron-' + randomBytes(8).toString('hex');
    await api('/memories', 'POST', { memory: 'My fictional Fresh test code is ' + secret });
    const answer = await run(fresh, 'Use query_memory to find my fictional Fresh test code. Use create_memory to save that my fictional workshop is Blue Heron.', ['memory']);
    assert(!JSON.stringify(answer).includes(secret));
    const proof = knex({ client: 'better-sqlite3', connection: { filename: join(directory, 'test.sqlite') }, useNullAsDefault: true });
    try {
      assert.equal((await proof('messages').where({ conversationId: fresh })).length > 0, true);
      assert.equal((await proof('memory_sources').where({ conversationId: fresh })).length, 0);
      assert.equal((await proof('conversation_recall_index_state').where({ conversationId: fresh })).length, 0);
      assert.equal((await proof('memories').whereLike('content', '%Blue Heron%')).length, 0);
      await api('/conversations/' + fresh, 'PUT', { fresh: false });
      assert.equal((await api<{fresh:boolean}>('/conversations/' + fresh)).fresh, false);
      await run(fresh, 'I prefer numbered instructions when repairing the fictional Orchid printer. Acknowledge briefly.', []);
      assert.equal((await proof('memory_sources').where({ conversationId: fresh })).length, 1);
      await api('/conversations/' + fresh, 'PUT', { fresh: true });
      assert.equal((await proof('memory_sources').where({ conversationId: fresh })).length, 0);
      assert.equal((await proof('conversation_recall_chunks').where({ conversationId: fresh })).length, 0);
      assert.equal((await api<{ memories: Claim[] }>('/memories/learned')).memories.filter(m => (m as Claim & {conversationId: string}).conversationId === fresh).length, 0);
    } finally { await proof.destroy(); }
    console.info('Fresh default, explicit override, chat history, model isolation, worker admission and opt-out cleanup passed.');
  } else {
  if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE !== 'cross-chat') {
    const active = await chat();
    await run(
      active,
      'For this chat only, help diagnose unit Juniper. It must stay offline. I tried a cable swap and it failed. Next we will inspect its fuse. Acknowledge briefly.',
      [],
    );
    await stop();
    await start();
    const resumed = await run(
      active,
      'Summarize our objective, constraint, failed attempt and next step in one sentence.',
      [],
    );
    const context = resumed.message.content.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join(' ');
    for (const word of [/juniper/i, /offline|disconnect/i, /cable/i, /fuse/i]) assert.match(context, word);
    assert.equal((await api<{ memories: Claim[] }>('/memories/learned')).memories.length, 0);
    console.info('Working context survived restart with background learning off.');
  }
  assert.equal(
    (await api<{ enabled: boolean }>('/memories/learning', 'PUT', { enabled: true })).enabled,
    true,
  );
  if (process.env.GAIA_MEMORY_ACCEPTANCE_CASE === 'cross-chat') {
    const project = await api<{ id: string }>('/projects', 'POST', { name: 'Cross-chat memory fixture' });
    await verifyAcrossConversations(project.id);
    await clientProbes(true);
    await (await import('./MemoryWorkerRecovery.mjs')).verifyWorkerRecovery(directory);
  } else {
    const c = await chat();
    assert(c);
    await run(
      c,
      'Production runs on Azure. Yesterday staging went down. I renewed the staging certificate in the proxy. I verified the fix by passing an HTTPS health check against staging. Tomorrow I will check the backup logs. I prefer to verify staging before changing production. Remember that production runs on Azure using create_memory.',
      ['memory'],
    );
    const saved = await api<{ memories: { content: string }[] }>('/memories?limit=10');
    assert(
      saved.memories.some((r: { content: string }) => /azure/i.test(r.content)),
      'Model did not save the explicit fact',
    );
    const records = await until(async () => {
      const r = await api<{ memories: Claim[] }>('/memories/learned');
      return r.memories.length ? r.memories : undefined;
    });
    const kinds = [...new Set(records.map((r: { kind: string }) => r.kind))].sort((a, b) => a.localeCompare(b));
    console.info('Live memory kinds', kinds);
    assert.deepEqual(kinds, ['episodic', 'procedural', 'prospective', 'semantic', 'user_model']);
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await api<{ memories: Claim[]; nextCursor?: string }>(
        '/memories/learned?limit=2' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      );
      paged.push(...page.memories.map((r) => r.id));
      assert(paged.length <= records.length);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(paged.sort((a, b) => a.localeCompare(b)), records.map((r) => r.id).sort((a, b) => a.localeCompare(b)));
    await assert.rejects(api('/memories/learned?cursor=invalid'), /400/);
    await stop();
    await start();
    const next = await chat();
    const response = await run(
      next,
      'Use query_memory to tell me what fixed staging, what environment production uses, and what I still need to check.',
      ['memory'],
    );
    assert(response && response.message.role === 'assistant');
    const answer = response.message.content
      .filter((i) => i.type === 'text')
      .map((i) => i.text)
      .join(' ');
    const checkHandoff = () => {
      for (const word of [/certificate/i, /azure/i, /backup/i]) assert.match(answer, word);
    };
    const proof = knex({
      client: 'better-sqlite3',
      connection: { filename: join(directory, 'test.sqlite') },
      useNullAsDefault: true,
    });
    try {
      const used = (conversationId: string, functionName: string) =>
        proof('tool_invocations').where({ conversationId, functionName, status: 'completed' }).first('id');
      assert(await used(c, 'create_memory'), 'Explicit save must use the actual tool');
      assert(await used(next, 'query_memory'), 'Fresh chat must call typed recall');
    } finally {
      await proof.destroy();
    }
    const preference = await run(
      await chat(),
      'Use query_memory for my stated change-management preference. What do I prefer to verify before modifying production?',
      ['memory'],
    );
    assert.match(
      preference.message.content.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join(' '),
      /staging/i,
    );
    await clientProbes();
    const commitment = records.find((r) => r.kind === 'prospective')!.id;
    const procedure = records.find((r) => r.kind === 'procedural')!.id;
    const task = {
      commitmentMemoryId: commitment,
      executionMode: 'message',
      deliveryChannels: ['conversation'],
      schedule: { dueAt: new Date(Date.now() + 45000).toISOString() },
      payload: { kind: 'message', content: [{ type: 'text', text: 'Check fictional backups.' }] },
    };
    const reminderRun = await run(
      next,
      'Please call create_scheduled_task exactly once with these arguments to create my conversation-only test reminder. ' +
        JSON.stringify(task),
      ['scheduledTasks'],
      { id: commitment, dueAt: task.schedule.dueAt },
    );
    const draft = {
      procedureMemoryId: procedure,
      name: 'Local memory procedure',
      draft: {
        schemaVersion: 1,
        entry: 'done',
        nodes: [{ id: 'done', kind: 'output', value: { literal: 'Repair procedure reviewed' } }],
        edges: [],
      },
    };
    const draftRun = await run(
      next,
      'Please create a private workflow draft for the remembered procedure using create_workflow with these arguments. Leave it unpublished and do not run it. ' +
        JSON.stringify(draft),
      ['workflows'],
    );
    const linked = (await api<{ memories: Claim[] }>('/memories/learned')).memories;
    const reminder = linked.find((r) => r.id === commitment)?.actions.find((a) => a.kind === 'reminder');
    const workflow = linked.find((r) => r.id === procedure)?.actions.find((a) => a.kind === 'workflow_draft');
    for (const [action, reply] of [
      [reminder, reminderRun],
      [workflow, draftRun],
    ] as const) {
      if (action?.status !== 'created')
        console.info(
          'Synthetic action answer',
          reply.message.content
            .filter((i) => i.type === 'text')
            .map((i) => i.text)
            .join(' ')
            .slice(0, 500),
        );
    }
    assert.equal(reminder?.status, 'created');
    assert.equal(workflow?.status, 'created');
    const receipts = knex({
      client: 'better-sqlite3',
      connection: { filename: join(directory, 'test.sqlite') },
      useNullAsDefault: true,
    });
    try {
      assert(await receipts('task_definitions').where({ id: reminder!.resourceId }).first('id'));
      assert(await receipts('workflows').where({ id: workflow!.resourceId }).first('id'));
      assert.equal(
        (await receipts('workflow_executions').where({ workflowId: workflow!.resourceId })).length,
        0,
      );
    } finally {
      await receipts.destroy();
    }
    const delivered = await until(async () => {
      const rows = (await api<{ memories: Claim[] }>('/memories/learned')).memories;
      const record = rows.find((r) => r.id === commitment);
      const delivery = record?.actions.find((a) => a.kind === 'reminder')?.deliveryReceipt;
      if (!delivery || delivery.status !== 'sent') return false;
      assert.equal(record!.state, 'open');
      assert(delivery.id && Number.isFinite(Date.parse(delivery.at)));
      return true;
    }, 120000);
    assert(delivered);
    console.info(
      'Live reminder approval, local conversation delivery, still-open commitment and unpublished workflow draft passed.',
    );

    const project = await api<{ id: string }>('/projects', 'POST', {
      name: 'Isolated memory test',
      memoryMode: 'project-only',
    });
    assert(project.id);
    const isolated = await run(
      await chat(project.id),
      'Use query_memory to look for the staging certificate in this project. If there are no records here, reply NO RECORD.',
      ['memory'],
    );
    const privateAnswer = isolated.message.content
      .filter((i) => i.type === 'text')
      .map((i) => i.text)
      .join(' ');
    assert.match(privateAnswer, /no record/i);
    assert.doesNotMatch(privateAnswer, /azure|backup|renewed/i);
    await run(
      await chat(),
      'Here is a permanent correction to my previous production hosting fact. Production now runs on GCP instead of Azure. I completed the backup log check.',
      [],
    );
    await until(async () => {
      const { memories } = await api<{ memories: Claim[] }>('/memories/learned');
      return (
        memories.some((r) => r.kind === 'semantic' && r.supersededAt === null && /GCP/i.test(r.quote)) &&
        memories.some((r) => r.kind === 'prospective' && r.state === 'completed' && r.supersededAt === null)
      );
    });
    const corrected = await run(
      await chat(),
      'Use query_memory. Where does production run now, and is my old backup log check still open?',
      ['memory'],
    );
    const correctedAnswer = corrected.message.content
      .filter((i) => i.type === 'text')
      .map((i) => i.text)
      .join(' ');
    assert.match(correctedAnswer, /GCP|Google Cloud/i);
    assert.match(correctedAnswer, /complete|finished|closed|done/i);
    console.info('Live project isolation and later owner correction passed.');
    await verifyAcrossConversations(project.id);
    await (await import('./MemoryWorkerRecovery.mjs')).verifyWorkerRecovery(directory);
    await api('/memories', 'DELETE');
    assert.equal((await api<{ memories: Claim[] }>('/memories/learned')).memories.length, 0);
    checkHandoff();
    console.info('Live fresh-chat memory acceptance passed.');
  }
  }
} catch (e) {
  const diagnostic = knex({
    client: 'better-sqlite3',
    connection: { filename: join(directory, 'test.sqlite') },
    useNullAsDefault: true,
  });
  try {
    console.info('Run states', await diagnostic('runs').select('status', 'statusDetail'));
    const invocations = await diagnostic('tool_invocations').select(
      'functionName',
      'status',
      'displayResult',
    );
    for (const iv of invocations.filter((i) => !['create_memory', 'query_memory'].includes(i.functionName))) {
      const detail = JSON.stringify(iv.displayResult ?? '');
      const reason = detail.match(
        /(?:requires|invalid|unknown|forbidden|disabled|unavailable|not found|cannot|not authorized|not available)[^"\\]{0,90}/iu,
      )?.[0];
      console.info('Synthetic action invocation', iv.functionName, iv.status, reason ?? '');
    }
    console.info('Synthetic action links', await diagnostic('memory_actions').select('kind', 'status'));
    console.info(
      'Fixture source counts',
      await diagnostic.raw(
        'SELECT attempts, ("availableAt" IS NULL) AS finished, count(*) AS total FROM memory_sources GROUP BY attempts, ("availableAt" IS NULL)',
      ),
    );
  } catch {
    /* The failure can precede migration. */
  } finally {
    await diagnostic.destroy();
  }
  // Print safe diagnostic codes only. Never include provider payloads or credentials.
  const categories = logs
    .split('\n')
    .filter((l) => /(?:migration|error|failed|consolidation)/i.test(l))
    .map((l) => l.match(/(?:Error|failed|migration|consolidation)[^{}\n]{0,120}/i)?.[0])
    .slice(-8);
  console.error('Backend diagnostic categories', categories);
  throw e;
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
