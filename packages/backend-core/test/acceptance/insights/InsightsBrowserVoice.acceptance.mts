import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { api, authorization, signIn, web, logout } from './BrowserFixture.mjs';
import { build } from 'esbuild';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import { generateFixture } from '../voice/fixtures/SyntheticSpeech.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';

/**
 * Run against a disposable local owner on the real React and managed voice servers.
 * Requires an enabled Memory grant, voice delivery, a free interruption slot and local TTS.
 * GAIA_INSIGHTS_FIXTURE_FILE supplies the loopback API URL, bearer token and owner login.
 * GAIA_INSIGHTS_WEB_URL sets the React preview. GAIA_INSIGHTS_MIC_WAV optionally replaces
 * Windows synthesis with a short synthetic mono WAV. The provider receives that test prompt.
 */
const companion = process.argv.includes('--companion');
const spoken = process.argv.includes('--spoken-reply');
const assignments = process.argv.includes('--assignments');
const briefing = assignments || spoken || process.argv.includes('--briefing');
async function request(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const response = await fetch(api + path, {
    method,
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    body: body && JSON.stringify(body),
  });
  assert(response.ok, 'Fixture request failed with HTTP ' + response.status);
  const data = await response.text();

  return data ? JSON.parse(data) : undefined;
}

