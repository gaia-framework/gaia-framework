---
title: Ask questions about a video
---

Choose a Gemini chat model with video input, attach an MP4 with the **+** button, and ask about something visible in the clip. For example, ask what changes between the first and last seconds. You can ask follow-up questions in the same conversation. The web composer accepts up to five attachments and 18 MiB of files combined for a message containing video. The server’s configured media limit also applies.

GAIA enables agentic processing for the supported Gemini 4 chat models, Gemini 3.8 Flash, 3.6 Flash and 3.5 Flash Lite. These models can inspect different points on the timeline. The other video-capable Gemini chat models use static sampling. To create a new video, see [video generation](./gemini-omni-video.md).

Switching to a text-only model keeps the draft attachment. Choose a video-capable model or remove the attachment to send. After sending, you can switch to a text-only model and use the earlier written findings. Switch back to Gemini to ask a new question about the original clip without reattaching it. When a long chat moves past the original turn, GAIA includes video from the most recent earlier user attachment if the current chat window contains no newer clip.

## Self-hosting

API clients can check `supportsVideoInput` in the model catalog before attaching a clip. A model with `supportsAgenticVideo` can also direct how it inspects the timeline. An absent capability flag means the client should treat that capability as unavailable.

Enable the Google chat provider with `GOOGLE_LLM_PROVIDER_ENABLED=true`, configure `GOOGLE_AI_API_KEY`, and enable [attachment storage](../deployment/multi-instance.md). GAIA keeps the original video in its own media storage. Sending it to a compatible Gemini model uploads the clip to Google's Files API. Google retains uploaded files for up to 48 hours. GAIA checks access to the attachment when resolving input for the model and refreshes expired file references from the original.

Standalone servers keep a bounded in-process cache when Redis is disabled. Servers using Redis share temporary file references, including across distributed workers. Changing Google credentials or restarting a standalone process with only in-memory caching can require another upload. Google file references are specific to the provider and are excluded from saved GAIA messages.

See Google's [video understanding guide](https://ai.google.dev/gemini-api/docs/video-understanding) and [Files API guide](https://ai.google.dev/gemini-api/docs/files).
