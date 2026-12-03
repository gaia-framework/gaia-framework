import type { ReceivedFrame, WheelKeySample, NativeSample, QaRoomAdapter } from './types.ts';
import { playbackDiagnostic } from './desktop-timing-frames.ts';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserEnvironment, openComparisonViewer } from './desktop-livekit-comparison.ts';

const stampRow: Record<string, number> = {
  hover: 0,
  click: 1,
  queuedClick: 1,
  warmClick: 1,
  type: 2,
  wheel: 3,
  doubleClick: 4,
};

export function matchDesktopFrames(samples: NativeSample[], received: ReceivedFrame[]) {
  return samples.map((sample) => {
    const stamp = (sample.eventWall + sample.guestEvent) >>> 0;
    const valid =
      Number.isFinite(sample.eventWall) &&
      Number.isFinite(sample.guestEvent) &&
      Object.hasOwn(stampRow, sample.kind);
    const frame = !valid
      ? undefined
      : received.find(
          (f) =>
            f.row === stampRow[sample.kind] &&
            f.stamp === stamp &&
            Number.isFinite(f.when) &&
            f.when >= sample.eventWall,
        );
    const rtc = frame ? Math.round(frame.when - sample.eventWall) : null;
    const pressDuration = sample.releaseToFrameMs === undefined ? undefined : sample.ms - sample.releaseToFrameMs;
    return {
      kind: sample.kind,
      https: sample.ms,
      rtc,
      guestEvent: sample.guestEvent,
      ...(frame?.receiver && { rtcReceiver: frame.receiver }),
      releaseHttps: sample.releaseToFrameMs,
      releaseRtc: rtc === null || pressDuration === undefined ? undefined : rtc - pressDuration,
    };
  });
}

// Match each stage to the first presentation of its own timestamp, indicator and visible effect.
// Browser event times and expected presentation times are on the same workstation clock.
export function matchWheelKeyFrames(sample: WheelKeySample, frames: ReceivedFrame[]) {
  const wheel = sample.events?.[0],
    key = sample.events?.[1];
  if (wheel?.kind !== 'wheel' || key?.kind !== 'type' || sample.events.length !== 2)
    throw new Error('Invalid wheel/key sample.');
  const paired = sample.events.map((event) => {
    if (
      !Number.isFinite(event.eventWall) ||
      !Number.isFinite(event.httpsFrameWall) ||
      !Number.isInteger(event.guestStamp)
    ) {
      throw new Error('Missing browser input time, HTTPS frame time or guest event stamp.');
    }
    const matched = frames.find(
      (frame) =>
        frame.row === stampRow[event.kind] &&
        frame.stamp === event.guestStamp &&
        frame.color === event.color &&
        (event.kind !== 'type' || frame.hasLetter) &&
        Number.isFinite(frame.when) &&
        frame.when >= event.eventWall,
    );
    if (!matched) throw new Error('Missing a matching WebRTC presentation for compound ' + event.kind + '.');
    return {
      ...event,
      rtcFrameWall: matched.when,
      ...(matched.receiver && { rtcReceiver: matched.receiver }),
      https: Math.round(event.httpsFrameWall - event.eventWall),
      rtc: Math.round(matched.when - event.eventWall),
    };
  });
  return {
    kind: 'wheelThenKey',
    https: sample.ms,
    rtc: Math.round(paired[1].rtcFrameWall - paired[0].eventWall),
    events: paired,
    ...(sample.httpsFrames && { httpsFrames: sample.httpsFrames }),
    guestScrollToInputMs: sample.guestScrollToInputMs,
    browserGestureGapMs: sample.browserGestureGapMs,
  };
}

