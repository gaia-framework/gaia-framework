---
title: Meta models
---

# Meta models

GAIA supports the following **Standard** Meta models.

| GAIA model ID | Capability | Upstream endpoint |
| --- | --- | --- |
| `meta/muse-spark-1.3` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-wonder-1.0` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-ember-1.1` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-ember-1.0` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-image-1.0` | Image generation; separately enabled byte-based editing | `/v1/images/generations`, `/v1/images/edits` |
| `meta/muse-image-2.0` | Image generation and multi-image editing | `/v1/images/generations`, `/v1/images/edits` |
| `meta/muse-video-2.0` | Video generation, editing and continuation with sound | `/v1/videos` |
| `meta/muse-voice-transcribe-1.0` | File and live speech-to-text | `/v1/asr/transcribe`, `wss://api.meta.ai/v1/asr/realtime` |

These IDs refer to the Standard models. Your Meta account must have access to the relevant capability. See [Meta’s model catalog](https://dev.meta.ai/docs/models).

## Configuration

Provide `META_API_KEY` securely. The following switches share the key. Enable just the services you need.

```dotenv
META_LLM_PROVIDER_ENABLED=true
META_IMAGES_PROVIDER_ENABLED=true
META_VIDEOS_PROVIDER_ENABLED=true
META_SPEECH_PROVIDER_ENABLED=true
```

Their typed configuration paths are `ai.llm.providers.meta`, `ai.images.providers.meta`,
`ai.videos.providers.meta` and `ai.speech.providers.meta`. Each accepts `enabled` and `apiKey`.
Images and videos also accept `apiUrl` (`META_API_URL`, default `https://api.meta.ai/v1`).
Use only a trusted HTTPS endpoint. Use ignored `config.local.yaml` for local
overrides, or the existing environment-variable configuration mechanism. Do not commit keys.

Chat and images use the existing OpenAI SDK. Video uses Meta’s JSON API directly.

## Muse Wonder, Muse Spark, and Muse Ember

Select a Meta model in chat or set its full GAIA model ID on an authenticated Run. Muse Wonder,
Muse Spark, and both Muse Ember versions share the stateless Responses path and a
1,048,576-token context window. Select `meta/muse-ember-1.1` for new Ember workloads such as
routing, classification, and tool calls. Both Ember versions support up to 524,288 output tokens.
GAIA accepts text and image input for these models. [Meta’s Muse Ember guide](https://dev.meta.ai/docs/muse-ember)

The existing LLM `json_object` structured-output contract is supported. There is no new Run field
or schema editor for structured outputs in this change.

The shared Responses pipeline handles streamed text, commentary, visible reasoning summaries,
function calls, results, completion and failures. Reasoning efforts are `minimal`, `low`, `medium`,
`high`, `xhigh`, and `max`. Unset means model default; `none` is rejected. Temperature is 0–2, top-p
is 0–1, frequency/presence penalties are −2–2, and the maximum-output-token setting must be at least
16 and no larger than the selected model's output limit. Ember's limit is 524,288 tokens; Spark and
Wonder must stay inside the 1,048,576-token context window. Unsupported OpenAI request fields and
hosted tools are omitted/rejected by the Meta policy.

Every request, including tool/approval continuations, sets `store: false`, requests
`reasoning.encrypted_content`, and requests a detailed reasoning summary. GAIA does not use
`previous_response_id` or background processing. Summaries are shown only when Meta emits them;
encrypted reasoning is opaque replay material, never visible reasoning text or diagnostic output.
Meta clients explicitly disable raw SDK logging, including environment-enabled debug logging;
GAIA retains sanitized lifecycle/failure diagnostics.

Function tools use GAIA authorization, argument validation, bounded loops and approval checkpoints.
Names must fit Meta's function-name rules (at most one dot); parameter schemas must be objects.
GAIA sends `tool_choice: auto` and non-strict function schemas, then validates arguments before
execution. Existing MCP functions go through the same boundary. Meta's hosted web/tool search and
image-generation internal tools are not imported as GAIA function executions.

Stateless tool loops retain upstream item order, commentary phases, encrypted reasoning and paired
call/results. Durable approvals use the existing encrypted server-side continuation checkpoint.
Ordinary conversation history remains GAIA messages. Actual upstream model identity and an explicit
completed response are checked; truncated/incomplete streams are failures, not successful answers.
Muse Wonder is an upstream preview. GAIA exposes only its Standard Model API variant;
Muse Wonder Full is a Muse Code subscription feature, not selected by `max` reasoning.
No Wonder Contributor variant or additional media modalities are enabled.
See [Wonder availability](https://dev.meta.ai/docs/models#muse-wonder-availability),
[Responses](https://dev.meta.ai/docs/protocols/responses),
[reasoning](https://dev.meta.ai/docs/reasoning), and [tool calling](https://dev.meta.ai/docs/tool-calling).

## Using references in the Media Library

Choose a saved item or upload a reference in the composer. Select its tag to insert the
reference into your prompt. For example, “Use the voice from `@Audio1` for the narrator.”

| Create image with a saved poster | Create video with a sound clip |
| --- | --- |
| ![Muse Image 2 with a saved poster and its Image1 tag](./images/muse-image-reference.png) | ![Muse Video 2 with a WAV reference and its Audio1 tag](./images/muse-video-reference.png) |

## Muse Image

Choose **Media Library → Create image → Muse Image 2**. Describe a new picture or
add ordered PNG, JPEG or WebP references to edit or combine. Insert tags from the reference list.
For example, “Use the boat from `@Image1` and the sky from `@Image2`. Make the boat bright yellow.”
Each edit saves a new image and leaves the originals available.

- `meta/muse-image-2.0` supports PNG (GAIA default), JPEG or WebP. Choose `auto`, a preset,
  or exact dimensions such as `1280x720`. The aspect ratio can range from 1:4 to 4:1.
  Each side rounds up to a multiple of 16 **for the pixel budget** of 262,144–4,608,000 pixels.
- `meta/muse-image-1.0` keeps its previous PNG workflow. Its sizes select an aspect ratio.
  Describe the inputs in words. Indexed image tags are specific to Muse Image 2.
- Generate 1–10 images. [Editing](image-editing.md) defaults to four inputs and four outputs.
  To allow up to ten of each on Muse Image 2, set `IMAGE_EDITING_MAX_INPUT_IMAGES=10`
  and `IMAGE_EDITING_MAX_OUTPUT_IMAGES=10`. Per-model, byte and chat attachment limits still apply.
  Muse does not expose painted masks, layers or a dedicated upscale operation.

For chat, enable `IMAGE_GENERATION_TOOL_ENABLED`, `IMAGE_EDITING_ENABLED` and
`IMAGE_EDITING_TOOL_ENABLED`, then select `generate_image` and `edit_image` in **Settings → Tools**.
Use **Use for edit** on a result, describe the change and approve the edit.
The same operations are available through `POST /api/v1/images` and `POST /api/v1/images/edits`.
Pass the model explicitly to override the deployment default. Edits require an idempotency key.
GAIA validates and saves the returned bytes. See [Meta’s image guide](https://dev.meta.ai/docs/muse-image).

## Muse Video 2

Enable `META_VIDEOS_PROVIDER_ENABLED`. In **Media Library → Create video**, choose
**Meta → Muse Video 2**. Start with text, select saved references, or upload images, MP4 video
or audio (WAV, MP3, Ogg, M4A or WebM). Uploads are saved to the library. For a chat model that
supports tools, enable `VIDEO_GENERATION_TOOL_ENABLED` and select `generate_video`
and `get_video_models` in **Settings → Tools**.

| Task | How to guide the model |
| --- | --- |
| Generate | Describe a shot. For an opening composition, ask to start on `@Image1`. |
| Edit | Add a clip and describe what to change in `@Video1`. Choose the output length and aspect ratio. Select **Keep original audio** for a clip with sound. |
| Extend | The first video becomes “the previous video”. Additional clips start at `@Video1`. The result contains only the new footage. |
| Match voice | Add an authorized voice sample as `@Audio1`, choose **Match voice** and provide dialogue. Voice similarity can vary. |
| Copy soundtrack | Use the first audio clip for the soundtrack of a new video or edit. Extensions always generate new sound. |

`POST /api/v1/videos` and `generate_video` share these options. Replace the example IDs
with your own saved media IDs.

```json
{
  "model": "meta/muse-video-2.0",
  "prompt": "Restyle @Video1 in the colors of @Image1. Keep the camera still.",
  "operation": "edit",
  "references": [
    { "role": "reference", "mediaId": "saved-clip" },
    { "role": "reference", "mediaId": "saved-poster" },
    { "role": "reference", "mediaId": "saved-music" }
  ],
  "audioReferenceMode": "soundtrack",
  "duration": 6,
  "aspectRatio": "16:9"
}
```

- Use `generate`, `edit` or `extend`. Tags are case-sensitive and numbered independently by type.
  `audioReferenceMode` accepts `reference`, `voice` or `soundtrack` with a separate audio clip.
  To keep an edited video's own audio, omit that option and end the prompt with
  “Keep @Video1's original audio unchanged.”
- The **chat tool** also accepts `attached:image:1`, `attached:video:1` and `attached:audio:1`
  as media IDs for complete attachments on the current message. The chat model must accept
  the attachment type. Omitting references includes current images only. Send `[]` to use none.
  A selected time range does not authorize sending the complete recording.
- Each render produces one 720p video with sound, 4–30 seconds (default 10).
  Choose 16:9, 9:16, 4:3, 3:4, 1:1 or 21:9. Omit `audio` and frame roles.
- Use up to 20 images, five audio clips and five videos, plus a previous clip for extensions.
  Each video must be at least four seconds. All video inputs together must fit 30 seconds.
  GAIA caps combined references at 128 MiB before and after preparation. Deployment upload limits
  also apply. Install FFmpeg and ffprobe for clip inspection and conversion to 24 fps.
- GAIA checks access and sends the referenced bytes to Meta. It polls the job and saves the MP4
  in GAIA storage. A failed or interrupted submission is never automatically submitted again.
  [Meta’s video guide](https://dev.meta.ai/docs/muse-video) describes a 30-day retention period
  for completed videos on its service.

## Muse Voice Transcribe

Open **Speech → Transcription**, choose Meta for files or the Meta model for Live. This is a
transcription adapter, not a conversational voice-call provider. Audio/text remain page-local; use
Copy or TXT/JSON download before leaving. No Media, conversations or Runs are created by transcription.

Capabilities expose keywords, language hints, speaker labels and **turn-level** timestamps. These can
be combined for Meta. Google's keyword/annotation exclusions still apply only to Google. Meta has
no free-form context, Smart/Verbatim, word timestamps, OpenAI delay or per-turn Commit control.

GAIA accepts up to 100 keywords (100 characters each) and ten language hints. These are explicit
GAIA limits, not claimed Meta maxima. Use a focused vocabulary. Supported codes, mapped to Meta's
language names, are `ar, bn, nl, en, fr, de, he, hi, id, it, ja, kn, ko, ms, zh, mr, pl, pt, es, tl,
ta, te, th, tr, vi`. Consult authenticated capabilities instead of assuming locale variants are accepted.

### Files

Both upload routes remain supported: `/api/v1/audio/speech/stt/recognize` and
`/api/v1/speech/stt/recognize`. The default response is still `{ "text": "..." }`. Request
`diarization` and/or `timestamps` for optional provider-neutral `segments`:

```json
{ "text": "Hello.", "segments": [
  { "id": "meta-turn-0", "text": "Hello.", "speaker": "A", "startSeconds": 0.1, "endSeconds": 1.2 }
] }
```

Supported recordings (WAV, MP3, M4A/MP4, WebM, Ogg, FLAC, AAC, AIFF, Opus) are automatically decoded
to finite-header mono 24 kHz PCM16 WAV, including browser recordings. FFmpeg receives only an input
pipe, never a filename/URL or shell command assembled from upload metadata. Decode concurrency is
two, runtime is 30 seconds, single allocations are capped, output is bounded to ten minutes of PCM,
and cancellation terminates the decoder. This path creates no temporary files.

Three independent limits apply: GAIA's 25 MiB original upload ceiling (or a smaller configured limit),
Meta's ten-minute file duration limit, and its 32 MB multipart-request ceiling. GAIA's bounded request
timeout still applies. MIME/extension alone does not establish valid audio; FFmpeg must decode it.

File SSE has been verified and is advertised. Meta's cumulative hypotheses become
`transcript.snapshot` events: **replace** the current result; do not append them as deltas. A
`transcript.completed` result follows only after normal EOF, processed-audio evidence and all opened
turns are final. SDKs retain snapshots and segment annotations; JSON downloads preserve annotations.
See [file API](https://dev.meta.ai/docs/api-reference/voice/transcribe).

### Live

The relay is browser → GAIA → Meta → GAIA → browser. GAIA retains its mono 24 kHz PCM16 contract,
waits for Meta's acknowledgment, and sends ordered, real-time-paced binary audio including silence.
Credentials appear only in the initial upstream handshake with `zdrOverride: true`. They never go
to the browser. Backlog/pacing limits are stricter than Meta's five-second ingress threshold.

Automatic endpointing is the default; speaker labels select diarization. Partial hypotheses replace
the latest open turn; final segments are keyed/ordered by turn identity, including overlapping turns.
Stop sends `endStream` once after queued audio and waits for consistent final results plus normal
upstream closure. Abnormal closure, unfinished turns and drain timeouts remain failures. Cancel
closes promptly and reports incomplete output. There is no silent reconnect/replay or emulated Commit.

Default limits remain 15-minute session, two-minute input idle and 30-second finalization, subject to
configuration and stricter upstream termination. Exact all-zero PCM is never displayed as invented
speech if Meta hallucinates on digital silence. This is **not** a noise gate: even the smallest nonzero
sample disables that safeguard. It does not identify muted hardware or guarantee silence accuracy.
Navigation/logout release the existing relay resources.
See [live API](https://dev.meta.ai/docs/api-reference/voice/realtime) and
[speech guide](https://dev.meta.ai/docs/speech-to-text).

## Data handling

`store: false` is a **Responses** setting. Image generation/editing and file transcription have separate
provider retention policies; the live handshake's ZDR option is a separate contract. This integration
does **not** guarantee zero provider-side retention across all capabilities. GAIA's durable chat/media
and page-only transcription policies also remain distinct.
