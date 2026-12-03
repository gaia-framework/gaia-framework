import type { TimingAnchor, Point } from './desktop-timing-anchor.ts';
import type { ProbeState, WheelKeyResult } from './types.ts';

interface GestureProbe {
  event: keyof DocumentEventMap;
  probe: Point;
  marks: Point[];
  anchor: TimingAnchor;
  requireStableKey: boolean;
}

// These functions are serialized into the viewer page. Keep runtime dependencies inside each function.
export async function observeGesture({ event, probe, marks, anchor, requireStableKey }: GestureProbe) {
  let canvas = document.querySelector<HTMLCanvasElement>('.desktop-screen canvas'),
    ctx = canvas!.getContext('2d')!;
  const green = () => {
    const [r, g, b] = ctx.getImageData(...probe, 1, 1).data;
    return g > r + 55 && g > b + 50;
  };
  if (!window.gaiaTimingAnchor.matches(canvas, anchor))
    throw new Error('Fixture moved during gesture setup; no measured input was sent.');
  if (requireStableKey) {
    // Establish the prior typed-key frame before sending another physical key. The
    // previous single read could sample stale color during a repaint in either codec.
    let stableSince = 0,
      samples = 0;
    let lastFrame: number | undefined, lastColor: boolean | undefined;
    const started = performance.now();
    for (;;) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now(),
        frame = window.gaiaPaintSample.frames;
      if (now - started > 5000)
        throw new Error('Could not confirm the previous typing marker; no new key was sent.');
      if (frame === lastFrame) continue;
      lastFrame = frame;
      const color = green(),
        previous = window.gaiaLastKeyMarker;
      const bits = marks.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[0]);
      const stamp = bits.slice(1, -1).reduce((value, bit) => value * 2 + Number(bit > 128), 0);
      if (previous && (color !== previous.color || stamp !== previous.stamp)) {
        stableSince = 0;
        samples = 0;
        continue;
      }
      if (!stableSince || color !== lastColor) {
        stableSince = now;
        samples = 0;
      }
      lastColor = color;
      if (++samples >= 3 && now - stableSince >= 120) break;
    }
  }
  const initial = green();
  const probeState: ProbeState = (window.gaiaProbeState = { initial, changed: false, invalidStamp: false });
  window.gaiaTiming = new Promise((resolve) => {
    document.addEventListener(
      event,
      (inputEvent) => {
        // A capture listener installed by the app can dispatch before this observer runs.
        const start = inputEvent.timeStamp;
        let released: number | undefined;
        const releases = new AbortController();
        if (event === 'pointerdown')
          document.addEventListener(
            'pointerup',
            (releaseEvent) => {
              released = releaseEvent.timeStamp;
            },
            { capture: true, signal: releases.signal },
          );
        const wall = Math.round(performance.timeOrigin + start);
        probeState.inputWall = wall;
        function check() {
          const elapsed = performance.now() - start;
          if (elapsed > 20_000) {
            releases.abort();
            resolve(null);
            return;
          }
          const current = document.querySelector<HTMLCanvasElement>('.desktop-screen canvas');
          if (!current) {
            requestAnimationFrame(check);
            return;
          }
          if (current !== canvas) {
            canvas = current;
            ctx = current.getContext('2d')!;
          }
          if (!window.gaiaTimingAnchor.matches(canvas, anchor)) {
            const found = window.gaiaTimingAnchor.locate(canvas);
            if (!found) {
              requestAnimationFrame(check);
              return;
            }
            if (!window.gaiaTimingAnchor.equivalentEvidence(ctx, anchor, found, probe, marks)) {
              releases.abort();
              resolve({
                discarded: 'guest fixture moved during input',
                previousAnchor: anchor,
                observedAnchor: found,
              });
              return;
            }
            probeState.equivalentAnchor = found;
          }
          probeState.last = green();
          if (probeState.last !== initial) {
            probeState.changed = true;
            let stages;
            if (marks.length) {
              const bits = marks.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[0]);
              if (bits[0] > 60 || bits[bits.length - 1] < 195 || bits.some((b) => b > 60 && b < 195)) {
                probeState.invalidStamp = true;
                // A partial repaint or a keyframe after a reconnect can change the color
                // marker before the timing row is legible. Require a genuine stamped frame.
                requestAnimationFrame(check);
                return;
              }
              const guestWall = bits.slice(1, -1).reduce((v, b) => v * 2 + Number(b > 128), 0);
              const guestEvent = window.gaiaTimingAnchor.stampDelta(guestWall, wall);
              const frame = window.gaiaPaintSample.decoded;
              probeState.guestOffset = guestEvent;
              probeState.decoded =
                frame?.provider === 'livekit' ? Number.isFinite(frame.drawn) : Number.isFinite(frame?.submitted);
              // A reconnect can briefly repaint an old indicator. Use only a changed frame
              // whose embedded guest time fits this input and the measured clock skew.
              if (!frame || !probeState.decoded || guestEvent < -60 || guestEvent > elapsed + 60) {
                requestAnimationFrame(check);
                return;
              }
              if (requireStableKey) window.gaiaLastKeyMarker = { color: probeState.last, stamp: guestWall };
              stages = {
                ...(probeState.equivalentAnchor && { equivalentAnchor: probeState.equivalentAnchor }),
                guestEvent,
                ...(frame.provider === 'livekit'
                  ? { provider: 'livekit' }
                  : {
                      frameTimestampUs: frame.timestampUs,
                      encodedBytes: frame.encodedBytes,
                      decodeSubmit: Math.round(frame.submitted - start),
                    }),
                draw: Math.round(frame.drawn - start),
              };
            }
            releases.abort();
            resolve({
              start,
              wall,
              released,
              ms: Math.round(elapsed),
              releaseMs: released === undefined ? undefined : Math.round(start + elapsed - released),
              stages,
            });
          } else requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
      },
      { capture: true, once: true },
    );
  });
}