// The operator owns the room and the short-lived guest publisher. Start them only after the
// ordinary Marin viewer has authenticated takeover and found the synthetic fixture.
export async function compareDesktopMedia(
  rate: number,
  { start, stop }: QaRoomAdapter,
  environment = process.env,
) {
  const count = Number(environment.GAIA_TIMING_SAMPLES || 10);
  if (![30, 60].includes(rate) || !Number.isInteger(count) || count < 2 || count > 50) {
    throw new Error('Select 30 or 60 fps and between 2 and 50 trials per gesture.');
  }
  const bufferSetting = environment.GAIA_TIMING_RTC_BUFFER_MS;
  const jitterBufferTargetMs = bufferSetting === undefined ? undefined : Number(bufferSetting);
  if (
    bufferSetting !== undefined &&
    (!/^\d+$/.test(bufferSetting) || !Number.isInteger(jitterBufferTargetMs) || (jitterBufferTargetMs ?? 0) > 4000)
  ) {
    throw new Error('Choose a WebRTC jitter buffer target between 0 and 4000 ms, or leave it unset.');
  }
  const driver = fork(fileURLToPath(new URL('./desktop-input-timing.ts', import.meta.url)), [], {
    silent: true,
    env: {
      ...browserEnvironment(environment),
      ...Object.fromEntries(Object.entries(environment).filter(([key]) => key.startsWith('GAIA_TIMING_'))),
      GAIA_TIMING_RATES: String(rate),
      GAIA_TIMING_ORDERED_POINTER: '1',
      GAIA_TIMING_HOVER_GESTURE: '1',
      GAIA_TIMING_HOVER_CLICK: '1',
      GAIA_TIMING_TRACE: '1',
      GAIA_TIMING_CHANNEL: 'socket',
      GAIA_TIMING_DOUBLE_CLICK: '1',
      GAIA_TIMING_PAIRED_MEDIA: '1',
    },
  });
  const samples: NativeSample[] = [];
  const compoundSamples: WheelKeySample[] = [];
  let diagnostic: string | undefined;
  let missingFrame: Record<string, unknown> | undefined;
  let viewer: Awaited<ReturnType<typeof openComparisonViewer>> | undefined;
  let admitted = false;
  const end = once(driver, 'exit');
  const earlyExit = end.then(() => {
    throw new Error(diagnostic || 'Marin input driver ended before the viewer was ready.');
  });
  earlyExit.catch(() => {});
  createInterface({ input: driver.stdout! }).on('line', (line) => {
    try {
      const sample = JSON.parse(line);
      if (environment.GAIA_TIMING_FRAME_TRACE === '1') {
        const diagnostic = playbackDiagnostic(sample);
        if (diagnostic) console.error(JSON.stringify({ httpsPlayback: diagnostic }));
      }
      if (sample.recovery && sample.originalReceipt === true && environment.GAIA_TIMING_EVENT_TRACE === '1') {
        console.error(
          JSON.stringify({
            recovery: sample.recovery,
            originalReceipt: true,
            sends: sample.sends,
            wheelSends: sample.wheelSends,
            keySends: sample.keySends,
            rebound: sample.rebound,
          }),
        );
      }
      if (Object.hasOwn(stampRow, sample.kind) && Number.isFinite(sample.ms)) samples.push(sample);
      if (sample.kind === 'wheelThenKey' && Number.isFinite(sample.ms)) compoundSamples.push(sample);
      // Preserve each observed event even when a later gesture or lost-ack check fails.
      // Output is limited to the synthetic fixture's numeric event observations and receipt IDs.
      if (
        environment.GAIA_TIMING_EVENT_TRACE === '1' &&
        Number.isFinite(sample.ms) &&
        (Object.hasOwn(stampRow, sample.kind) || sample.kind === 'wheelThenKey')
      ) {
        console.error(JSON.stringify({ publicQaInput: sample }));
      }
    } catch {
      /* The driver also prints ordinary diagnostics. */
    }
  });
  createInterface({ input: driver.stderr! }).on('line', (line) => {
    if (/^(Error|TimeoutError|ProtocolError):/.test(line)) diagnostic = line.slice(0, 240);
    if (environment.GAIA_TIMING_EVENT_TRACE === '1' && line.startsWith('{') && line.includes('"discarded"')) {
      try {
        const { rate, kind, discarded, previousAnchor, observedAnchor } = JSON.parse(line);
        console.error(JSON.stringify({ rate, kind, discarded, previousAnchor, observedAnchor }));
      } catch {
        /* A terminated driver can leave a partial line. */
      }
    }
    if (line.startsWith('{"missingFrame":')) {
      try {
        const {
          missingFrame: action,
          rate,
          frameAgeMs,
          controlled,
          markerShift,
          surfaceShift,
          probe,
          lastInputs,
        } = JSON.parse(line);
        missingFrame = { action, rate, frameAgeMs, controlled, markerShift, surfaceShift, probe, lastInputs };
      } catch {
        /* A terminated driver can leave a partial diagnostic. */
      }
    }
  });
  try {
    const [message] = await Promise.race([once(driver, 'message'), earlyExit]);
    if (
      message.type !== 'fixture-ready' ||
      message.rate !== rate ||
      message.anchor?.w !== 1280 ||
      message.anchor?.h !== 800
    )
      throw new Error('Unexpected timing fixture.');
    admitted = true;
    const options = await start(rate);
    viewer = await openComparisonViewer({
      ...options,
      anchor: message.anchor,
      chrome: environment.GAIA_TIMING_CHROME,
      jitterBufferTargetMs,
      wheelThenKey: environment.GAIA_TIMING_WHEEL_THEN_KEY === '1',
    });
    await Promise.race([viewer.ready(), earlyExit]);
    driver.send({ type: 'viewer-ready', rate });
    const [code] = await end;
    if (code !== 0) {
      if (environment.GAIA_TIMING_EVENT_TRACE === '1' && compoundSamples.length) {
        try {
          const { wheelKeyFrames } = await viewer.report();
          const matched = compoundSamples.map((sample) => matchWheelKeyFrames(sample, wheelKeyFrames));
          console.error(JSON.stringify({ incompleteTrial: true, rate, wheelThenKey: matched }));
        } catch {
          /* Keep the original failure and raw HTTPS observations. */
        }
      }
      const context = missingFrame ? ' ' + JSON.stringify(missingFrame) : '';
      throw new Error(
        (diagnostic || 'Marin input driver failed.') + context + ' Completed samples: ' + samples.length,
      );
    }
    const { received, wheelKeyFrames, ...stats } = await viewer.report();
    if (stats.codec?.toLowerCase() !== 'video/vp8' || !stats.decoded) {
      throw new Error('No decoded VP8 track in Chrome.');
    }
    const rows = matchDesktopFrames(samples, received);
    const compoundOnly = environment.GAIA_TIMING_WHEEL_KEY_ONLY === '1';
    const primaryOnly = environment.GAIA_TIMING_PRIMARY_GESTURES_ONLY === '1';
    const kinds = primaryOnly ? ['click', 'doubleClick', 'type', 'wheel'] : Object.keys(stampRow);
    const complete = compoundOnly
      ? rows.length === 0 && compoundSamples.length === count
      : rows.length === kinds.length * count &&
        kinds.every((kind) => rows.filter((row) => row.kind === kind).length === count);
    if (!complete || rows.some((row) => row.rtc === null || row.rtc < 0)) {
      throw new Error('Missing a corresponding stamped Firefox frame.');
    }
    if (environment.GAIA_TIMING_WHEEL_THEN_KEY === '1') {
      if (compoundSamples.length !== count) throw new Error('Incomplete wheel-then-key comparison.');
      return {
        rate,
        stats,
        rows,
        ...(compoundOnly && { scope: 'wheel-then-key-only' }),
        wheelThenKey: compoundSamples.map((sample) => matchWheelKeyFrames(sample, wheelKeyFrames)),
      };
    }
    return { rate, stats, rows, ...(primaryOnly && { scope: 'four-native-gestures' }) };
  } finally {
    try {
      if (admitted) await stop();
    } finally {
      try {
        await viewer?.close();
      } finally {
        if (driver.exitCode === null && driver.signalCode === null) {
          if (driver.connected) driver.send({ type: 'abort' });
          await Promise.race([
            end,
            new Promise((resolve) => {
              const timer = setTimeout(resolve, 12000);
              timer.unref();
            }),
          ]);
          if (driver.exitCode === null && driver.signalCode === null) driver.kill();
        }
      }
    }
  }
}

// An operator-supplied QA adapter supplies start(rate) and stop(). Keep its signing
// credentials in the adapter process or its secret store, outside the viewer and guest.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.argv[2]) throw new Error('Provide the path to the QA room adapter module.');
  const adapter = await import(pathToFileURL(process.argv[2]).href);
  for (const rate of (process.env.GAIA_TIMING_RATES || '30,60').split(',').map(Number)) {
    if (![30, 60].includes(rate)) throw new Error('Choose 30 or 60 for the desktop comparison.');
    console.log(JSON.stringify(await compareDesktopMedia(rate, adapter)));
  }
}
