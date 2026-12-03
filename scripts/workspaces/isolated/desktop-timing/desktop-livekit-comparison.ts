import { installDesktopTimingAnchor, type TimingAnchor } from './desktop-timing-anchor.ts';
import type { ReceivedFrame, ComparisonState } from './types.ts';
import http from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const frontendRequire = createRequire(new URL('../../../../apps/frontend/package.json', import.meta.url));
const backendRequire = createRequire(new URL('../../../../packages/backend-core/package.json', import.meta.url));

// Keep LiveKit signing credentials out of the Chrome and input-driver environments.
export function browserEnvironment(environment: NodeJS.ProcessEnv) {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) =>
      /^(path|home|homedrive|homepath|userprofile|localappdata|appdata|systemroot|windir|programfiles(?:\(x86\))?|temp|tmp|tmpdir|lang|display|xdg_runtime_dir)$/i.test(
        name,
      ),
    ),
  );
}

// A separate Chrome window displays the real WebRTC element. Timing uses the
// compositor's estimate for the first frame carrying each Firefox event stamp.
interface ViewerOptions {
  chrome?: string;
  url: string;
  token: string;
  publisher: string;
  anchor: TimingAnchor;
  jitterBufferTargetMs?: number;
  wheelThenKey?: boolean;
}

export async function openComparisonViewer({
  chrome,
  url,
  token,
  publisher,
  anchor,
  jitterBufferTargetMs,
  wheelThenKey = false,
}: ViewerOptions) {
  const client = await readFile(frontendRequire.resolve('livekit-client'));
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/client.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(client);
      return;
    }
    if (req.url !== '/') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(
      '<!doctype html><meta charset="utf-8"><title>GAIA QA desktop video</title><style>*{margin:0}video{width:100vw}</style><video autoplay muted playsinline></video><script src="/client.js"></script>',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser: import('puppeteer').Browser | undefined;
  try {
    const puppeteer: typeof import('puppeteer') = backendRequire('puppeteer');
    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      env: browserEnvironment(process.env),
      defaultViewport: { width: 1280, height: 800 },
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const page = await browser.newPage();
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local QA listener address.');
    await page.goto('http://127.0.0.1:' + address.port);
    await page.evaluate(installDesktopTimingAnchor);
    await page.evaluate(
      async ({ url, token, publisher, anchor, jitterBufferTargetMs, wheelThenKey }) => {
        const room = new LivekitClient.Room({ adaptiveStream: false, dynacast: false });
        const received: ReceivedFrame[] = [];
        const stamps = new Array(5);
        const wheelKeyFrames: ReceivedFrame[] = [];
        const lastIndicator = new Map();
        const video = document.querySelector('video')!;
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 800;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const gx = (x: number) => Math.round(anchor.x + (x - 16) * anchor.scale);
        const gy = (y: number) => Math.round(anchor.y + (y - 16) * anchor.scale);
        let nextSearch = 0;
        const diag: ComparisonState = (window.desktopPair = {
          received,
          wheelKeyFrames,
          frames: 0,
          valid: false,
          room,
        });
        function frame(now: number, meta: VideoFrameCallbackMetadata) {
          if (document.visibilityState !== 'visible' || video.videoWidth !== 1280 || video.videoHeight !== 800) {
            video.requestVideoFrameCallback(frame);
            return;
          }
          ctx.drawImage(video, 0, 0);
          diag.valid = window.gaiaTimingAnchor.matches(canvas, anchor);
          if (!diag.valid && now >= nextSearch) {
            nextSearch = now + 150;
            const found = window.gaiaTimingAnchor.locate(canvas);
            if (found) {
              anchor = found;
              diag.valid = true;
            }
          }
          if (diag.valid) {
            const left = gx(524),
              top = gy(17),
              width = gx(524 + 33 * 8) - left + 1,
              height = gy(57) - top + 1;
            const pixels = ctx.getImageData(left, top, width, height).data;
            const when = performance.timeOrigin + meta.expectedDisplayTime;
            // receiveTime is the last RTP packet for this frame. Both timestamps use the viewer clock.
            const receiver = {
              received:
                meta.receiveTime !== undefined && Number.isFinite(meta.receiveTime)
                  ? performance.timeOrigin + meta.receiveTime
                  : undefined,
              composed: performance.timeOrigin + meta.presentationTime,
              processingMs:
                meta.processingDuration !== undefined && Number.isFinite(meta.processingDuration)
                  ? meta.processingDuration * 1000
                  : undefined,
              rtpTimestamp: meta.rtpTimestamp,
            };
            for (let row = 0; row < 5; row++) {
              let stamp = 0,
                valid = true;
              for (let col = 0; col < 34; col++) {
                const i = 4 * ((gy(17 + 10 * row) - top) * width + gx(524 + 8 * col) - left);
                const a = pixels[i];
                if ((a > 60 && a < 195) || (col === 0 && a > 60) || (col === 33 && a < 195)) {
                  valid = false;
                  break;
                }
                if (col > 0 && col < 33) stamp = stamp * 2 + Number(a > 128);
              }
              // A changed binary timestamp can arrive before the compressed text/indicator is legible.
              // Record the first presentation of each stamped indicator and, for the key, the letter.
              if (wheelThenKey && valid && (row === 2 || row === 3)) {
                const [r, g, b] = ctx.getImageData(gx(row === 3 ? 357 : 416), gy(37), 1, 1).data;
                let color;
                if (g > r + 55 && g > b + 50) color = 'green';
                else if (b > r + 70 && b > g + 50) color = 'blue';
                const prev = lastIndicator.get(row);
                if (color && (stamp !== prev?.stamp || color !== prev?.color || (row === 2 && !prev.hasLetter))) {
                  let hasLetter = false;
                  if (row === 2) {
                    const startX = gx(75),
                      tailX = gx(105),
                      endX = gx(190),
                      top = gy(97),
                      width = endX - startX;
                    const field = ctx.getImageData(startX, top, width, gy(119) - top).data;
                    const columns = new Set();
                    let tailInk = 0;
                    for (let i = 0; i < field.length; i += 4) {
                      if (Math.max(field[i], field[i + 1], field[i + 2]) >= 185) continue;
                      const col = (i / 4) % width;
                      if (startX + col < tailX) columns.add(col);
                      else tailInk++;
                    }
                    hasLetter = tailInk < 3 && columns.size >= 3;
                  }
                  if (stamp !== prev?.stamp || color !== prev?.color || hasLetter !== prev?.hasLetter) {
                    wheelKeyFrames.push({ row, stamp, when, color, hasLetter, receiver });
                    if (wheelKeyFrames.length > 2048) wheelKeyFrames.shift();
                    lastIndicator.set(row, { stamp, color, hasLetter });
                  }
                }
              }
              if (valid && stamps[row] !== stamp) {
                stamps[row] = stamp;
                received.push({ row, stamp, when, receiver });
                if (received.length > 2048) received.shift();
              }
            }
            diag.frames++;
          }
          video.requestVideoFrameCallback(frame);
        }
        room.on(LivekitClient.RoomEvent.TrackSubscribed, (track, publication, peer) => {
          if (
            peer.identity !== publisher ||
            track.kind !== 'video' ||
            publication.source !== LivekitClient.Track.Source.ScreenShare
          )
            return;
          const receiver = track.receiver;
          if (jitterBufferTargetMs !== undefined) {
            if (!receiver || !('jitterBufferTarget' in receiver)) {
              diag.hintError = 'This browser does not expose the WebRTC jitter buffer target.';
              return;
            }
            const hintError = 'The browser did not accept the requested WebRTC jitter buffer target.';
            try {
              receiver.jitterBufferTarget = jitterBufferTargetMs;
              if (receiver.jitterBufferTarget !== jitterBufferTargetMs) {
                diag.hintError = hintError;
                return;
              }
            } catch {
              diag.hintError = hintError;
              return;
            }
          }
          diag.track = track;
          track.attach(video);
          video.requestVideoFrameCallback(frame);
        });
        await room.connect(url, token);
      },
      { url, token, publisher, anchor, jitterBufferTargetMs, wheelThenKey },
    );
    return {
      async ready() {
        try {
          await page.waitForFunction(
            () => window.desktopPair.hintError || (window.desktopPair.valid && window.desktopPair.frames >= 4),
            { timeout: 35000 },
          );
        } catch (error) {
          const state = await page.evaluate(() => {
            const { room, frames, valid, track } = window.desktopPair;
            const video = document.querySelector('video')!;
            return {
              connected: room.state === 'connected',
              subscribed: !!track,
              frames,
              valid,
              videoWidth: video.videoWidth,
              videoHeight: video.videoHeight,
              readyState: video.readyState,
            };
          });
          throw new Error('WebRTC receiver did not present the synthetic fixture. ' + JSON.stringify(state), {
            cause: error,
          });
        }
        const error = await page.evaluate(() => window.desktopPair.hintError);
        if (error) throw new Error(error);
      },
      async report() {
        return page.evaluate(async () => {
          const { received, wheelKeyFrames, frames, track } = window.desktopPair;
          if (!track) throw new Error('No subscribed video track in the timing room.');
          const report = await track.getRTCStatsReport();
          if (!report)
            throw new Error('WebRTC receiver statistics were unavailable at the end of the timing room.');
          const stats = [...report.values()];
          const video = stats.find((s) => s.type === 'inbound-rtp' && s.kind === 'video');
          const codec = stats.find((s) => s.id === video?.codecId)?.mimeType;
          const transport = stats.find((s) => s.type === 'transport' && s.selectedCandidatePairId);
          const connection =
            stats.find((s) => s.id === transport?.selectedCandidatePairId) ??
            stats.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
          const route = stats.find((s) => s.id === connection?.localCandidateId);
          return {
            received,
            wheelKeyFrames,
            frames,
            codec,
            protocol: route?.protocol,
            candidateType: route?.candidateType,
            roundTripMs:
              connection?.currentRoundTripTime === undefined ? undefined : connection.currentRoundTripTime * 1000,
            receivedFrames: video?.framesReceived,
            decoded: video?.framesDecoded,
            dropped: video?.framesDropped,
            packetsLost: video?.packetsLost,
            freezeCount: video?.freezeCount,
            totalFreezeDurationMs:
              video?.totalFreezesDuration === undefined ? undefined : 1000 * video.totalFreezesDuration,
            jitterBufferTargetMs: track.receiver?.jitterBufferTarget ?? null,
            averageTargetMs:
              video?.jitterBufferEmittedCount && Number.isFinite(video.jitterBufferTargetDelay)
                ? (1000 * video.jitterBufferTargetDelay) / video.jitterBufferEmittedCount
                : undefined,
            jitterBufferMs: video?.jitterBufferEmittedCount
              ? (1000 * video.jitterBufferDelay) / video.jitterBufferEmittedCount
              : undefined,
          };
        });
      },
      async close() {
        try {
          await browser?.close();
        } finally {
          server.close();
        }
      },
    };
  } catch (error) {
    try {
      await browser?.close();
    } finally {
      server.close();
    }
    throw error;
  }
}