async function microphone(prompt?: string) {
  if (!prompt && process.env.GAIA_INSIGHTS_MIC_WAV)
    return readFile(process.env.GAIA_INSIGHTS_MIC_WAV, 'base64');

  const dir = await mkdtemp(join(tmpdir(), 'gaia-insight-voice-'));
  const path = join(dir, 'microphone.wav');
  try {
    await generateFixture(
      path,
      false,
      prompt ?? 'Please say the short sentence, it is a good day for a walk. Then stop speaking.',
    );

    return await readFile(path, 'base64');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function prepare(page: Page, audioHarness: string) {
  await signIn(page);

  await page.evaluateOnNewDocument(audioHarness);
  await page.evaluateOnNewDocument(`
    localStorage.setItem('userSettings', JSON.stringify({ realtimeCallDisplayMode: 'modal' }));
    window.offerEvents = [];
    const speak = window.speechSynthesis.speak.bind(window.speechSynthesis);
    window.speechSynthesis.speak = (sentence) => {
      const approved = 'There is a time-sensitive item in your Insights. Would you like to review it?';
      const prompt='I have a short briefing for you. Would you like to hear it?';
      const privateBriefing = sentence.text.includes('synthetic browser exercise');
      if (privateBriefing && sentence.voice?.localService !== true) throw new Error('Briefing requires local synthesis');
      window.offerEvents.push(sentence.text===prompt?'prompt':privateBriefing?'briefing':sentence.text === approved ? 'generic' : 'unexpected');
      for (const event of ['start', 'end', 'error']) {
        sentence.addEventListener(event, () => window.offerEvents.push(event));
      }
      return speak(sentence);
    };
  `);
}

async function startCall(page: Page, conversationId: string) {
  await page.goto(web.origin + '/conversations/' + encodeURIComponent(conversationId));
  const start = 'button[aria-label="Start voice call"]';
  await page.waitForSelector(start, { timeout: 45_000 });
  await page.click(start);
  const model = 'select[aria-label="Voice model"]';
  await page.waitForSelector(model + ' option[value=' + JSON.stringify(acceptanceVoiceModelId) + ']', {
    timeout: 60_000,
  });
  await page.select(model, acceptanceVoiceModelId);
  await page.locator('.voice-call-modal .modal-footer button')
    .filter(button => button.textContent?.trim() === 'Connect')
    .click();
  await page
    .locator('.voice-call-status-pill')
    .filter((node) => node.textContent === 'Ready')
    .setTimeout(65_000)
    .wait();
}

async function exercise(browser: Browser, audioHarness: string, wav: string, fresh: boolean) {
  const page = await browser.newPage();
  const decisions: boolean[] = [];
  const conversation = await request('/conversations', {
    model: 'openai/gpt-5.4-mini',
    title: fresh ? 'Fresh synthetic voice' : 'Regular synthetic voice',
    fresh,
  });
  try {
    await prepare(page, audioHarness);
    await page.bringToFront();
    page.on('requestfailed', (request) => {
      if (request.url() === api + '/me/insights/voice')
        console.log('Offer request failed', request.failure()?.errorText);
    });
    page.on('response', async (response) => {
      if (response.request().method() === 'POST' && response.url() === api + '/me/insights/voice') {
        console.log('Offer response status', response.status());
        const body = await response.json().catch(() => null);
        if (response.ok() && body && 'announcement' in body) {
          decisions.push(Boolean(body.announcement));
          if (decisions.length > 1) console.log('Briefing returned', !!body.briefing);
        }
      }
    });

    await startCall(page, conversation.id);
    console.log('Call ready', fresh ? 'Fresh' : 'Regular');
    if (companion && !fresh) {
      const toggle = await page.waitForSelector('button.voice-companion-toggle', { visible: true });
      assert.ok(toggle);
      if ((await toggle.evaluate((button) => button.getAttribute('aria-pressed'))) !== 'true')
        await toggle.click();
      await page.waitForSelector('.voice-companion-stage canvas[data-phase]', { visible: true });
      console.log('PASS • AI Companion rendered during the active call');
    }
    await page.evaluate('OrderMic.armPlayback()');
    await page.evaluate('OrderMic.speak(' + JSON.stringify(wav) + ')');
    await page.waitForFunction('OrderMic.outputActive()', { timeout: 50_000 });
    await page.evaluate('OrderMic.waitForQuiet(1000)');
    const playback = (await page.evaluate('OrderMic.firstPlayback()')) as { pcm: string };
    const bytes = Buffer.from(playback.pcm, 'base64');
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
    assert(samples.length > 4_500 && samples.some(sample => Math.abs(sample) > 256),
      'No audible assistant PCM on the current speaker graph.');
    for (let i = 0; i < 70 && !decisions.length; i++) await delay(500);

    if (!decisions.length)
      console.log(
        'No offer received',
        await page.evaluate(() => ({
          focused: document.hasFocus(),
          visibility: document.visibilityState,
          ready: document.querySelector('.voice-call-status-pill')?.textContent === 'Ready',
          speaking: speechSynthesis.speaking,
          pending: speechSynthesis.pending,
        })),
      );
    console.log('Voice offer decisions', fresh ? 'Fresh' : 'Regular', decisions);
    assert.deepEqual(decisions, [!fresh]);
    if (!fresh) {
      await page.waitForFunction(
        'window.offerEvents.includes("end") || window.offerEvents.includes("error")',
        {
          timeout: 15_000,
        },
      );
    }
    await delay(800);
    const playbackEvents = await page.evaluate('window.offerEvents');
    console.log('Speech lifecycle', playbackEvents);
    assert.deepEqual(playbackEvents, fresh ? [] : [briefing ? 'prompt' : 'generic', 'start', 'end']);
    if (!fresh && briefing) {
      const accept = await page.waitForSelector('.voice-briefing-offer button', { timeout: 8000 });
      assert.ok(accept);
      if (spoken) {
        const reply = await microphone('Read my briefing.');
        await page.evaluate('OrderMic.speak(' + JSON.stringify(reply) + ')');
      } else await accept.click();
      // A voice reply waits for the preceding model turn to finish. Verify the
      // start and completion independently, including slower OS speech rates.
      const began = Date.now();
      await page.waitForFunction(
        'window.offerEvents.includes("briefing") || window.offerEvents.includes("error")',
        { timeout: 60000 },
      );
      const started = Date.now();
      await page.waitForFunction(
        'window.offerEvents.filter(x=>x==="end").length===2 || window.offerEvents.includes("error")',
        { timeout: 60000 },
      );
      console.log('Briefing wait and playback (ms)', started - began, Date.now() - started);
      assert.deepEqual(await page.evaluate('window.offerEvents'), [
        'prompt',
        'start',
        'end',
        'briefing',
        'start',
        'end',
      ]);
      console.log('PASS • ' + (spoken ? 'spoken' : 'tapped') + ' acceptance played the verified briefing');
    }
    assert.equal(decisions.length, !fresh && briefing ? 2 : 1);
    console.log(fresh ? 'Fresh call withheld the offer.' : 'Regular call finished playback.');
  } finally {
    await page
      .evaluate('document.querySelector(".voice-call-modal .modal-footer button.btn-danger")?.click()')
      .catch(() => undefined);
    await delay(900);
    await logout(page);
    await page.close();
  }
}

async function withUrgentCommitment(run: () => Promise<void>) {
  const settings = await request('/me/insights/preferences');
  assert(
    settings.enabled && !settings.paused && settings.sources.includes('memory'),
    'Enable Memory in this disposable fixture.',
  );
  const now = Date.now();
  const marker = 'synthetic browser exercise ' + now;
  const at = new Date(now + 20 * 60_000).toISOString();
  const memory =
    'I will review the ' + marker + ' at ' + at.slice(11, 16) + ' UTC on ' + at.slice(0, 10) + '.';
  await request(
    '/me/insights/preferences',
    {
      revision: settings.revision,
      voice: true,
      quietStart: '00:00',
      quietEnd: '00:00',
    },
    'PATCH',
  );
  const original = briefing ? await request('/me/insights/continuity') : undefined;
  try {
    if (briefing) {
      const { revision } = await request('/me/insights/continuity');
      await request('/me/insights/continuity', { revision, action: 'settings', spokenBriefings: true });
    }
    await request('/memories', { memory });
    await request('/me/insights/refresh', {});
    let urgent = false;
    for (let i = 0; i < 40 && !urgent; i++) {
      await delay(1000);
      const { items } = await request('/me/insights');
      urgent = items.some(
        (item: { urgent: boolean; summary: string }) => item.urgent && item.summary === memory,
      );
    }
    assert(urgent, 'The urgent test commitment did not reach the inbox.');
    await run();
  } finally {
    if (original && !original.spokenBriefings) {
      const { revision } = await request('/me/insights/continuity');
      await request('/me/insights/continuity', { revision, action: 'settings', spokenBriefings: false });
    }
    const latest = await request('/me/insights/preferences');
    await request(
      '/me/insights/preferences',
      {
        revision: latest.revision,
        voice: settings.voice,
        quietStart: settings.quietStart,
        quietEnd: settings.quietEnd,
      },
      'PATCH',
    );
    const page = await request('/memories?query=' + encodeURIComponent(marker));
    const own = page.memories.find((row: { content: string }) => row.content === memory);
    if (own) await request('/memories/' + encodeURIComponent(own.id), undefined, 'DELETE');
  }
}

async function withWaitingAssignment(run: () => Promise<void>) {
  const path = '/me/activity/continuity';
  const previous = await request(path);
  const settings = await request('/me/insights/preferences');
  assert(
    !previous.learning &&
      !previous.revision &&
      !settings.enabled &&
      !(await request('/notifications/push/endpoints')).endpoints.length,
    'Use a fresh disposable fixture for assignment offers',
  );

  await request(
    '/me/insights/preferences',
    {
      revision: settings.revision,
      enabled: true,
      sources: ['memory'],
      // Push is enabled but has no receiver. It must not consume the spoken offer's budget.
      push: true,
      voice: true,
      level: 'proactive',
      quietStart: '00:00',
      quietEnd: '00:00',
    },
    'PATCH',
  );
  const current = await request('/me/insights/continuity');
  await request('/me/insights/continuity', {
    revision: current.revision,
    action: 'settings',
    spokenBriefings: true,
  });
  const updated = await request(path, {
    revision: 0,
    action: 'settings',
    alerts: 'important',
    learning: false,
  });
  const proposal = await request('/me/delegations/proposals', {
    objective: 'Review the synthetic browser exercise',
    permission: 'track',
  });
  const started = await request('/me/delegations', {
    proposalId: proposal.id,
    revision: proposal.revision,
    requestId: crypto.randomUUID(),
  });
  assert.equal(started.status, 'waiting');
  try {
    await run();
    const latest = await request(path);
    assert.equal(latest.revision, updated.revision);
    assert.equal(latest.since, undefined);
    assert.equal((await request('/me/delegations/' + proposal.id)).revision, started.revision);
  } finally {
    await request('/me/delegations/' + proposal.id + '/commands', {
      command: 'stop',
      revision: started.revision,
      requestId: crypto.randomUUID(),
    });
    await request(path, { action: 'settings', alerts: 'inbox', learning: false, revision: updated.revision });
    const c = await request('/me/insights/continuity');
    await request('/me/insights/continuity', {
      revision: c.revision,
      action: 'settings',
      spokenBriefings: current.spokenBriefings,
    });
    const prefs = await request('/me/insights/preferences');
    await request(
      '/me/insights/preferences',
      {
        revision: prefs.revision,
        enabled: false,
        push: settings.push,
        voice: settings.voice,
        sources: settings.sources,
        level: settings.level,
        quietStart: settings.quietStart,
        quietEnd: settings.quietEnd,
      },
      'PATCH',
    );
  }
}

async function main() {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../realtime/browser/SpokenOrderMicrophone.ts', import.meta.url))],
    bundle: true,
    globalName: 'OrderMic',
    format: 'iife',
    write: false,
  });
  const wav = await microphone();
  const browser = await puppeteer.launch({
    headless: true,
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  });
  try {
    const withSource = assignments ? withWaitingAssignment : withUrgentCommitment;
    await withSource(async () => {
      await exercise(browser, bundle.outputFiles[0].text, wav, true);
      await exercise(browser, bundle.outputFiles[0].text, wav, false);
    });
  } finally {
    await browser.close();
  }
}

await main().catch((error: unknown) => {
  console.error('Browser voice acceptance failed', error instanceof Error ? error.name : 'Unknown error');
  process.exitCode = 1;
});
