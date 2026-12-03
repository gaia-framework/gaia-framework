import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { installDesktopFrameChronology, playbackDiagnostic } from './desktop-timing-frames.ts';
import { installDesktopTimingAnchor, type TimingAnchor, type Point } from './desktop-timing-anchor.ts';
import { matchDesktopFrames, matchWheelKeyFrames } from './desktop-livekit-timing.ts';

const wheel = { kind: 'wheel', eventWall: 1000, httpsFrameWall: 1110, guestStamp: 750, color: 'green' };
const key = { kind: 'type', eventWall: 1008, httpsFrameWall: 1192, guestStamp: 800, color: 'blue' };
const sample = { kind: 'wheelThenKey', ms: 192, events: [wheel, key] };
const frames = [
  { row: 3, stamp: 750, when: 1120, color: 'green' },
  { row: 2, stamp: 800, when: 1130, color: 'blue', hasLetter: false },
  { row: 2, stamp: 800, when: 1170, color: 'blue', hasLetter: true },
];

test('guest stamp intervals preserve direction across wrap and full epoch timestamps', () => {
  const savedWindow = globalThis.window;
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: {} });
  try {
    installDesktopTimingAnchor();
    const { stampDelta } = window.gaiaTimingAnchor;
    const period = 2 ** 32;
    assert.equal(stampDelta(4, period - 3), 7);
    assert.equal(stampDelta(period - 3, 4), -7);
    assert.equal(stampDelta(4, 410 * period - 3), 7);
    assert.equal(stampDelta(42, 42), 0);
  } finally {
    if (savedWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else globalThis.window = savedWindow;
  }
});

test('matches the visible wheel and following letter to their respective browser events', () => {
  const measured = matchWheelKeyFrames(sample, frames);
  assert.equal(measured.https, 192);
  assert.equal(measured.rtc, 170);
  assert.deepEqual(
    measured.events.map(({ https, rtc }) => [https, rtc]),
    [
      [110, 120],
      [184, 162],
    ],
  );
});

test('joins receiver timings to the first matching frame visible after the input', () => {
  const receiver = { received: 1138, composed: 1163, processingMs: 2, rtpTimestamp: 90300 };
  const observed = [frames[0], { ...frames[1], receiver: { composed: 1123 } }, { ...frames[2], receiver }];
  const compound = matchWheelKeyFrames(sample, observed);
  assert.deepEqual(compound.events[1].rtcReceiver, receiver);
  assert.equal('rtcReceiver' in compound.events[0], false);

  const native = { kind: 'type', ms: 192, eventWall: 1008, guestEvent: 30 };
  const markers = [999, 1170, 1200].map((when) => ({
    row: 2,
    stamp: 1038,
    when,
    receiver: { composed: when - 7 },
  }));
  const [match] = matchDesktopFrames([native], markers);
  assert.equal(match.rtc, 162);
  assert.deepEqual(match.rtcReceiver, { composed: 1163 });
  assert.equal(matchDesktopFrames([native], markers.slice(0, 1))[0].rtc, null);
});

test('keeps per-event sampling time distinct from the last actual canvas draw and forwards it only when collected', () => {
  const saved = globalThis.window;
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: {} });
  try {
    installDesktopFrameChronology();
    const trace = window.gaiaCreateFrameChronology(1000, 990);
    trace.submit(1050, 17000);
    trace.draw(1052, 17000, 1050);
    trace.sample(1066);
    trace.colorChange('wheel', 1066);
    trace.match('wheel', 1066);
    trace.submit(1100, 34000);
    trace.draw(1103, 34000, 1100);
    trace.sample(1280);
    trace.colorChange('key', 1280);
    trace.match('key', 1280);
    trace.colorChange('wheel', 1280);
    for (let i = 1; i <= 12; i++) trace.sample(1280 + i * 110);
    const httpsFrames = trace.report();
    assert.equal(httpsFrames.previousDrawAgeMs, 10);
    assert.deepEqual(httpsFrames.matched.key, {
      atMs: 280,
      drawCount: 2,
      sampleCount: 2,
      drawMs: 103,
      timestampUs: 34000,
      submittedMs: 100,
    });
    assert.equal(httpsFrames.sampled.maxGapMs, 214);
    assert.equal(httpsFrames.submitted.maxTimestampStepUs, 17000);
    assert.deepEqual(httpsFrames.firstColorChangeMs, { wheel: 66, key: 280 });
    assert.equal(httpsFrames.drawn.maxGapMs, 52);
    assert.equal(httpsFrames.sampled.gaps.length, 8);
    assert.equal(matchWheelKeyFrames({ ...sample, httpsFrames }, frames).httpsFrames, httpsFrames);
    assert.equal('httpsFrames' in matchWheelKeyFrames(sample, frames), false);
    assert.throws(
      () => matchWheelKeyFrames({ ...sample, httpsFrames }, frames.slice(0, 1)),
      /matching WebRTC presentation/,
    );
  } finally {
    if (saved === undefined) Reflect.deleteProperty(globalThis, 'window');
    else globalThis.window = saved;
  }
});