interface WheelKeyGeometry {
  anchor: TimingAnchor;
  wheel: Point;
  key: Point;
  fieldStart: Point;
  fieldTail: Point;
  fieldEnd: Point;
  stamps: Point[][];
}

export function observeWheelAndKey({ g, setup }: { g: WheelKeyGeometry; setup: number }) {
  const context = document
    .querySelector<HTMLCanvasElement>('.desktop-screen.is-controlled canvas')
    ?.getContext('2d');
  if (
    !context ||
    window.gaiaInputStarts.slice(setup).filter((x) => x.action === 'gui_keypress' && x.success).length !== 2
  )
    return;
  const ctx = context;
  if (!window.gaiaTimingAnchor.matches(ctx.canvas, g.anchor)) {
    if (window.gaiaTimingAnchor.locate(ctx.canvas))
      throw new Error('Guest fixture moved during wheel/key setup; no measured wheel or letter was sent.');
    return;
  }
  function color(point: Point) {
    const [r, green, b] = ctx.getImageData(...point, 1, 1).data;
    if (green > r + 55 && green > b + 50) return 'green';
    if (b > r + 70 && b > green + 50) return 'blue';
  }
  function ink(from: Point, endX: number, columnsOnly = false) {
    const width = endX - from[0];
    const data = ctx.getImageData(...from, width, g.fieldEnd[1] - from[1]).data;
    const columns = columnsOnly ? new Set() : undefined;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.max(data[i], data[i + 1], data[i + 2]) >= 185) continue;
      count++;
      columns?.add((i / 4) % width);
    }

    return columns?.size ?? count;
  }
  function stamp(row: Point[]) {
    const [x, y] = row[0];
    const pixels = ctx.getImageData(x, y, row[row.length - 1][0] - x + 1, 1).data;
    const bits = row.map(([px]) => pixels[(px - x) * 4]);
    if (bits[0] > 60 || bits[bits.length - 1] < 195 || bits.some((b) => b > 60 && b < 195)) return;
    return bits.slice(1, -1).reduce((n, b) => n * 2 + Number(b >= 195), 0);
  }
  const keyColor = color(g.key),
    wheelColor = color(g.wheel);
  const [keyStampAtStart, wheelStampAtStart] = g.stamps.map(stamp);
  if (
    !keyColor ||
    !wheelColor ||
    keyStampAtStart === undefined ||
    wheelStampAtStart === undefined ||
    ink(g.fieldTail, g.fieldEnd[0]) < 10
  )
    return;
  const beforeKey = keyStampAtStart,
    beforeWheel = wheelStampAtStart;
  const direction = wheelColor === 'blue' ? 1 : -1;
  window.gaiaWheelKeyActive = direction;
  const sent = window.gaiaInputStarts.length,
    pointerSamples = window.gaiaPointerSamples.length;
  let wheelStart: number | undefined,
    keyStart: number | undefined,
    wheelFrame: number | undefined,
    keyFrame: number | undefined,
    wheelStamp: number | undefined,
    keyStamp: number | undefined;
  const listeners = new AbortController();
  const options = { capture: true, once: true, signal: listeners.signal };
  window.gaiaWheelBegin = new Promise((resolve) =>
    document.addEventListener(
      'wheel',
      (e) => {
        wheelStart = e.timeStamp;
        if (window.gaiaCreateFrameChronology) {
          window.gaiaCompoundFrames = window.gaiaCreateFrameChronology(
            wheelStart,
            window.gaiaPaintSample.previous,
          );
        }
        resolve();
      },
      options,
    ),
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'a') keyStart = e.timeStamp;
    },
    options,
  );
  window.gaiaWheelKeyResult = new Promise((resolve) => {
    const finish = (value: WheelKeyResult) => {
      listeners.abort();
      if (window.gaiaCompoundFrames) {
        value.httpsFrames = window.gaiaCompoundFrames.report();
        delete window.gaiaCompoundFrames;
      }
      resolve(value);
    };
    const deadline = performance.now() + 12000;
    function check() {
      const now = performance.now();
      if (now >= deadline || !ctx.canvas.isConnected)
        return finish({ error: 'Missing changed fixture pixels or viewer reconnected' });
      if (wheelStart !== undefined) {
        const chronology = window.gaiaCompoundFrames;
        chronology?.sample(now);
        if (!window.gaiaTimingAnchor.matches(ctx.canvas, g.anchor)) {
          chronology?.missAnchor();
          const found = window.gaiaTimingAnchor.locate(ctx.canvas);
          if (found)
            return finish({
              discarded: 'guest fixture moved during input',
              previousAnchor: g.anchor,
              observedAnchor: found,
            });
          requestAnimationFrame(check);
          return;
        }
        const wc = color(g.wheel),
          kc = color(g.key);
        if (chronology) {
          if (wc && wc !== wheelColor) chronology.colorChange('wheel', now);
          if (keyStart !== undefined && kc && kc !== keyColor) chronology.colorChange('key', now);
        }
        if (wheelFrame === undefined && wc && wc !== wheelColor) {
          const current = stamp(g.stamps[1]);
          if (current !== undefined && window.gaiaTimingAnchor.stampDelta(current, beforeWheel) > 0) {
            wheelFrame = now;
            wheelStamp = current;
            chronology?.match('wheel', now);
          }
        }
        if (
          keyStart !== undefined &&
          keyFrame === undefined &&
          kc &&
          kc !== keyColor &&
          ink(g.fieldTail, g.fieldEnd[0]) < 3 &&
          ink(g.fieldStart, g.fieldTail[0], true) >= 3
        ) {
          const current = stamp(g.stamps[0]);
          if (current !== undefined && window.gaiaTimingAnchor.stampDelta(current, beforeKey) > 0) {
            keyFrame = now;
            keyStamp = current;
            chronology?.match('key', now);
          }
        }
        if (
          wheelFrame !== undefined &&
          keyFrame !== undefined &&
          keyStart !== undefined &&
          wheelStamp !== undefined &&
          keyStamp !== undefined
        ) {
          if (keyStart < wheelStart) return finish({ error: 'Chrome delivered the key before the wheel' });
          // Firefox can deliver its scroll notification on a later repaint than its input event.
          const guestScrollToInputMs = window.gaiaTimingAnchor.stampDelta(keyStamp, wheelStamp);
          return finish({
            sent,
            pointerSamples,
            wheelStart,
            keyStart,
            wheelFrame,
            keyFrame,
            guestScrollToInputMs,
            origin: performance.timeOrigin,
            wheelStamp,
            keyStamp,
            wheelColor: wc,
            keyColor: kc,
          });
        }
      }
      requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  });
  return direction;
}
