// Run against a dedicated QA conversation displaying desktop-input-timing.html in Firefox.
// GAIA_TIMING_URL, GAIA_TIMING_PROFILE (a separate signed-in QA Chrome profile), GAIA_TIMING_CHROME.
import { installDesktopFrameChronology } from './desktop-timing-frames.ts';
import { measureSamples, runDesktopTiming, verifyWheelRecovery } from './desktop-input-recovery.ts';
import { installInputTrace } from './desktop-input-trace.ts';
import { observeGesture, observeWheelAndKey } from './desktop-gesture-observers.ts';
import type { PaintSample } from './types.ts';
import type { HTTPRequest, MouseClickOptions } from 'puppeteer';
import { installDesktopTimingAnchor, type TimingAnchor, type Point } from './desktop-timing-anchor.ts';
import { timingTlsArgs } from './desktop-timing-tls.ts';
import { installDesktopRtcTiming } from './desktop-timing-rtc.ts';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../../../packages/backend-core/package.json', import.meta.url));
const puppeteer: typeof import('puppeteer') = require('puppeteer');

function recordMeasurement(series: Record<string, number[]>, kind: string, milliseconds: number) {
  series[kind] ??= [];
  series[kind].push(milliseconds);
}

const url = new URL(process.env.GAIA_TIMING_URL ?? '');
if (url.protocol !== 'https:' || !process.env.GAIA_TIMING_PROFILE)
  throw new Error('Provide an HTTPS QA conversation and a dedicated signed-in profile.');
const rates = (process.env.GAIA_TIMING_RATES || '30,60').split(',').map(Number);
if (!rates.length || rates.some((rate) => ![12, 30, 60].includes(rate)))
  throw new Error('Choose supported targets from 12, 30 and 60.');
const pressMs = Number(process.env.GAIA_TIMING_PRESS_MS || 0);
if (!Number.isInteger(pressMs) || pressMs < 0 || pressMs > 500)
  throw new Error('Choose a press duration from 0 to 500 ms.');
const watchSeconds = Number(process.env.GAIA_TIMING_WATCH_SECONDS || 0);
if (!Number.isInteger(watchSeconds) || watchSeconds < 0 || watchSeconds > 900)
  throw new Error('Choose a watch duration from 0 to 900 seconds per rate.');
const hoverGesture = process.env.GAIA_TIMING_HOVER_GESTURE === '1';
const hoverClick = process.env.GAIA_TIMING_HOVER_CLICK === '1';
const wheelThenKey = process.env.GAIA_TIMING_WHEEL_THEN_KEY === '1';
const compoundOnly = process.env.GAIA_TIMING_WHEEL_KEY_ONLY === '1';
const primaryOnly = process.env.GAIA_TIMING_PRIMARY_GESTURES_ONLY === '1';
if (primaryOnly && wheelThenKey) throw new Error('Run the four native gestures separately from wheel-then-key.');
if (compoundOnly && !wheelThenKey) throw new Error('Enable the wheel-then-key scenario for a focused run.');
if (wheelThenKey && process.env.GAIA_TIMING_CHANNEL !== 'socket') {
  throw new Error(
    'The one-notch wheel/key test requires the authenticated socket channel to verify both receipts.',
  );
}
if (
  hoverClick &&
  (process.env.GAIA_TIMING_CHANNEL !== 'socket' || process.env.GAIA_TIMING_ORDERED_POINTER !== '1')
) {
  throw new Error('The hover/click overlap probe requires the socket channel and ordered pointer input.');
}
const browser = await puppeteer.launch({
  executablePath: process.env.GAIA_TIMING_CHROME,
  userDataDir: process.env.GAIA_TIMING_PROFILE,
  headless: true,
  args: [
    ...(await timingTlsArgs(url, process.env.GAIA_TIMING_CA_FILE)),
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ],
});
function waitForGuestPaint() {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 21_000));
  return Promise.race([window.gaiaTiming, timeout]);
}

function createVideoLogger() {
  const videoEvents = new Map<HTTPRequest, number>();
  let videoSequence = 0;
  return (req: HTTPRequest, event: string, status?: number) => {
    if (new URL(req.url()).pathname.endsWith('/gui/video')) {
      if (event === 'start') videoEvents.set(req, ++videoSequence);
      const networkError = event === 'failed' ? req.failure()?.errorText : undefined;
      // A browser error code helps distinguish an aborted viewer from a broken transport.
      // Never print arbitrary error text, addresses, request headers or response bodies.
      const reason = /^net::ERR_[A-Z0-9_]+$/.test(networkError ?? '') ? networkError : undefined;
      console.log(
        JSON.stringify({
          videoRequest: videoEvents.get(req),
          event,
          at: new Date().toISOString(),
          status,
          reason,
        }),
      );
      if (event === 'end' || event === 'failed') videoEvents.delete(req);
    }
  };
}