test('forwards only public timing fields for stream events and bounded canvas gap summaries', () => {
  const at = '2026-11-26T11:22:33.000Z';
  const expected = { videoRequest: 2, event: 'failed', at, reason: 'net::ERR_CONNECTION_RESET' };
  assert.deepEqual(playbackDiagnostic({ ...expected, url: 'private', headers: { private: true } }), expected);
  assert.equal(playbackDiagnostic({ ...expected, at: 'private' }), undefined);
  assert.equal('reason' in playbackDiagnostic({ ...expected, reason: 'private' })!, false);
  const video = {
    frames: 1,
    gapsOverOneSecond: 71,
    maxGapMs: 1200,
    gaps: Array(71).fill({ ms: 1100, resumedAt: at, private: true }),
    private: true,
  };
  const summary = playbackDiagnostic({ rate: 30, video });
  assert(summary?.gaps);
  assert.equal(summary.gaps.length, 64);
  assert.deepEqual(summary.gaps[0], { resumedAt: at, ms: 1100 });
  assert.equal('private' in summary, false);
});

test('rejects a stale frame, wrong marker, missing glyph or incomplete sequence', () => {
  for (const substitute of [
    { when: 1007 },
    { color: 'green' },
    { row: 0 },
    { stamp: 801 },
    { hasLetter: false },
  ]) {
    assert.throws(
      () => matchWheelKeyFrames(sample, [frames[0], { ...frames[2], ...substitute }]),
      /matching WebRTC presentation/,
    );
  }
  assert.throws(
    () => matchWheelKeyFrames({ ...sample, events: [key, wheel] }, frames),
    /Invalid wheel\/key sample/,
  );
});

test('minor anchor jitter requires identical legible indicator and every timestamp bit at both locations', () => {
  // The helper runs in each synthetic browser page, where it installs its own isolated window API.
  const saved = globalThis.window;
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: {} });
  try {
    installDesktopTimingAnchor();
    const previous = { x: 10, y: 80, scale: 1, w: 1280, h: 800 };
    const observed = { ...previous, x: 11, y: 79 };
    const probe: Point = [75, 12],
      marks = Array.from({ length: 34 }, (_, i): Point => [105 + 8 * i, 20]);
    let corrupt = false,
      desaturate = false;
    const ctx = {
      getImageData(x: number, y: number, width: number) {
        const data = new Uint8ClampedArray(4 * width);
        for (let i = 0; i < width; i++) {
          if (width === 1) data[i * 4 + 2] = desaturate && y === 11 ? 45 : 200;
          else {
            const bit = Math.floor((x + i - 102) / 8) % 2;
            data[i * 4] = corrupt && y === 19 && i === 16 ? 100 : bit * 255;
          }
        }
        return { data };
      },
    };
    const equivalent = (next: TimingAnchor) =>
      window.gaiaTimingAnchor.equivalentEvidence(ctx, previous, next, probe, marks);
    assert.equal(equivalent(observed), true);
    assert.equal(equivalent({ ...observed, y: 74 }), false);
    assert.equal(equivalent({ ...observed, scale: 1.05 }), false);
    corrupt = true;
    assert.equal(equivalent(observed), false);
    corrupt = false;
    desaturate = true;
    assert.equal(equivalent(observed), false);
  } finally {
    if (saved === undefined) Reflect.deleteProperty(globalThis, 'window');
    else globalThis.window = saved;
  }
});
