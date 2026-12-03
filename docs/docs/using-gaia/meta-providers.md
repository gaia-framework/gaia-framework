---
title: Meta models
---

# Meta models

GAIA integrates five **Standard** Meta models through existing provider factories. It does not
change your default model, voice provider, translation model, or speech preferences.

| GAIA model ID | Capability | Upstream endpoint |
| --- | --- | --- |
| `meta/muse-spark-1.3` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-wonder-1.0` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-ember-1.0` | Text/image input, text output, function tools | `POST https://api.meta.ai/v1/responses` |
| `meta/muse-image-1.0` | Image generation; separately enabled byte-based editing | `/v1/images/generations`, `/v1/images/edits` |
| `meta/muse-voice-transcribe-1.0` | File and live speech-to-text | `/v1/asr/transcribe`, `wss://api.meta.ai/v1/asr/realtime` |

These IDs refer to the Standard models. Your Meta account must have access to the relevant capability. See [Meta’s model catalog](https://dev.meta.ai/docs/models).

## Configuration

Provide `META_API_KEY` securely. The tracked templates expose three independent, disabled-by-default
switches, sharing the key:

```dotenv
META_LLM_PROVIDER_ENABLED=true
META_IMAGES_PROVIDER_ENABLED=true
META_SPEECH_PROVIDER_ENABLED=true
```

Their typed configuration paths are `ai.llm.providers.meta`, `ai.images.providers.meta`, and
`ai.speech.providers.meta`; each accepts `enabled` and `apiKey`. A missing key fails clearly; Meta
never falls back to OpenAI credentials or another model. Use ignored `config.local.yaml` for local
overrides, or the existing environment-variable configuration mechanism. Do not commit keys.

The existing OpenAI SDK is reused; no new SDK or global Node-version change is necessary. File
conversion uses the same FFmpeg executable as GAIA's other audio operations.

## Muse Wonder, Muse Spark, and Muse Ember

Select `meta/muse-wonder-1.0`, `meta/muse-spark-1.3`, or `meta/muse-ember-1.0` in chat or submit that
model on an authenticated Run. Wonder and Ember use the same configured provider and stateless
Responses path as Spark, with a 1,048,576-token context window. Ember is the lower-cost execution
model and accepts the same request body; its maximum output is 524,288 tokens. Spark's existing
catalog position and defaults are unchanged. Ember has no Contributor variant.

GAIA's Run input boundary remains text/images only: Meta's upstream audio, video and PDF inputs
are **not** advertised.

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

## Muse Image

The existing `generate_image` function in the `imageGeneration` tool accepts optional
`model: "meta/muse-image-1.0"`. The authenticated
`POST /api/v1/images` request and SDK `images.generate` also accept `model`, `numberOfImages` and
`size`. Omitting the model preserves the existing image-generation default.

GAIA supports counts 1–10 and sizes `auto`, `1024x1024`, `1536x1024`, `1024x1536`, `1792x1024`, and
`1024x1792`. **Size requests an aspect ratio, not guaranteed pixel dimensions.** The normal Meta
generation behavior is preserved; there are no incremental preview claims. The separate
[image-editing feature](image-editing.md) can send GAIA-owned reference bytes to `/images/edits`.
It requires its own enable flag and tool permission, does not retain provider generation IDs, and
does not turn Muse Image into a conversational chat model or replace Nano Banana's native editing.

Requests ask for PNG/base64, with a 120-second timeout and no automatic SDK retries. Responses are
bounded to 64 MB; individual encoded images and decoded pixel counts are also capped. GAIA checks
image count, PNG bytes and decode validity before the existing durable Media pipeline persists them.
Canonical media links are GAIA-owned, not temporary provider URLs. Missing/filtered/malformed output
fails explicitly. SDK callers can supply an optional abort signal; HTTP disconnects cancel generation.
See [Meta image generation](https://dev.meta.ai/docs/image-generation).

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
