// Runs inside each assembled production image, without network or credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const kind = process.argv[2];
assert(['backend', 'voice-media'].includes(kind), 'Expected backend or voice-media image');
assert.equal(process.platform, 'linux');
assert.equal(Number(process.versions.node.split('.')[0]), 24);
assert.notEqual(process.getuid(), 0, 'Check the runtime user, not root');
assert.equal(process.env.NODE_ENV, 'production');

const coreRoot = '/app/packages/backend-core';
const requireCore = createRequire(`${coreRoot}/package.json`);
const loadCore = relative => import(pathToFileURL(`${coreRoot}/build/src/${relative}`).href);

async function checkArtifacts() {
  const backend = await import('@gaia-framework/backend-core');
  await import('@gaia-framework/backend-core/instrumentation');
  await import('@gaia-framework/connected-device-protocol');
  const mcp = await import('@gaia-framework/mcp-runtime');
  assert.equal(typeof mcp.connectRemote, 'function');
  assert.equal(typeof backend.createGaiaBackend, 'function');
  assert.equal(typeof backend.startGaiaBackend, 'function');
  assert.equal(typeof backend.startVoiceMediaWorker, 'function');
  assert.equal(typeof backend.createGaiaBackend().prepare, 'function');

  for (const entry of ['start.js', 'workers/voice-media.js']) {
    execFileSync(process.execPath, ['--check', `/app/apps/backend/build/${entry}`], { timeout: 10_000 });
  }
  await Promise.all(['config.yaml', 'config.production.yaml'].map(async file => {
    assert((await readFile(`/app/apps/backend/${file}`, 'utf8')).trim(), `Missing ${file}`);
  }));
  await Promise.all(['openapi', 'voice-media-worker', 'worker-health'].map(async name => {
    const spec = JSON.parse(await readFile(`${coreRoot}/build/openapi/${name}.json`, 'utf8'));
    assert(spec.openapi && Object.keys(spec.paths).length > 0, `Invalid ${name} contract`);
  }));
}

async function checkPasskeySignature() {
  const { cose, isoCrypto } = await import('@simplewebauthn/server/helpers');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const cosePublicKey = new Map([
    [cose.COSEKEYS.kty, cose.COSEKTY.EC2],
    [cose.COSEKEYS.alg, cose.COSEALG.ES256],
    [cose.COSEKEYS.crv, cose.COSECRV.P256],
    [cose.COSEKEYS.x, Buffer.from(x, 'base64url')],
    [cose.COSEKEYS.y, Buffer.from(y, 'base64url')],
  ]);
  const data = Buffer.from('passkey image check');
  const signature = sign('sha256', data, privateKey);
  assert.equal(await isoCrypto.verify({ cosePublicKey, data, signature }), true);
  assert.equal(await isoCrypto.verify({ cosePublicKey, data: Buffer.from('changed'), signature }), false);
}

async function checkPrompts() {
  const prompts = await loadCore('core/infrastructure/prompts/GaiaPromptTemplateLoader.js');
  const codeReview = await loadCore('modules/code-review/infrastructure/ai/CodeReviewPromptBundleLoader.js');
  const templates = {
    ...prompts.getBundledGaiaPromptTemplates(),
    ...prompts.getBundledSubagentPromptTemplates(),
    liveConversation: prompts.loadLiveConversationInstructions(),
    liveTask: prompts.loadLiveTaskInstructions(),
    ...codeReview.getBundledCodeReviewPromptBundle(),
  };
  assert(Object.values(templates).every(value => typeof value === 'string' && value.trim()),
    'Bundled instructions must load from the production image');
}

function checkSqlite() {
  const Database = requireCore('better-sqlite3');
  const database = new Database(':memory:');
  try {
    database.exec('CREATE TABLE smoke (value TEXT NOT NULL)');
    database.prepare('INSERT INTO smoke VALUES (?)').run('image-native-binding');
    assert.deepEqual(database.prepare('SELECT value FROM smoke').get(), { value: 'image-native-binding' });
  } finally {
    database.close();
  }
}

async function checkNativeMedia() {
  // Both images can host Live calls. Verify encoding as the runtime user, offline.
  const frame = execFileSync('/usr/bin/ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '16x16',
    '-i', 'pipe:0', '-frames:v', '1', '-threads', '1', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-profile:v', 'baseline', '-f', 'h264', 'pipe:1',
  ], { input: Buffer.alloc(16 * 16 * 4), timeout: 10_000 });
  assert(frame.length > 0, 'Live camera encoding requires FFmpeg with libx264');

  const media = await import('@gaia-framework/voice-media-runtime');
  // Allocate and close the actual wrtc/LiveKit handles without connecting a peer,
  // opening a room, using a microphone, or making a provider request.
  try {
    const peer = new media.NativeVoicePeer({ control() {}, audio() {}, state() {}, dropped() {} });
    peer.close();
  } finally {
    await media.disposeVoiceMediaRuntime();
  }
}

await checkArtifacts();
await checkPrompts();
checkSqlite();
await checkNativeMedia();
await Promise.all(['logs', 'data', 'tmp'].map(directory => access(`/app/apps/backend/${directory}`, constants.W_OK)));
await access('/var/lib/gaia-voice', constants.W_OK);
if (kind === 'backend') {
  assert.deepEqual(
    await readFile('/app/workflows/canary.mjs'),
    await readFile(`${coreRoot}/bin/gaia-workflow-canary.mjs`),
    'The runtime user must be able to read the packaged workflow canary',
  );
  await checkPasskeySignature();
  for (const [executable, flag] of [
    ['/usr/bin/ffmpeg', '-version'],
    ['/usr/bin/chromium', '--version'],
    ['/usr/local/bin/yt-dlp', '--version'],
    ['/usr/local/bin/deno', '--version'],
  ]) execFileSync(executable, [flag], { timeout: 10_000, stdio: 'pipe' });
}
console.log(JSON.stringify({ image: kind, status: 'runtime_image_checks_passed', node: process.version }));
