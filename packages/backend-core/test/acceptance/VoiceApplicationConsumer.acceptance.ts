import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { startVoiceCandidateRegistry } from './VoiceCandidateRegistry.js';

const exec = promisify(execFile);
const argument = (name: string) => {
  const index = process.argv.indexOf(name);
  assert(index >= 0 && process.argv[index + 1], `Missing ${name}`);
  return resolve(process.argv[index + 1]);
};
const application = argument('--application');
const evidence = argument('--evidence');
const fixture = argument('--fixture');
const reuse = process.argv.includes('--installed');
const directory = reuse ? argument('--installed') : await mkdtemp(join(tmpdir(), 'gaia-actual-app-consumer-'));
assert(directory.startsWith(join(tmpdir(), 'gaia-actual-app-consumer-')), 'Reuse is limited to acceptance-owned temporary installations');
const registry = await startVoiceCandidateRegistry(join(evidence, 'packages'), true);
const results: Array<Record<string, unknown>> = [];
const yarn = '.yarn/releases/yarn-4.12.0.cjs';

async function run(label: string, args: string[], environment: NodeJS.ProcessEnv = {}) {
  try {
    const result = await exec(process.execPath, args, { cwd: directory, windowsHide: true,
      timeout: 600_000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', PUPPETEER_SKIP_DOWNLOAD: 'true', ...environment } });
    await writeFile(join(evidence, label + '.private.log'), result.stdout + result.stderr);
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    await writeFile(join(evidence, label + '.private.log'), (failure.stdout ?? '') + (failure.stderr ?? ''));
    throw new Error(label + ' failed; see retained log', { cause: error });
  }
  results.push({ label, passed: true });
  console.log(label + ' passed');
}

async function checkShutdown(mode: 'supervised' | 'inline' | 'external', sourceEnv: NodeJS.ProcessEnv) {
  const port = { supervised: '19381', inline: '19382', external: '19383' }[mode];
  const label = 'actual-consumer-' + mode;
  const database = join(directory, mode + '.sqlite');
  const env = { ...process.env, ...sourceEnv, HOST: '127.0.0.1', PORT: port,
    GAIA_FRAMEWORK_CONFIG_DIR: directory, API_BASE_URL: 'http://127.0.0.1:' + port,
    GAIA_CONFIG_database_type: 'sqlite', GAIA_CONFIG_database_sqlite_filename: database,
    SQLITE_FILENAME: database, GAIA_CONFIG_ai_speech_live_enabled: 'true',
    GAIA_CONFIG_ai_speech_live_clientTransport: 'websocket', GAIA_CONFIG_voiceMedia_worker_mode: mode,
    GAIA_CONFIG_voiceMedia_worker_sharedSecret: randomBytes(32).toString('hex'),
    GAIA_CONFIG_voiceMedia_worker_endpoints: '["ws://127.0.0.1:19384"]',
    GAIA_CONFIG_ai_speech_live_recordingSpoolDirectory: join(directory, 'spool-' + mode),
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: randomBytes(32).toString('hex') };
  const child = spawn(process.execPath, [...(mode === 'inline' ? ['--expose-gc'] : []),
    '--import', './build/telemetry/instrumentation.js', '--input-type=module', '-e',
    "process.on('message',m=>{if(m==='stop'){process.emit('SIGTERM');process.emit('SIGINT');}});await import('./build/index.js');"],
  { cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const chunks: Buffer[] = [];
  child.stdout!.on('data', data => chunks.push(data));
  child.stderr!.on('data', data => chunks.push(data));
  const exited = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 180_000);

  let media: ReturnType<typeof spawn> | undefined;
  let mediaExited: Promise<number | null> | undefined;
  const mediaChunks: Buffer[] = [];

  try {
    const deadline = Date.now() + 120_000;
    for (;;) {
      assert(child.exitCode === null, 'Consumer exited before readiness');
      const response = await fetch('http://127.0.0.1:' + port + '/health/ready').catch(() => undefined);
      if (response?.ok) break;
      assert(Date.now() < deadline, 'Consumer readiness deadline');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (mode === 'external') {
      media = spawn(process.execPath, ['--expose-gc', 'build/workers/voice-media.js'], {
        cwd: directory, windowsHide: true,
        env: { ...env, GAIA_VOICE_MEDIA_HOST: '127.0.0.1', GAIA_VOICE_MEDIA_PORT: '19384' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc']
      });
      media.stdout!.on('data', data => mediaChunks.push(data));
      media.stderr!.on('data', data => mediaChunks.push(data));
      mediaExited = new Promise((resolve, reject) => {
        media!.once('error', reject);
        media!.once('exit', resolve);
      });
      for (;;) {
        assert(media.exitCode === null, 'Standalone media exited before readiness');
        const response = await fetch('http://127.0.0.1:19384/health/ready').catch(() => undefined);
        if (response?.ok) break;
        assert(Date.now() < deadline, 'Standalone media readiness deadline');
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }

    child.send('stop');
    assert.equal(await exited, 0, 'Consumer must drain on repeated signals');
    if (media) {
      assert((await fetch('http://127.0.0.1:19384/health/ready')).ok,
        'Stopping the external API must not stop its independent media worker');
      media.send!({ type: 'voice-media-stop' });
      assert.equal(await mediaExited, 0, 'Standalone worker must drain independently');
    }

    results.push({ label, passed: true, signalDelivery: 'IPC emits Node SIGTERM and SIGINT; OS signal qualification requires container test' });
    console.log(label + ' passed');
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
    if (media?.exitCode === null) {
      media.kill('SIGKILL');
      await mediaExited;
    }
    await writeFile(join(evidence, label + '.private.log'), Buffer.concat(chunks));
    if (media) await writeFile(join(evidence, label + '-media.private.log'), Buffer.concat(mediaChunks));
  }
}

try {
  const { stdout } = await exec('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: application, windowsHide: true });
  if (reuse) {
    for (const path of stdout.split('\0').filter(path => path.startsWith('src/'))) {
      assert((await readFile(join(application, path))).equals(await readFile(join(directory, path))),
        'Application source changed since installation: ' + path);
    }
    results.push({ label: 'reuse-verified-application-source', passed: true });
  } else {
    for (const path of stdout.split('\0').filter(Boolean)) {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await copyFile(join(application, path), join(directory, path));
    }
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    assert(!manifest.dependencies['@gaia-framework/voice-media-runtime'], 'Consumer must rely on transitive runtime');
    assert.equal(manifest.dependencies['@gaia-framework/backend-core'], registry.packages.get('@gaia-framework/backend-core')!.manifest.version,
      'Candidate version must match this temporary application installation');
    await writeFile(join(directory, '.yarnrc.yml'), `nodeLinker: node-modules\nyarnPath: ${yarn}\nenableGlobalCache: false\nglobalFolder: .yarn/global\nunsafeHttpWhitelist: [127.0.0.1]\nnpmScopes:\n  gaia-framework:\n    npmRegistryServer: http://127.0.0.1:${registry.port}\n`);
    // Retain the application's pinned dependencies. Refresh only candidate package
    // entries so this test does not accidentally upgrade its compiler or device stack.
    await writeFile(join(evidence, 'actual-consumer-location.json'), JSON.stringify({ directory, application }));
    // These unpublished archives deliberately retain their source package versions.
    // Refresh metadata/checksums only in this disposable installation, against the
    // recorded candidate archive identities. Never apply this setting to the app.
    await run('actual-consumer-refresh-candidates', [yarn, 'install', '--refresh-lockfile'],
      { YARN_CHECKSUM_BEHAVIOR: 'update' });
    await run('actual-consumer-tests', [yarn, 'test']);
    assert(registry.requests.some(path => path.startsWith('@gaia-framework/voice-media-runtime/-/')));
  }
  const sourceEnv = parseEnv(await readFile(join(fixture, '.env'), 'utf8'));
  for (const key of Object.keys(sourceEnv)) {
    if (/^GAIA_CONFIG_voiceMedia_(taskCoordinationV2|requestContextV1|requestIntakeV1|delegationLedIntake)$/.test(key)) delete sourceEnv[key];
  }
  // The copied application's tracked configuration remains in use; only disposable
  // database, runtime and authentication environment values are supplied for qualification.
  if (!process.argv.includes('--external-only')) {
    await checkShutdown('supervised', sourceEnv);
    await checkShutdown('inline', sourceEnv);
  }
  await checkShutdown('external', sourceEnv);
} finally {
  await registry.close();
  await writeFile(join(evidence, 'actual-consumer-results.json'), JSON.stringify({ directory, results, requests: registry.requests }, null, 2));
}
