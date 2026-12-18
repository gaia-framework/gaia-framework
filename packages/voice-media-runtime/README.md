# GAIA voice media runtime

Optional native media engines for GAIA's Node 24 media host. Supervised and external hosting
use a separate process; explicit inline hosting shares the backend process. The package implements a provider
audio peer and a LiveKit room participant; it does not authenticate users, create conversations, run
tools or start an API server. Those responsibilities remain in GAIA application services.

App WebSockets require no LiveKit server. App WebRTC uses a self-hosted or Cloud LiveKit room
for app audio. Both transports use OpenAI WebRTC and sideband for managed GPT-Live calls.

With video enabled, managed GPT-Live 1.2 calls negotiate Opus and a send-only H.264 track
at connection time. Capture starts only when the user shares. Native H.264 input uses
Annex B access units with periodic SPS/PPS and IDR pictures. The worker packetizes
these directly, dropping dependent pictures after a gap until the next key frame.
Install FFmpeg with libx264 on the worker PATH for the fallback that encodes
individual, bounded RGBA frames from JPEG-only clients. The peer never
opens a camera or writes frames to disk. GPT-Live 1.1 and video-disabled GPT-Live 1.2
calls use the native audio peer.

From the repository root with Node 24 selected in the current shell:

```sh
yarn workspace @gaia-framework/voice-media-runtime build
yarn workspace @gaia-framework/voice-media-runtime qualify
yarn workspace @gaia-framework/backend-core build
node --expose-gc packages/voice-media-runtime/scripts/load-native.ts
```

Qualification requires non-silent decoded audio and a clean process exit. Follow [NOTICE.md](NOTICE.md)
for versions, upstream licenses, binary provenance and the required shutdown collection phase. Native
package or network qualification failures remain failures; substituting another transport is not a fix.

Application startup, three named profiles, configuration, Docker/Helm/Argo and Azure guidance live in
[Operating GPT-Live](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/using-gaia/live/live-voice-operations.md).

See [voice hosting](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/using-gaia/live/live-hosting.md) for the three hosting modes, package installation and container targets.

Operational scripts are erasable TypeScript executed by Node 24. The load probe deliberately consumes
built backend recording artifacts; its source-only imports provide type contracts without switching
execution to backend source. To check script types without executing native media:

```sh
yarn node node_modules/typescript/bin/tsc -p packages/voice-media-runtime/scripts/tsconfig.json
```

These compiler checks are not a native loopback, network, provider or physical audio qualification.
