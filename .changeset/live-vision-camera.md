---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
"@gaia-framework/voice-media-runtime": minor
---

Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.

Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.

Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.