const trace = process.env.GAIA_TIMING_TRACE === '1';
const frameTrace = process.env.GAIA_TIMING_FRAME_TRACE === '1';
const expectedProvider = process.env.GAIA_TIMING_DESKTOP_PROVIDER;
const forceRelay = process.env.GAIA_TIMING_FORCE_RELAY === '1';
await runDesktopTiming(browser, trace, async (page, markClaimed) => {
  if (expectedProvider && !['https', 'livekit'].includes(expectedProvider))
    throw new Error('Expected https or livekit.');
  if (forceRelay && expectedProvider !== 'livekit')
    throw new Error('Select the LiveKit provider to require TURN.');
  if (expectedProvider === 'livekit') await page.evaluateOnNewDocument(installDesktopRtcTiming, forceRelay);
  await page.setViewport({ width: 1920, height: 920 });
  const requests = new Map();
  const ordered = process.env.GAIA_TIMING_ORDERED_POINTER === '1';
  const channelMode = process.env.GAIA_TIMING_CHANNEL;
  if (frameTrace) await page.evaluateOnNewDocument(installDesktopFrameChronology);
  await page.evaluateOnNewDocument(installInputTrace, trace, channelMode, frameTrace);
  // Include only transport events and UTC times for correlation with renewal logs.
  let streamContentType: string | undefined,
    streamRate: number | undefined,
    measuredRates: Set<number> | undefined;
  const logVideo = createVideoLogger();
  page.on('response', (res) => {
    if (res.ok() && new URL(res.url()).pathname.endsWith('/gui/video')) {
      const type = res.headers()['content-type'] ?? '';
      streamContentType = type.split(';')[0];
      const negotiated =
        streamContentType === 'application/vnd.gaia.vp8' ? type : (res.request().headers().accept ?? '');
      // The stock SDK rejects a WebRTC grant whose rate differs from its request.
      streamRate = Number(/;\s*fps=(12|30|60)\b/.exec(negotiated)?.[1] ?? 12);
      measuredRates?.add(streamRate);
    }
    logVideo(res.request(), 'headers', res.status());
  });
  if (trace)
    page.on('response', async (res) => {
      if (new URL(res.url()).pathname.endsWith('/gui/input') && res.status() === 200) {
        const body = await res.json().catch(() => undefined);
        if (typeof body?.commandId === 'string')
          console.log(
            JSON.stringify({
              commandId: body.commandId,
              operationId: JSON.parse(res.request().postData() ?? '{}').operationId,
            }),
          );
      }
    });
  page.on('requestfinished', (req) => logVideo(req, 'end'));
  page.on('requestfailed', (req) => logVideo(req, 'failed'));
  page.on('request', (req) => {
    logVideo(req, 'start');
    if (new URL(req.url()).pathname.includes('/gui/input')) requests.set(req, performance.now());
  });
  page.on('requestfailed', (req) => requests.delete(req));
  page.on('requestfinished', (req) => {
    if (!requests.has(req)) return;
    const response = req.response(),
      timing = response?.timing();
    console.log(
      JSON.stringify({
        endpoint: new URL(req.url()).pathname.split('/gui/').pop(),
        status: response?.status(),
        requestMs: Math.round(performance.now() - requests.get(req)),
        ...(timing && timing.receiveHeadersStart >= 0 && { headersMs: Math.round(timing.receiveHeadersStart) }),
        ...(timing &&
          timing.connectStart >= 0 && { connectMs: Math.round(timing.connectEnd - timing.connectStart) }),
      }),
    );
    requests.delete(req);
  });
  let capabilityTimer: ReturnType<typeof setTimeout> | undefined;
  const capabilitySamples: { status: number; ordered: boolean; hover: boolean }[] = [];
  const capability = hoverGesture
    ? new Promise((resolve) => {
        page.on('response', async (res) => {
          if (new URL(res.url()).pathname.endsWith('/gui/performance')) {
            const reading = res.status() === 200 ? await res.json().catch(() => undefined) : undefined;
            capabilitySamples.push({
              status: res.status(),
              ordered: reading?.orderedPointer === true,
              hover: reading?.hoverGesture === true,
            });
            if (capabilitySamples.length > 12) capabilitySamples.shift();
            if (reading?.hoverGesture && reading.orderedPointer) resolve(true);
          }
        });
      })
    : Promise.resolve(true);
  await page.evaluateOnNewDocument(installDesktopTimingAnchor);
  await page.goto(url.href);
  async function button(label: string) {
    const handle = await page.waitForFunction(
      (label) =>
        [...document.querySelectorAll('button')].find(
          (el) =>
            !el.matches(':disabled') &&
            (el.getAttribute('aria-label') === label || el.textContent.trim() === label),
        ),
      {},
      label,
    );
    try {
      const element = handle.asElement();
      if (!element) throw new Error('The requested desktop button disappeared.');
      await (await element.toElement('button')).click();
    } finally {
      await handle.dispose();
    }
  }
  await button('Open Computer desktop');
  await button('Take control');
  markClaimed();
  let openedPerformance = false;
  try {
    if (hoverGesture && !(await Promise.race([capability, delay(2500, false)]))) {
      // A transient first capacity reading can be empty. The normal diagnostics panel
      // polls the owner endpoint while open. Require affirmative capabilities before input.
      openedPerformance = await page.evaluate(() => {
        const toggle = [...document.querySelectorAll<HTMLElement>('details:not([open]) > summary')].find(
          (el) => el.textContent.trim() === 'Performance',
        );
        toggle?.click();
        return !!toggle;
      });
    }
    if (
      !(await Promise.race([
        capability,
        new Promise((resolve) => {
          capabilityTimer = setTimeout(() => resolve(false), 45000);
        }),
      ]))
    ) {
      throw new Error(
        'The owner performance endpoint did not advertise ordered hover gestures for this guest. ' +
          JSON.stringify(capabilitySamples),
      );
    }
  } finally {
    clearTimeout(capabilityTimer);
    if (openedPerformance)
      await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('details[open] > summary')]
          .find((el) => el.textContent.trim() === 'Performance')
          ?.click(),
      );
  }
  if (channelMode === 'socket')
    await page.waitForFunction(() => window.gaiaTimingChannelReady === true, { timeout: 12_000 });
  const canvas = await page.waitForSelector('.desktop-screen.is-controlled canvas');
  if (!canvas) throw new Error('The controlled desktop canvas was unavailable.');
  const screen = canvas;
  const counts = Number(process.env.GAIA_TIMING_SAMPLES || 10);
  if (!Number.isInteger(counts) || counts < 2 || counts > 50)
    throw new Error('Choose 2 to 50 samples per action.');
  async function measureFrameRate(rate: number) {
    await page.waitForFunction(
      (rate) =>
        [...document.querySelectorAll<HTMLOptionElement>('[aria-label="Desktop frame rate"] option')].some(
          (o) => o.value === String(rate),
        ),
      {},
      rate,
    );
    await page.select('[aria-label="Desktop frame rate"]', String(rate));
    let anchor: TimingAnchor;
    let measuring = false;
    async function calibrate() {
      const next = await (
        await page.waitForFunction(
          (previous) => {
            const canvas = document.querySelector<HTMLCanvasElement>('.desktop-screen canvas');
            const reader = window.gaiaTimingAnchor;
            if (reader.matches(canvas, previous)) return previous;
            const fresh = reader.locate(canvas);
            if (!fresh) {
              window.gaiaStableFixture = undefined;
              return;
            }
            const stable = window.gaiaStableFixture;
            if (!stable || !reader.matches(canvas, stable.anchor)) {
              window.gaiaStableFixture = { anchor: fresh, since: performance.now() };
              return;
            }
            if (performance.now() - stable.since >= 600) return stable.anchor;
          },
          { polling: 150, timeout: 45000 },
          anchor,
        )
      ).jsonValue();
      if (!next) throw new Error('No stable desktop timing fixture.');
      if (anchor && (next.x !== anchor.x || next.y !== anchor.y || next.scale !== anchor.scale)) {
        console.log(JSON.stringify({ rate, recalibrated: true, previous: anchor, anchor: next }));
      }
      anchor = next;
      return next;
    }
    anchor = await calibrate();
    console.log(JSON.stringify({ rate, anchor }));
    await page.waitForFunction(
      () =>
        document.querySelector('.desktop-caption')?.textContent === 'Live desktop' &&
        document.querySelector('.desktop-screen.is-controlled:not(:disabled) canvas:not([hidden])'),
    );
    const bounds = await screen.boundingBox();
    if (!bounds) throw new Error('The controlled desktop canvas is hidden.');
    const box = bounds;
    const guest = (x: number, y: number): Point => [
      Math.round(anchor.x + (x - 16) * anchor.scale),
      Math.round(anchor.y + (y - 16) * anchor.scale),
    ];
    // A status message or a panel resize can move the surface between gestures.
    // Re-read the rectangle before sending input. Timing starts at the browser event.
    async function screenPoint(x: number, y: number): Promise<Point> {
      if (!measuring) await calibrate();
      const rect = await page.$eval('.desktop-screen.is-controlled canvas', (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      });
      if (!rect.width || !rect.height) throw new Error('The controlled desktop surface is not visible.');
      const [u, v] = guest(x, y);

      return [rect.x + (u * rect.width) / anchor.w, rect.y + (v * rect.height) / anchor.h];
    }
    async function waitForColor(x: number, y: number, green: boolean, timeout: number) {
      await page.waitForFunction(
        ({ x, y, green, previous }) => {
          const canvas = document.querySelector<HTMLCanvasElement>('.desktop-screen canvas');
          const a = window.gaiaTimingAnchor.locate(canvas, previous);
          if (!a || !canvas) return;
          const [r, g, b] = canvas
            .getContext('2d')!
            .getImageData(Math.round(a.x + (x - 16) * a.scale), Math.round(a.y + (y - 16) * a.scale), 1, 1).data;
          return green ? g > r + 50 && g > b + 30 : b > r + 70 && b > g + 50;
        },
        { polling: 'raf', timeout },
        { x, y, green, previous: anchor },
      );
    }
    async function moveTo(x: number, y: number) {
      const [left, top] = await screenPoint(x, y);
      return page.mouse.move(left, top);
    }
    async function clickAt(x: number, y: number, options?: MouseClickOptions) {
      const [left, top] = await screenPoint(x, y);
      return page.mouse.click(left, top, options);
    }
    await page.evaluate(() => {
      const sample: PaintSample = {
        previous: null,
        frames: 0,
        presentations: 0,
        maxGapMs: 0,
        gapsOverOneSecond: 0,
        gaps: [],
      };
      window.gaiaPaintSample = sample;
      let previous = 0;
      // Match the Performance panel: several decoded frames can land before a single display refresh.
      const presentation = () => {
        if (window.gaiaPaintSample !== sample) return;
        if (!document.hidden && sample.frames !== previous) sample.presentations++;
        previous = sample.frames;
        requestAnimationFrame(presentation);
      };
      requestAnimationFrame(presentation);
    });
    if (expectedProvider) {
      const expectedType =
        expectedProvider === 'https' ? 'application/vnd.gaia.vp8' : 'application/vnd.gaia.livekit+ndjson';
      if (streamContentType !== expectedType)
        throw new Error('Installed desktop negotiated an unexpected response type.');
      await page.waitForFunction(
        (provider) => window.gaiaPaintSample?.provider === provider,
        { timeout: 8000 },
        expectedProvider,
      );
      if (streamRate !== rate)
        throw new Error(`Expected ${rate} fps, but the established stream selected ${streamRate}.`);
      measuredRates = new Set([streamRate]);
    }
    if (process.env.GAIA_TIMING_STATIC_PIXELS === '1') {
      // Measure stationary Firefox tab-strip text at native canvas resolution, apart from timing trials.
      const quality = await page.evaluate(async () => {
        const canvas = document.querySelector<HTMLCanvasElement>('.desktop-screen canvas');
        const ctx = canvas!.getContext('2d')!;
        const read = () => ctx.getImageData(40, 6, 154, 27).data;
        const reference = read();
        let previous = reference,
          transitions = 0;
        const perSecond: number[] = [];
        let frames = 0,
          changedFrames = 0,
          worstPixels = 0,
          peakDelta = 0;
        let last = window.gaiaPaintSample.frames;
        const until = performance.now() + 8000;
        while (performance.now() < until) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const next = window.gaiaPaintSample.frames;
          if (next === last) continue;
          last = next;
          frames++;
          const pixels = read();
          let changed = 0,
            movement = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const delta = Math.max(
              Math.abs(pixels[i] - reference[i]),
              Math.abs(pixels[i + 1] - reference[i + 1]),
              Math.abs(pixels[i + 2] - reference[i + 2]),
            );
            if (
              Math.max(
                Math.abs(pixels[i] - previous[i]),
                Math.abs(pixels[i + 1] - previous[i + 1]),
                Math.abs(pixels[i + 2] - previous[i + 2]),
              ) >= 8
            )
              movement++;
            if (delta >= 8) changed++;
            peakDelta = Math.max(peakDelta, delta);
          }
          previous = pixels;
          if (movement) transitions++;
          const second = Math.min(7, Math.floor((performance.now() - until + 8000) / 1000));
          perSecond[second] = Math.max(perSecond[second] ?? 0, movement);
          if (changed) changedFrames++;
          worstPixels = Math.max(worstPixels, changed);
        }
        if (frames < 2) throw new Error('Insufficient live frames for quality measurement');
        return { frames, changedFrames, transitions, worstPixels, peakDelta, perSecond };
      });
      console.log(JSON.stringify({ rate, stationaryTabStrip: quality }));
    }
    if (process.env.GAIA_TIMING_PAIRED_MEDIA === '1') {
      // The second viewer needs the validated fixture geometry from this exact takeover.
      // The handshake contains only the rate and display geometry.
      if (!process.send) throw new Error('Paired media measurement requires a local QA coordinator.');
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          process.off('message', onMessage);
          process.off('disconnect', onDisconnect);
          if (error) reject(error);
          else resolve();
        };
        const onDisconnect = () => finish(new Error('QA coordinator disconnected.'));
        const onMessage = (message: { type?: string; rate?: number }) => {
          if (message?.type === 'viewer-ready' && message.rate === rate) finish();
          else finish(new Error('Unexpected paired viewer response.'));
        };
        const timer = setTimeout(() => finish(new Error('Second viewer did not receive the QA fixture.')), 45000);
        process.once('message', onMessage);
        process.once('disconnect', onDisconnect);
        process.send!({ type: 'fixture-ready', rate, anchor });
      });
    }
    const results: Record<string, number[]> = {};
    const dispatchDelays: Record<string, number[]> = {};
    const releaseDelays: Record<string, number[]> = {};
    // Start the clock at the browser input event. Stop on the first animation frame with the
    // expected remote pixel. HTTP acknowledgements and optimistic local pointer changes do not count.
    async function measure(
      kind: 'hover' | 'click' | 'warmClick' | 'queuedClick' | 'explicitClick' | 'type' | 'wheel' | 'doubleClick',
      event: keyof DocumentEventMap,
      probe: Point,
      act: () => Promise<void>,
      prepare?: () => Promise<void>,
    ) {
      await calibrate();
      if (prepare) await prepare();
      const row = {
        hover: 0,
        click: 1,
        queuedClick: 1,
        warmClick: 1,
        explicitClick: 1,
        type: 2,
        wheel: 3,
        doubleClick: 4,
      }[kind];
      const marks = trace ? Array.from({ length: 34 }, (_, i) => guest(524 + i * 8, 17 + row * 10)) : [];
      await page.evaluate(observeGesture, {
        event,
        probe: guest(...probe),
        marks,
        anchor,
        requireStableKey: kind === 'type' && marks.length === 34,
      });
      measuring = true;
      try {
        await act();
      } finally {
        measuring = false;
      }
      const observation = await page.evaluate(waitForGuestPaint);
      if (observation && 'discarded' in observation) {
        console.error(
          JSON.stringify({
            rate,
            kind,
            discarded: observation.discarded,
            previousAnchor: observation.previousAnchor,
            observedAnchor: observation.observedAnchor,
          }),
        );
        throw new Error(
          'Discarded ' + kind + ' sample because the guest fixture moved. The input was not resent.',
        );
      }
      if (observation === null) {
        const state = await page.evaluate(
          ({ anchor, box, marks }) => {
            const c = document.querySelector<HTMLCanvasElement>('.desktop-screen canvas');
            let markerShift, surfaceShift, finalGuestOffset;
            if (c) {
              const rect = c.getBoundingClientRect();
              surfaceShift = [Math.round(rect.x - box.x), Math.round(rect.y - box.y)];
              const ctx = c.getContext('2d')!;
              // Distinguish a stale sampled color from a fresh stamped input whose expected
              // color never appeared. Neither is counted as a confirmed timing sample.
              if (
                marks.length === 34 &&
                window.gaiaProbeState.inputWall !== undefined &&
                Number.isFinite(window.gaiaProbeState.inputWall)
              ) {
                const cells = marks.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[0]);
                if (
                  cells[0] <= 60 &&
                  cells[cells.length - 1] >= 195 &&
                  cells.every((value) => value <= 60 || value >= 195)
                ) {
                  const stamp = cells.slice(1, -1).reduce((v, cell) => v * 2 + Number(cell >= 195), 0);
                  finalGuestOffset = window.gaiaTimingAnchor.stampDelta(stamp, window.gaiaProbeState.inputWall);
                }
              }
              const x = Math.round(anchor.x + 8 * anchor.scale);
              const { data } = ctx.getImageData(x, 0, 1, c.height);
              for (let y = 50; y < c.height / 2; y++) {
                const i = y * 4;
                if (data[i] > 200 && data[i + 1] < 55 && data[i + 2] > 200) {
                  markerShift = y - anchor.y;
                  break;
                }
              }
            }
            return {
              markerShift,
              surfaceShift,
              finalGuestOffset,
              probe: window.gaiaProbeState,
              controlled: !!document.querySelector('.desktop-screen.is-controlled'),
              visible: document.visibilityState,
              lastInputs: window.gaiaInputStarts.slice(-4).map((input) => ({
                action: input.action,
                operationId: input.operationId,
                sentAgoMs: Math.round(performance.now() - input.time),
                hasReply: input.replyAt !== undefined,
                hasReceipt: !!input.commandId,
                success: input.success,
                unconfirmed: input.unconfirmed,
              })),
              frameAgeMs:
                window.gaiaPaintSample.previous === null
                  ? undefined
                  : Math.round(performance.now() - window.gaiaPaintSample.previous),
            };
          },
          { anchor, box, marks },
        );
        console.error(JSON.stringify({ missingFrame: kind, rate, ...state }));
        throw new Error('No corresponding guest pixel change for ' + kind + ' at ' + rate + ' fps.');
      }
      const action = {
        hover: 'gui_move',
        click: ordered ? 'gui_drag' : 'gui_click',
        doubleClick: ordered ? 'gui_drag' : 'gui_double_click',
        queuedClick: ordered ? 'gui_drag' : 'gui_click',
        warmClick: ordered ? 'gui_drag' : 'gui_click',
        explicitClick: 'gui_click',
        type: 'gui_type',
        wheel: 'gui_scroll',
      }[kind];
      const dispatch = await page.evaluate(
        ({ action, start, released, hoverGesture, kind }) => {
          let entry = window.gaiaInputStarts.find((entry) => entry.action === action && entry.time >= start);
          if (hoverGesture && ['hover', 'click', 'doubleClick', 'queuedClick', 'warmClick'].includes(kind)) {
            const candidates = [...window.gaiaInputStarts, ...window.gaiaPointerSamples].filter(
              (item) =>
                item.time >= start &&
                item.edgeCount !== undefined &&
                (kind === 'hover' ? item.edgeCount === 0 : item.edgeCount > 0),
            );
            candidates.sort((a, b) => a.time - b.time);
            entry = candidates[0];
          }
          if (!entry) return null;
          const previous = window.gaiaInputStarts.findLast(
            (item) => item.time < entry.time && item.operationId !== entry.operationId,
          );
          const samples = window.gaiaPointerSamples
            .filter(
              (item) => item.operationId === entry.operationId && item.time >= start && (item.edgeCount ?? 0) > 0,
            )
            .slice(0, 4)
            .map((item) => ({
              sequence: item.sequence,
              edges: item.edgeCount,
              sentMs: Math.round(item.time - start),
              accepted: item.accepted,
              ...(item.replyAt !== undefined && { replyMs: Math.round(item.replyAt - start) }),
            }));
          // Include the original command as well as progress. A short tap may send both edges together.
          const release =
            released === undefined
              ? undefined
              : [...window.gaiaInputStarts, ...window.gaiaPointerSamples]
                  .filter(
                    (item) =>
                      item.operationId === entry.operationId &&
                      item.time >= released &&
                      item.edgeCount !== undefined &&
                      item.edgeCount >= (kind === 'doubleClick' ? 4 : 2) &&
                      item.edgeCount % 2 === 0,
                  )
                  .sort((one, two) => one.time - two.time)[0];
          return {
            samples,
            releaseQueueMs: release && released !== undefined ? Math.round(release.time - released) : undefined,
            ms: Math.round(entry.time - start),
            operationId: entry.operationId,
            transport: entry.transport ?? 'http',
            ...(previous?.replyAt !== undefined && {
              previousAction: previous.action,
              previousReplyMs: Math.round(previous.replyAt - start),
            }),
          };
        },
        { action, start: observation.start, released: observation.released, kind, hoverGesture },
      );
      if (trace && !dispatch) {
        const diagnostic = await page.evaluate(
          (start) => ({
            bound: !!window.gaiaTimingChannelReady,
            recent: [...window.gaiaInputStarts, ...window.gaiaPointerSamples]
              .filter((v) => v.time >= start - 1500)
              .sort((a, b) => a.time - b.time)
              .slice(-8)
              .map((v) => ({
                action: v.action,
                transport: v.transport ?? 'http',
                edges: v.edgeCount,
                timeFromInput: Math.round(v.time - start),
                accepted: v.accepted,
                success: v.success,
                operationId: v.operationId,
              })),
          }),
          observation.start,
        );
        throw new Error(
          'Missing matching input dispatch for ' + kind + ' at ' + rate + ' fps. ' + JSON.stringify(diagnostic),
        );
      }
      if (channelMode === 'socket' && dispatch?.transport !== 'socket')
        throw new Error('Input did not use the authenticated channel: ' + kind);
      const dispatchMs = dispatch?.ms ?? null;
      recordMeasurement(results, kind, observation.ms);
      if (dispatchMs !== null) recordMeasurement(dispatchDelays, kind, dispatchMs);
      if (dispatch?.releaseQueueMs !== undefined && Number.isFinite(dispatch.releaseQueueMs))
        recordMeasurement(releaseDelays, kind, dispatch.releaseQueueMs);
      console.log(
        JSON.stringify({
          rate,
          kind,
          ms: observation.ms,
          releaseToFrameMs: observation.releaseMs,
          dispatchMs,
          transport: dispatch?.transport,
          ...(trace && {
            releaseQueueMs: dispatch?.releaseQueueMs,
            samples: dispatch?.samples,
            previousAction: dispatch?.previousAction,
            previousReplyMs: dispatch?.previousReplyMs,
            eventWall: observation.wall,
            operationId: dispatch?.operationId,
          }),
          ...observation.stages,
        }),
      );
      await delay(450);
    }
    if (compoundOnly) {
      // Seed both timestamp rows on a new fixture before measuring any paired input.
      await clickAt(95, 105);
      await delay(850);
      await page.keyboard.press('a');
      await delay(850);
      await clickAt(630, 310);
      await delay(700);
      await page.keyboard.down('Control');
      await page.keyboard.press('Home');
      await page.keyboard.up('Control');
      await waitForColor(357, 37, false, 7000);
      await page.mouse.wheel({ deltaY: 160 });
      await waitForColor(357, 37, true, 7000);
      await page.mouse.wheel({ deltaY: -160 });
      await waitForColor(357, 37, false, 7000);
      await delay(700);
    } else {
      await measureSamples(counts, async function measureClick() {
        if (primaryOnly) {
          // This sweep measures the physical press. Hover color is qualified by the full gesture sweep.
          await moveTo(77, 26);
          await delay(450);
        } else {
          await moveTo(600, 280);
          await waitForColor(74, 24, false, 5000);
          await delay(450);
          await measure('hover', 'pointermove', [74, 24], () => moveTo(77, 26));
          if (hoverGesture) await page.waitForFunction(() => window.gaiaInputStarts.at(-1)?.replyAt !== undefined);
        }
        await measure('click', ordered ? 'pointerdown' : 'click', [297, 37], () =>
          clickAt(77, 26, { delay: pressMs }),
        );
      });
      if (hoverClick && !primaryOnly) {
        for (const kind of hoverGesture ? (['queuedClick', 'warmClick'] as const) : (['queuedClick'] as const)) {
          await measureSamples(counts, async function measureHoverClick() {
            if (hoverGesture)
              await page.waitForFunction(() => window.gaiaInputStarts.at(-1)?.replyAt !== undefined);
            const beforeMovingAway = await page.evaluate(() => window.gaiaInputStarts.length);
            await moveTo(600, 280);
            await page.waitForFunction(
              (before) =>
                window.gaiaInputStarts
                  .slice(before)
                  .some(
                    (entry) =>
                      (entry.action === 'gui_move' || entry.edgeCount === 0) && entry.replyAt !== undefined,
                  ),
              { polling: 'raf', timeout: 5000 },
              beforeMovingAway,
            );
            const before = await page.evaluate(() => window.gaiaInputStarts.length);
            await moveTo(77, 26);
            await page.waitForFunction(
              (before, requirePending) =>
                window.gaiaInputStarts
                  .slice(before)
                  .some(
                    (entry) =>
                      (entry.action === 'gui_move' || entry.edgeCount === 0) &&
                      (!requirePending || entry.replyAt === undefined),
                  ),
              { polling: 5, timeout: 5000 },
              before,
              kind === 'queuedClick',
            );
            if (kind === 'warmClick') await waitForColor(74, 24, true, 5000);
            await measure(kind, 'pointerdown', [297, 37], () => clickAt(77, 26, { delay: pressMs }));
          });
        }
      }
      await clickAt(95, 105);
      await delay(850);
      await page.evaluate(() => {
        delete window.gaiaLastKeyMarker;
      });
      await measureSamples(counts, () => measure('type', 'keydown', [416, 37], () => page.keyboard.press('a')));
      await clickAt(630, 310);
      await delay(700);
      await page.keyboard.down('Control');
      await page.keyboard.press('Home');
      await page.keyboard.up('Control');
      await waitForColor(357, 37, false, 7000);
      await delay(800);
      await measureSamples(counts, (index) =>
        measure('wheel', 'wheel', [357, 37], () => page.mouse.wheel({ deltaY: index % 2 ? -160 : 160 })),
      );
    }
    if (wheelThenKey) {
      const expectedSuccessor = process.env.GAIA_TIMING_EXPECTED_WHEEL_SUCCESSOR;
      const advertised = await page.evaluate(() => window.gaiaWheelSuccessorReady === true);
      if (
        expectedSuccessor !== undefined &&
        (!['0', '1'].includes(expectedSuccessor) || advertised !== (expectedSuccessor === '1'))
      ) {
        throw new Error('The advertised wheel successor capability differs from the requested qualification arm.');
      }
      await clickAt(95, 105);
      await delay(850);
      await moveTo(630, 310);
      await delay(500);
      const testSuccessorAck = process.env.GAIA_TIMING_SUCCESSOR_RECOVERY === '1';
      if (testSuccessorAck && !advertised)
        throw new Error('The guest qualification requires wheel successor support.');
      await measureSamples(counts + Number(testSuccessorAck), async function measureWheelThenKey(index) {
        await calibrate();
        const geometry = {
          anchor,
          wheel: guest(357, 37),
          key: guest(416, 37),
          fieldStart: guest(75, 97),
          fieldTail: guest(105, 97),
          fieldEnd: guest(190, 119),
          stamps: [2, 3].map((row) => Array.from({ length: 34 }, (_, i) => guest(524 + i * 8, 17 + row * 10))),
        };
        // Clear the fixed input before the sample; wait for its placeholder and the setup receipt.
        const setup = await page.evaluate(() => window.gaiaInputStarts.length);
        await page.keyboard.down('Control');
        await page.keyboard.press('a');
        await page.keyboard.up('Control');
        await page.keyboard.press('Backspace');
        const direction = await (
          await page.waitForFunction(
            observeWheelAndKey,
            { polling: 'raf', timeout: 10000 },
            { g: geometry, setup },
          )
        ).jsonValue();
        // Chrome may deliver a compositor wheel after the CDP call returns. Wait only for its
        // local DOM event, then press the key without waiting for the network or a changed frame.
        if (!direction) throw new Error('The desktop did not establish a scroll direction.');
        let successorRecovery;
        if (index === counts) {
          await page.evaluate(() => {
            window.interruptSuccessorAck = true;
          });
          successorRecovery = page
            .waitForResponse(
              async (res) => {
                if (!res.ok() || !res.url().endsWith('/gui/input/result')) return false;
                const body = await res.json().catch(() => undefined);
                return (
                  body?.action === 'gui_type' &&
                  body.success === true &&
                  !!body.commandId &&
                  page.evaluate((id) => id === window.interruptedSuccessorCommand, body.commandId)
                );
              },
              { timeout: 20000 },
            )
            .then((res) => res.json());
          successorRecovery.catch(() => {});
        }
        await Promise.all([
          page.mouse.wheel({ deltaY: direction * 40 }),
          page.evaluate(() =>
            Promise.race([
              window.gaiaWheelBegin,
              new Promise((_, reject) => setTimeout(() => reject(new Error('No browser wheel event')), 3000)),
            ]),
          ),
        ]);
        await page.keyboard.press('a');
        const obs = await page.evaluate(() => window.gaiaWheelKeyResult);
        if ('discarded' in obs) {
          console.error(
            JSON.stringify({
              rate,
              kind: 'wheelThenKey',
              discarded: obs.discarded,
              previousAnchor: obs.previousAnchor,
              observedAnchor: obs.observedAnchor,
            }),
          );
          throw new Error('Discarded wheel/key sample because the guest fixture moved. Neither input was resent.');
        }
        if ('error' in obs) throw new Error(obs.error + ' at ' + rate + ' fps.');
        await page.waitForFunction(
          (sent) => window.gaiaInputStarts.slice(sent).filter((x) => x.replyAt !== undefined).length >= 2,
          { timeout: 12000 },
          obs.sent,
        );
        const receipt = await page.evaluate(({ sent, pointerSamples }) => {
          window.gaiaWheelKeyActive = 0;
          const commands = window.gaiaInputStarts.slice(sent);
          const [wheel, key] = commands;
          const valid =
            commands.length === 2 &&
            window.gaiaPointerSamples.length === pointerSamples &&
            wheel.action === 'gui_scroll' &&
            key.action === 'gui_type' &&
            commands.every((x) => x.transport === 'socket' && x.expectedValue && x.success && x.commandId) &&
            wheel.commandId !== key.commandId &&
            wheel.messageType === 'input' &&
            (key.messageType === 'input' || key.afterOperationId === wheel.operationId);
          if (!valid) return;
          return commands.map(
            ({ action, time, replyAt, commandId, operationId, messageType, afterOperationId, ingressWall }) => ({
              action,
              sentWall: performance.timeOrigin + time,
              replyWall: replyAt === undefined ? undefined : performance.timeOrigin + replyAt,
              commandId,
              operationId,
              messageType,
              afterOperationId,
              ingressWall,
            }),
          );
        }, obs);
        if (!receipt)
          throw new Error('Expected exactly one confirmed single-notch wheel and one confirmed letter, in order.');
        if (expectedSuccessor !== undefined && (receipt[1].messageType === 'afterWheel') !== advertised) {
          throw new Error('The owner key did not use the transport under test.');
        }
        if (successorRecovery) {
          const recovered = await successorRecovery;
          const sends = await page.evaluate(
            (sent) => window.gaiaInputStarts.slice(sent).map((entry) => entry.action),
            obs.sent,
          );
          if (
            receipt[1].messageType !== 'afterWheel' ||
            receipt[1].commandId !== recovered.commandId ||
            sends.length !== 2 ||
            sends[0] !== 'gui_scroll' ||
            sends[1] !== 'gui_type'
          )
            throw new Error(
              'Successor recovery did not reproduce its original receipt with exactly one wheel and one key.',
            );
          await page.waitForFunction(
            () =>
              window.gaiaTimingChannelReady &&
              window.gaiaTimingSocket !== window.gaiaInterruptedSocket &&
              window.gaiaTimingSocket.readyState === WebSocket.OPEN,
            { timeout: 20000 },
          );
          console.log(
            JSON.stringify({
              recovery: 'successor acknowledgement lost',
              originalReceipt: true,
              wheelSends: 1,
              keySends: 1,
              rebound: true,
            }),
          );
          return;
        }
        const events = [
          {
            kind: 'wheel',
            eventWall: obs.origin + obs.wheelStart,
            [expectedProvider === 'livekit' ? 'visibleFrameWall' : 'httpsFrameWall']: obs.origin + obs.wheelFrame,
            guestStamp: obs.wheelStamp,
            color: obs.wheelColor,
            receipt: receipt[0],
          },
          {
            kind: 'type',
            eventWall: obs.origin + obs.keyStart,
            [expectedProvider === 'livekit' ? 'visibleFrameWall' : 'httpsFrameWall']: obs.origin + obs.keyFrame,
            guestStamp: obs.keyStamp,
            color: obs.keyColor,
            receipt: receipt[1],
          },
        ];
        const ms = Math.round(obs.keyFrame - obs.wheelStart);
        recordMeasurement(results, 'wheelThenKey', ms);
        let presentationOrder = 'same-frame';
        if (obs.wheelFrame < obs.keyFrame) presentationOrder = 'scroll-first';
        else if (obs.keyFrame < obs.wheelFrame) presentationOrder = 'key-first';
        console.log(
          JSON.stringify({
            rate,
            kind: 'wheelThenKey',
            events,
            ms,
            ...(obs.httpsFrames && { httpsFrames: obs.httpsFrames }),
            wheelToFrameMs: Math.round(obs.wheelFrame - obs.wheelStart),
            keyToFrameMs: Math.round(obs.keyFrame - obs.keyStart),
            browserGestureGapMs: Math.round(obs.keyStart - obs.wheelStart),
            guestScrollToInputMs: obs.guestScrollToInputMs,
            presentationOrder,
            scrollToKeyFrameMs: Math.round(obs.keyFrame - obs.wheelFrame),
          }),
        );
      });
    }
    if (!compoundOnly && process.env.GAIA_TIMING_DOUBLE_CLICK === '1') {
      const session = await page.createCDPSession();
      try {
        await measureSamples(counts, async function measureDoubleClick() {
          await delay(600);
          await measure('doubleClick', ordered ? 'pointerdown' : 'click', [478, 37], async () => {
            const [x, y] = await screenPoint(77, 26);
            await page.mouse.move(x, y);
            for (const clickCount of [1, 2]) {
              if (clickCount === 2) await delay(65);
              await session.send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                button: 'left',
                buttons: 1,
                x,
                y,
                clickCount,
              });
              await session.send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                button: 'left',
                buttons: 0,
                x,
                y,
                clickCount,
              });
            }
          });
        });
      } finally {
        await session.detach();
      }
    }
    if (process.env.GAIA_TIMING_EXPLICIT_CLICK === '1') {
      // The accessible control always requests exactly one click. Compare it with the same
      // guest action on the direct surface, which also recognizes native double-clicks.
      await page.click('.desktop-input-options > summary');
      await page.click('.desktop-pointer-options > summary');
      const coords = await page.$$('.desktop-pointer-options > .desktop-point input');
      async function setExplicitPoint() {
        const point = guest(77, 26);
        for (const [index, field] of coords.entries()) {
          await field.focus();
          await page.keyboard.down('Control');
          await page.keyboard.press('a');
          await page.keyboard.up('Control');
          await page.keyboard.type(String(point[index]));
          if ((await field.evaluate((el) => el.valueAsNumber)) !== point[index])
            throw new Error('Pointer coordinate entry failed.');
        }
      }
      await measureSamples(counts, () =>
        measure('explicitClick', 'click', [297, 37], () => button('Click point'), setExplicitPoint),
      );
      await page.click('.desktop-pointer-options > summary');
      await page.click('.desktop-input-options > summary');
      await screen.scrollIntoView();
      const restored = await screen.boundingBox();
      if (!restored) throw new Error('The restored desktop canvas is hidden.');
      await page.mouse.move(restored.x + restored.width / 2, restored.y + restored.height / 2);
    }
    if (watchSeconds) {
      const counts = () =>
        page.evaluate(() => {
          const { frames, presentations } = window.gaiaPaintSample;
          return { frames, presentations };
        });
      const before = await counts();
      const start = performance.now();
      await delay(watchSeconds * 1000);
      const elapsed = performance.now() - start;
      const after = await counts();
      console.log(
        JSON.stringify({
          rate,
          watchSeconds: Math.round(elapsed / 1000),
          canvasDrawFps: ((after.frames - before.frames) * 1000) / elapsed,
          displayedFps: ((after.presentations - before.presentations) * 1000) / elapsed,
        }),
      );
    }
    const video = await page.evaluate(async () => {
      const { frames, maxGapMs, gapsOverOneSecond, gaps, previous, provider, trackId, rtcProof } =
        window.gaiaPaintSample;
      const finalRtc = trackId && (await window.gaiaDesktopRtcStats?.(trackId));
      const rtc = finalRtc || (trackId && rtcProof?.trackId === trackId ? rtcProof.stats : undefined);
      Reflect.deleteProperty(window, 'gaiaPaintSample');
      return {
        frames,
        maxGapMs,
        gapsOverOneSecond,
        gaps,
        provider,
        rtc,
        lastPaintAgeMs: previous === null ? undefined : Math.round(performance.now() - previous),
        ...(rtc && { rtcObservation: finalRtc ? 'end-of-window' : 'while-rendering' }),
      };
    });
    console.log(JSON.stringify({ rate, video }));
    if (expectedProvider) {
      const selected = await page.$eval('[aria-label="Desktop frame rate"]', (el) =>
        Number((el as HTMLSelectElement).value),
      );
      if (selected !== rate || !measuredRates || measuredRates.size !== 1 || !measuredRates.has(rate))
        throw new Error(
          `Frame rate changed during a ${rate} fps measurement: ${[...(measuredRates ?? [])].join(', ')}.`,
        );
      console.log(JSON.stringify({ verifiedRate: rate }));
      measuredRates = undefined;
    }
    if (
      expectedProvider &&
      (video.provider !== expectedProvider || (expectedProvider === 'livekit' && !video.rtc))
    )
      throw new Error('The selected transport did not deliver the measured desktop frames.');
    if (forceRelay && video.rtc?.localCandidate !== 'relay')
      throw new Error('Forced TURN experiment did not select a browser relay candidate.');
    for (const [kind, values] of Object.entries(results)) {
      const sorted = values.toSorted((a, b) => a - b);
      const percentile = (values: number[], p: number) => values[Math.ceil(p * values.length) - 1];
      const dispatch = (dispatchDelays[kind] ?? []).toSorted((a, b) => a - b);
      const releases = (releaseDelays[kind] ?? []).toSorted((a, b) => a - b);
      console.log(
        JSON.stringify({
          rate,
          kind,
          n: sorted.length,
          p50: percentile(sorted, 0.5),
          p95: percentile(sorted, 0.95),
          max: sorted.at(-1),
          dispatchSamples: dispatch.length,
          dispatchP50: percentile(dispatch, 0.5),
          ...(releases.length && {
            releaseSamples: releases.length,
            releaseQueueP50: percentile(releases, 0.5),
            releaseQueueP95: percentile(releases, 0.95),
          }),
        }),
      );
    }
  }
  for (const rate of rates) await measureFrameRate(rate);

  if (process.env.GAIA_TIMING_RECOVERY === '1') {
    await delay(800);
    if (channelMode === 'socket') {
      // A previous fault can replace the live canvas while the control socket reconnects.
      // Target the current desktop before arming the acknowledgement-loss test.
      await page.waitForFunction(
        () =>
          window.gaiaTimingChannelReady &&
          window.gaiaTimingSocket?.readyState === WebSocket.OPEN &&
          document.querySelector('.desktop-caption')?.textContent === 'Live desktop' &&
          document.querySelector('.desktop-screen.is-controlled:not(:disabled) canvas:not([hidden])'),
        { timeout: 20000 },
      );
      await page.hover('.desktop-screen.is-controlled:not(:disabled) canvas:not([hidden])');
      const before = await page.evaluate(() => {
        window.interruptWheelAck = true;
        return window.gaiaInputStarts.filter((x) => x.action === 'gui_scroll').length;
      });
      const [response] = await Promise.all([
        page
          .waitForResponse(
            async (res) => {
              if (!res.url().endsWith('/gui/input/result') || !res.ok()) return false;
              const receipt = await res.json().catch(() => undefined);
              if (receipt?.action !== 'gui_scroll' || receipt.success !== true || !receipt.commandId) return false;
              return page.evaluate((id) => window.interruptedWheelCommand === id, receipt.commandId);
            },
            { timeout: 20000 },
          )
          .catch(async (error) => {
            const diagnostic = await page.evaluate(() => ({
              interrupted: !!window.interruptedWheelCommand,
              wheels: window.gaiaInputStarts.filter((x) => x.action === 'gui_scroll').length,
              controlled: !!document.querySelector('.desktop-screen.is-controlled'),
            }));
            console.error(JSON.stringify({ socketRecovery: diagnostic, previousWheels: before }));
            throw error;
          }),
        page.mouse.wheel({ deltaY: 80 }),
      ]);
      const receipt = await response.json();
      const proof = await page.evaluate(
        ({ before, receipt }) => ({
          terminal: receipt.success === true,
          original: receipt.commandId === window.interruptedWheelCommand,
          sends: window.gaiaInputStarts.filter((x) => x.action === 'gui_scroll').length - before,
        }),
        { before, receipt },
      );
      if (!proof.terminal || !proof.original || proof.sends !== 1) {
        throw new Error(
          'Wheel acknowledgement did not recover its original command exactly once. ' + JSON.stringify(proof),
        );
      }
      console.log(JSON.stringify({ recovery: 'socket acknowledgement lost', originalReceipt: true, sends: 1 }));
    } else {
      await verifyWheelRecovery(page, 'before');
      await verifyWheelRecovery(page, 'after');
    }
  }
  if (process.env.GAIA_TIMING_OFFLINE === '1') {
    await delay(800);
    await verifyWheelRecovery(page, 'offline');
  }
});
