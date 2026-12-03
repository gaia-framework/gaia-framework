# Compare WebRTC and HTTPS desktop video

This operator-run benchmark sends a synthetic Firefox desktop to a temporary LiveKit room. The ordinary GAIA viewer sends all input and checks HTTPS playback. A second Chrome instance receives VP8 over WebRTC. Both viewers match the same guest event stamp. The comparison covers hover, click, click during a hover, click after a visible highlight, typing, scrolling and Firefox double-click.

1. Start a dedicated QA GUI workspace at 1280 Ãƒâ€” 800 supporting 30 and 60 fps. Open the `scripts/workspaces/isolated/desktop-timing/desktop-input-timing.html` fixture in Firefox and authorize its synthetic contents for the chosen media service. Use a dedicated, signed-in Chrome profile for the GAIA owner. Match the workspace and the owner's conversation before granting the publisher access.
2. Build the Linux helper in this directory with `CGO_ENABLED=0 go build -trimpath -o publisher .`. The installation-specific launcher must open the existing signed guest's Unix display socket for exactly the authorized workspace and selected rate, pass it as file descriptor 3, then run the helper as an unprivileged user. Keep the socket private. Pass the room grant JSON on standard input. The publisher packetizes the existing VP8 frames for WebRTC and maps each IVF presentation timestamp to the RTP clock. Disconnecting the room stops the helper. Its maximum lifetime is five minutes.
3. Prepare a local operator module that exports `start` and `stop` using the room adapter below. The launcher owns the binding between this test and one authorized guest display. Its stop method must handle partial startup. The adapter creates a random two-participant room, generates distinct publish-only and subscribe-only grants, then removes the room on completion or failure. The QA launcher must keep the project signing secret in the operator process.
4. Set `GAIA_TIMING_URL` to the QA conversation's HTTPS URL, `GAIA_TIMING_PROFILE` to its dedicated Chrome profile and `GAIA_TIMING_CHROME` to the Chrome executable. From the repository root, run `node scripts/workspaces/isolated/desktop-timing/desktop-livekit-timing.ts /absolute/path/to/qa-adapter.ts`. The default rates are 30 and 60. Set `GAIA_TIMING_SAMPLES` for the number of trials per action and rate.

An operator module can use the following form. Provide the deployment-specific secret reader and guest launcher in the module shown as `qa-installation.ts`.

```ts
import { createQaRoomAdapter } from '/absolute/path/to/scripts/workspaces/isolated/desktop-timing/desktop-livekit-room.ts';
import { readLiveKitConnection, openAuthorizedPublisher, stopPublisher } from './qa-installation.ts';

export const { start, stop } = createQaRoomAdapter({
  ...await readLiveKitConnection(), // { url, apiKey, apiSecret }
  launchPublisher: openAuthorizedPublisher, // (rate, { URL, Token, FPS })
  stopPublisher,
});
```

For a loopback HTTPS QA origin with a private certificate authority, set `GAIA_TIMING_CA_FILE` to its CA certificate file. The driver verifies the chain and hostname, then pins the verified leaf key for that temporary timing browser process. The LiveKit viewer connects to its own media endpoint with normal certificate checks.

Leave `GAIA_TIMING_RTC_BUFFER_MS` unset for normal WebRTC playout. To compare an explicit target, set it to a whole number of milliseconds from 0 to 4000. The benchmark checks that the receiver accepted the setting. The browser can choose a different effective delay as network conditions change. Compare the measured average delay (`jitterBufferMs`), freeze count and duration, dropped frames and matched input timings across runs on the same route. A target of zero still permits buffering.

For a publisher clock comparison, the QA launcher can add `Clock: "arrival"` to its publisher configuration. The default uses the signed IVF timestamps. Arrival mode uses the publisher's monotonic clock when it finishes reading each encoded frame. Socket arrival can follow X11 capture by a variable amount. Set `ClockStats: true` to print timing counters every 128 frames, including the largest multi-tick source timestamp jump and the observed interval between those same frames. Compare the clocks at the same publisher placement, frame rate, receiver setting and workload.

For an A/B, use the same signed synthetic workspace and run `desktop-livekit-timing.ts` twice at `GAIA_TIMING_RATES=60`. Keep the receiver buffer setting and publisher location fixed. The adapter can select the clock without changing the GAIA server or the ordinary viewer.

```js
launchPublisher: (rate, config) => openAuthorizedPublisher(rate, {
  ...config,
  Clock: 'arrival', // use 'source' for the reference pass
  ClockStats: true,
}),
```

Use the arrival setting to test a bursty source clock near the encoder. An arrival clock measured farther downstream can include network queuing. For a new publisher with access to both capture time and frame sequence, carry a monotonic capture timestamp separately from dependency ordering.

Each JSON result contains the matched HTTPS and WebRTC timings in milliseconds. A missing stamp, unsigned-in owner, failed takeover or unsupported codec fails the run. The HTTPS probe observes canvas paint on an animation frame. The native video probe uses Chrome's estimated compositor display time. Both clocks run on the same viewer host. The setup also reports negotiated codec, ICE protocol, jitter buffer and packet loss. Compare paired input-to-frame times separately from the peer's network round-trip time.

To measure scrolling immediately followed by typing, set `GAIA_TIMING_WHEEL_THEN_KEY=1`. The driver sends one wheel notch followed by the letter `a` after the browser delivers the wheel event. It verifies a distinct successful receipt for each action and matches each transport's first legible guest indicator and typed letter. Each `wheelThenKey` row reports wheel onset to visible letter. Its `events` include separate browser input, WebSocket dispatch, acknowledgement and first visible times for the scroll and the letter. Both video paths use the same physical input. The browser does not wait for a guest response between those two input events.

Set `GAIA_TIMING_WHEEL_KEY_ONLY=1` alongside `GAIA_TIMING_WHEEL_THEN_KEY=1` to run only the compound scenario. The output labels the focused scope and omits ordinary gesture rows. To qualify just clicks, native double-clicks, typing and scrolls, set `GAIA_TIMING_PRIMARY_GESTURES_ONLY=1` and leave the wheel-then-key scenario disabled. This produces a separately labelled four-gesture report.

For a rollout comparison, `GAIA_TIMING_EXPECTED_WHEEL_SUCCESSOR=0` checks the serialized input path and `=1` checks the advertised `afterWheel` path and its predecessor operation ID. Set `GAIA_TIMING_SUCCESSOR_RECOVERY=1` on the candidate to interrupt one additional key acknowledgement after the guest accepts it. This extra test verifies recovery of the original key receipt with one wheel send and one key send. Its timing is excluded. `GAIA_TIMING_EVENT_TRACE=1` writes raw timing samples to stderr, including receipt and operation IDs for this synthetic workspace. A later failure still exits the trial unsuccessfully. Only an explicitly marked partial result may be reported from such an attempt.

The QA helper operates under an explicit operator grant. Shipping a deployment provider additionally requires GAIA to continuously enforce owner, session, generation and viewer demand at the publisher and to revoke active subscriptions. The HTTPS viewer remains the default.
