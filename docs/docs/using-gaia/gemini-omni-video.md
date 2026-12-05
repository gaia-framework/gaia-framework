---
title: Gemini Omni video generation
---

# Gemini Omni video generation

Generate videos from text, images or first/last frames with the Google Omni provider. Requests use GAIA’s authenticated video API, authorization and approvals, and count against the quotas on the configured Google account.

## API and tools

`google/gemini-omni-1.1-flash` is available through GAIA's existing authenticated
Videos API, SDK and `generate_video` tool. It is a video-only model, not a chat model.
The retired `gemini-omni-flash-preview` identifier is not registered.

This release implements text/image generation, subject references and first/last frames.
It does not implement video editing, extension, independent upscaling or a duration field.
The `generate_video` tool uses Gemini Omni when you omit `model` and Google video generation is enabled.
If the user attaches one saved image to the message that starts the Run, the tool uses it as the first frame when `references` is omitted. Earlier chat images are never selected automatically.
For text-only generation with Azure, specify the Azure model ID. GAIA's Azure adapter sends the prompt and video settings. For HTTP requests, set `model` explicitly
to select Omni. The built-in HTTP default still refers to the retired Veo preview.
Direct OpenAI video generation is no longer supported. Azure video generation remains separate.

To ask questions about an existing MP4, see [Ask questions about a video](./gemini-video-understanding.md).

## Configuration and discovery

