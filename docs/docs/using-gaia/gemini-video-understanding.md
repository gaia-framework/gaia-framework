---
title: Ask questions about a video
---

Choose a Gemini chat model with video input, attach an MP4 with the **+** button, and ask about something visible in the clip. For example, ask what changes between the first and last seconds. You can ask follow-up questions in the same conversation. The expanded chat catalog allows up to 20 attachments on supported Gemini chat models. Up to 10 videos can be included in a model request. New clips take priority, followed by the most recent clips in history. Older clips that do not fit are represented by notes in that request and remain saved in the conversation.

Inline attachments share 24 MiB of encoded request space (about 18 MiB of source files). The server’s configured media limit also applies.

[Gemini Helium](../core-concepts/llms.md#gemini-helium) automatically chooses between static sampling and agentic processing for each clip on both the Gemini API and Vertex AI. Agentic processing lets a model inspect different points on the timeline.

GAIA requests agentic processing for the supported Gemini 4 chat models, Gemini 3.8 Flash, 3.6 Flash and 3.5 Flash Lite. It also requests it for Gemini 3.7 Flash on Vertex AI. The other video-capable Gemini chat models use static sampling. To create a new video, see [video generation](./gemini-omni-video.md).

Switching to a text-only model keeps the draft attachment. Choose a video-capable model or remove the attachment to send. After sending, you can switch to a text-only model and use the earlier written findings. Switch back to Gemini to ask a new question about the original clip without reattaching it. When a long chat moves past the original turn, GAIA includes video from the most recent earlier user attachment if the current chat window contains no newer clip.

## Self-hosting

For Google Cloud authentication, request limits, and private bucket staging, see [Google Gemini and Vertex AI](./google-vertex-ai.md#video-attachments).

The TypeScript SDK requests the expanded catalog automatically. Other API clients can request it from `GET /api/v1/models` with `Accept: application/vnd.gaia.model-catalog+json, application/json;q=0.9`.

- Offer video attachment when `inputModalities` contains `video`. Ignore unfamiliar names. If the list is missing, treat video input as unavailable.
- In the expanded catalog, `supportsAgenticVideo: true` means the model can direct how it inspects the timeline. A model can accept video without this capability.
- The default JSON catalog uses the original v1 input modality names (`text`, `image`, and `audio`). An older server can return this format to the updated SDK, so its existing chat models remain usable.

Enable [attachment storage](../deployment/multi-instance.md) for either Gemini route. GAIA keeps the original video there and checks access each time a model needs it.

For the **Gemini Developer API**, set `GOOGLE_LLM_PROVIDER_ENABLED=true` and configure `GOOGLE_AI_API_KEY`. GAIA uploads the clip to Google's Files API, which retains uploads for up to 48 hours. GAIA refreshes expired references from the original. For **Vertex AI**, the backend sends inline video or stages it in your configured private Cloud Storage bucket.

For Developer API uploads, standalone servers keep a bounded in-process cache when Redis is disabled. Servers using Redis share temporary file references across distributed workers. Changing Google credentials or restarting a standalone process with only in-memory caching can require another upload. Saved GAIA messages identify the original attachment by its GAIA media ID.

See Google's [video understanding guide](https://ai.google.dev/gemini-api/docs/video-understanding) and [Files API guide](https://ai.google.dev/gemini-api/docs/files).
