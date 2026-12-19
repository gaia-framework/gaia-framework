# @gaia-framework/voice-media-runtime

## 0.2.0

### Minor Changes

- 1310e1d: Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.
  
  Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.
  
  Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.

## 0.2.0-rc.0

### Minor Changes

- 1310e1d: Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.
  
  Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.
  
  Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.

## 0.1.2

### Patch Changes

- fa6e230: Report voice connection health and recovery automatically through normal logging and telemetry. Detailed request timings and provider WebRTC samples now use the existing debug log level. The separate latency diagnostics switch has been removed.

## 0.1.2-rc.0

### Patch Changes

- fa6e230: Report voice connection health and recovery automatically through normal logging and telemetry. Detailed request timings and provider WebRTC samples now use the existing debug log level. The separate latency diagnostics switch has been removed.

## 0.1.1

### Patch Changes

- Publish the standalone package for installation from the public npm registry.