To generate through Google Cloud, enable the Vertex video provider and select `vertex/gemini-omni-1.2-flash` or `vertex/veo-3.1-generate-001`. Select the project and processing location for each model before starting the backend. [Configure Google Gemini and Vertex AI](./google-vertex-ai.md#enable-individual-capabilities)

With only Vertex video enabled, the HTTP API uses an available Vertex model when you omit `model`. The chat tool `generate_video` prefers Developer API Omni when enabled, then Vertex Omni. Specify the Veo model ID in the tool call to use Veo.

Enable `ai.videos.providers.google.enabled` and configure its `apiKey` server-side.
The supplied backend configuration maps these to `GOOGLE_VIDEOS_PROVIDER_ENABLED` and
`GOOGLE_AI_API_KEY`. Missing credentials return an unavailable-provider error when Omni
is requested; catalog discovery does not prove the credential has generation access.
When Google video generation is disabled, Omni is omitted from discovery and direct requests
are rejected before provider execution, even if a shared Google chat/image key is configured.
For conversational generation also enable `VIDEO_GENERATION_TOOL_ENABLED`, then select
Video Generation / `generate_video` in tool settings or in the assistant's own tool policy.
GAIA's normal Run authorization and approval checks still apply.

`GET /api/v1/models?type=video` publishes Omni's additive `capabilities`: supported aspect
ratios, resolutions, reference roles and maximum count. Unsupported duration/edit/extension
controls are explicitly false. Existing models remain available without inventing capabilities.

## API

Send the normal GAIA authentication and, for browser-cookie clients, CSRF headers.
For example, using a GAIA bearer token in an environment variable:

```powershell
$body = @{
    prompt = 'A short continuous shot of an orange ball rolling across a white table.'
    model = 'google/gemini-omni-1.1-flash'
    aspectRatio = '16:9'
    resolution = '720p'
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$env:GAIA_API_BASE_URL/videos" `
    -Headers @{ Authorization = "Bearer $env:GAIA_TOKEN" } `
    -ContentType 'application/json' -Body $body
```

`GAIA_API_BASE_URL` includes `/api/v1`. The response remains `{ videos, media }`,
with delivery URLs in `videos` and canonical media metadata in `media`.
Native `gemini-omni-1.1-flash` is also accepted; discovery publishes the qualified ID.

Optional controls:

| Field | Values | Omni default |
| --- | --- | --- |
| `aspectRatio` | `16:9`, `9:16` | `16:9` |
| `resolution` | `360p`, `720p`, `1080p`, `4k` | `720p` |
| `references` | Up to four ordered `{ mediaId, role }` entries | None |

Reference roles are `reference`, `firstFrame` and `lastFrame`. Each endpoint role appears
at most once; `lastFrame` requires `firstFrame`. The same saved image can be both endpoints
for a loop, but an identical role/ID pair cannot be repeated. Example:

```json
{
  "prompt": "Animate a smooth transition, preserving the reference subject.",
  "model": "google/gemini-omni-1.1-flash",
  "resolution": "1080p",
  "references": [
    { "mediaId": "YOUR_SAVED_FIRST_IMAGE_ID", "role": "firstFrame" },
    { "mediaId": "YOUR_SAVED_SUBJECT_IMAGE_ID", "role": "reference" },
    { "mediaId": "YOUR_SAVED_LAST_IMAGE_ID", "role": "lastFrame" }
  ]
}
```

GAIA resolves owner-authorized original images, with a cumulative 20-MiB source limit.
Arbitrary URLs, signed delivery URLs and another user's media cannot become references.
New controls on Azure Sora, Google Veo or other providers that cannot honor them are rejected, not ignored.

## SDK and chat

Both browser and Node clients expose `client.videos`:

```typescript
const controller = new AbortController();
const result = await client.videos.generateVideo({
  prompt: 'A short shot of an orange ball rolling across a white table.',
  model: 'google/gemini-omni-1.1-flash',
  aspectRatio: '9:16',
  resolution: '360p',
}, { signal: controller.signal });
// result.media holds durable IDs; result.videos contains transient delivery URLs.
```

With `generate_video` enabled, a copyable prompt is:

> Use generate_video exactly once with google/gemini-omni-1.1-flash. Create a short continuous shot of an orange ball rolling across a white table. Use aspectRatio 16:9 and resolution 720p. Do not use another video model or retry a failed generation.

To use several images, or to select an image from an earlier message, supply saved media IDs and roles in `references`. An explicit empty list requests a text-only video even if the current message has an image.
The tool result remains `{ videos: [{ type: "video", mediaId }] }`. React reuses existing
video controls, downloads and Media Library. Completed results appear beneath the tool header
as **Generated video(s)**, outside expandable technical details. Turning off tool invocation
details does not hide the video or required approvals; empty/unfinished results have no success
heading. Renewed delivery metadata and detail toggles do not remount an
already displayed tool video; a playback failure permits one bounded URL recovery.

## Reliability and delivery

Omni uses the installed Google SDK's Interactions API with `background: false`, `store: false`,
`stream: false` and inline delivery. The live API requires `store:true` for URI delivery;
GAIA keeps provider storage disabled instead of silently changing that privacy choice.
No Google conversation ID is saved or replayed.
A request-owned worker caps error and file-metadata JSON at 8 MiB. Successful Interactions
responses allow base64 encoding up to the effective media ceiling plus 8 MiB of JSON
overhead. The effective ceiling is the lesser of `objectStorage.maxInputMediaBytes`
(25 MiB by default) and the 64 MiB hard provider cap; downloads and validation use
that same limit. This avoids imposing an unintended
roughly 6 MiB video limit when `store:false` requires inline delivery.
The overall deadline is ten minutes, including reference resolution and output validation.
File readiness polling and downloads are cancellable, with allowlisted HTTPS hosts and
validated redirects. Google credentials are never forwarded to storage hosts.

There is no Omni-specific admission table, per-user lock or global two-request ceiling. Each
request owns its cancellation and validation lifecycle. Automatic creation retries remain disabled.
An error with `uncertain: true` does not establish that Google stopped creating a video; submitting
a new request may create another billable video, so callers must not automatically replay it.

`ffprobe` must be available (`FFPROBE_PATH` optionally selects it). A bounded, cancellable executable
preflight runs before provider creation; unavailable validation returns 503 with `uncertain:false`.
GAIA verifies one nonempty MP4 video stream and plausible duration, frame rate and dimensions
before persistence.
Original MP4 bytes, including audio and watermarking, are preserved. Prompts, source images,
credentials and raw provider responses are not logged by the new generation path.

## Output limits

Accepted videos are bounded by `objectStorage.maxInputMediaBytes` (25 MiB by default),
with a hard 64 MiB provider ceiling. This same effective limit applies to inline
decoding, downloads and final validation. To retain larger outputs, explicitly
increase `BLOB_STORAGE_MAX_INPUT_MEDIA_BYTES`; the provider ceiling still applies.
Successful inline JSON is bounded by that effective video's base64 ceiling plus 8 MiB overhead;
error/file-metadata JSON remains capped at 8 MiB. Oversized outputs fail explicitly without retries.
Protocol sources: [Omni guide](https://ai.google.dev/gemini-api/docs/omni),
[stable model](https://ai.google.dev/gemini-api/docs/models/gemini-omni-flash),
[Interactions API](https://ai.google.dev/api/interactions-api),
[deprecations](https://ai.google.dev/gemini-api/docs/deprecations).
