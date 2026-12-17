import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { RealtimeClient } from '@gaia-framework/core-sdk';
import { NodeTransport } from '@gaia-framework/node-sdk';
import { startRealtimeBootstrapFixture } from '../../integration/realtime/support/RealtimeBootstrapFixture.js';
import { OpenAIRealtimeProvider } from '../../../src/core/infrastructure/ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js';

// Explicit opt-in: the optional real-provider mode issues short-lived credentials and opens one WebRTC call.
assert.equal(process.env.GAIA_RUN_REALTIME_BOOTSTRAP_ACCEPTANCE, 'true');
const realProvider = process.env.GAIA_REALTIME_BOOTSTRAP_OPENAI === 'true';
const direct = process.env.GAIA_REALTIME_BOOTSTRAP_DIRECT === 'true';
assert(!direct || realProvider, 'Direct SDP exchange requires explicit real-provider opt-in');
const audioFile = process.env.GAIA_REALTIME_BOOTSTRAP_AUDIO_FILE;
assert(!audioFile || realProvider, 'Audio acceptance requires the real OpenAI provider');
const audioInput = audioFile ? await readFile(audioFile) : undefined;
const fixture = await startRealtimeBootstrapFixture();
let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;

try {
  if (realProvider) {
    assert(process.env.OPENAI_API_KEY, 'OPENAI_API_KEY is required for real-provider acceptance');
    // Use the production HTTP methods; unrelated WebSocket collaborators are not exercised here.
    const provider = Object.create(OpenAIRealtimeProvider.prototype) as OpenAIRealtimeProvider;
    Reflect.set(provider, 'id', 'openai');
    Reflect.set(provider, 'DEFAULT_VOICE', 'marin');
    Reflect.set(provider, 'toolRegistry', { getAllSchemas: () => [], getSchemasForFunctionNames: () => [] });
    Reflect.set(provider, 'configService', { getString: () => process.env.OPENAI_API_KEY });
    Reflect.set(provider, 'promptTemplates', { defaultSystemMessage: 'Reply briefly.', memoryMessagePrefix: '' });
    fixture.provider.createRealtimeSession.callsFake(config => provider.createRealtimeSession(config));
    fixture.provider.handleWebRtcOffer.callsFake((offer, config) => provider.handleWebRtcOffer(offer, config));
  }

  await Promise.all(['/realtime/sessions', '/realtime'].map(async path => {
    const response = await fetch(`${fixture.endpoint}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"offer":"v=0"}',
    });
    assert.equal(response.status, 401);
  }));
  assert.equal(fixture.provider.createRealtimeSession.callCount, 0);
  assert.equal(fixture.provider.handleWebRtcOffer.callCount, 0);

  const nativeClient = new RealtimeClient(new NodeTransport({
    endpoint: fixture.endpoint, auth: { credential: { token: fixture.token } },
  }));
  const secret = await nativeClient.getEphemeralSessionToken();
  assert(typeof secret === 'string' && secret.length > 0, 'Provider must return a nonempty client secret');
  console.log('PASS: anonymous calls rejected before provider work; Node SDK bearer bootstrap succeeded');

  const bundle = await build({
    alias: { '@gaia-framework/core-sdk': fileURLToPath(import.meta.resolve('@gaia-framework/core-sdk')) },
    entryPoints: [fileURLToPath(new URL('./browser/RealtimeBootstrapBrowser.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'GaiaBootstrap', platform: 'browser',
  });
  fixture.app.get('/', (_req, res) => res.type('html').send('<!doctype html><title>Realtime bootstrap acceptance</title>'));
  fixture.app.get('/sdk.js', (_req, res) => res.type('js').send(bundle.outputFiles[0].text));
  if (audioInput) fixture.app.get('/spoken-question.wav', (_req, res) => res.type('wav').send(audioInput));

  browser = await puppeteer.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  await browser.setCookie({ name: 'gaia_access', value: fixture.token, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' });
  await page.goto(fixture.origin);
  await page.addScriptTag({ url: `${fixture.origin}/sdk.js` });
  // Browser execution uses actual HttpOnly cookies, Origin/Fetch Metadata and the SDK's CSRF bootstrap.
  const result = await page.evaluate(`GaiaBootstrap.runBootstrap(${realProvider}, ${!!audioInput}, ${direct})`) as {
    csrfRejection: number; sdpCsrfRejection: number; connected: boolean; bootstrap: boolean;
    audio?: {
      transcript: string; sentBytes: number; receivedBytes: number;
      recordingBase64: string; durationSeconds: number; rms: number;
    };
  };
  assert.equal(result.csrfRejection, 403);
  assert.equal(result.sdpCsrfRejection, 403);
  assert.equal(result.bootstrap, true);
  assert.equal(fixture.provider.handleWebRtcOffer.callCount, direct ? 0 : 1);
  if (direct) console.log('PASS: browser exchanged SDP directly using its ephemeral credential');
  assert.equal(result.connected, realProvider);
  console.log(`PASS: Chromium cookie/CSRF bootstrap and SDP exchange (${realProvider ? 'OpenAI WebRTC data channel opened' : 'controlled provider'})`);
  if (audioInput) {
    assert(result.audio, 'Expected a completed spoken response');
    const { recordingBase64, ...evidence } = result.audio;
    const artifacts = new URL('../../../../../artifacts/realtime-bootstrap/', import.meta.url);
    await mkdir(artifacts, { recursive: true });
    const prefix = direct ? 'direct-' : '';
    await writeFile(new URL(prefix + 'spoken-response.webm', artifacts), Buffer.from(recordingBase64, 'base64'));
    await writeFile(new URL(prefix + 'audio-evidence.json', artifacts), JSON.stringify(evidence, null, 2) + '\n');
    assert(evidence.sentBytes > 0 && evidence.receivedBytes > 0, 'Expected bidirectional audio RTP');
    assert(evidence.durationSeconds > 1 && evidence.rms > 0.001, 'Expected decoded, non-silent remote audio');
    assert.match(evidence.transcript, /391|three hundred (?:and )?ninety[ -]one/i);
    console.log('PASS: spoken 17 × 23 question received a complete audio answer of 391; recording saved');
  }
} finally {
  await browser?.close();
  await fixture.close();
}
