---
title: File and Live Transcription
---

# File and live transcription

Both **Google Gemini** and **Vertex AI** can transcribe audio. Choose Google Gemini to use your AI Studio key or Vertex AI to use the backend's Google Cloud identity. In either case, the client connects to GAIA. [Vertex AI speech and location settings](./google-vertex-ai.md#enable-individual-capabilities)

Open **Speech → Transcription** (`/speech/transcription`) in the GAIA frontend. The Speech workspace
also contains **Translation** (`/speech/translation`). Existing `/transcription` and `/translation`
links redirect to the corresponding tool. File and Live tabs share provider-owned capabilities,
but represent different audio workflows. Transcripts remain page-local: copy or download explicitly.
GAIA does not create Media, conversations, Runs, or saved transcript history for these operations.
Only compatible model preferences are stored in the browser. This does not override an upstream
provider's own data-retention policy.

## Supported workflows

### Which mode should I choose?

- **File / Show when complete:** upload a finished recording and wait for its full transcript.
- **File / Show text as it processes:** upload the same kind of recording, but display partial text
  during processing. Small files can complete too quickly to show a noticeable difference. This does
  not capture live microphone audio. See the [OpenAI file transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text#streaming-transcriptions).
- **Live / GPT Transcribe:** transcription begins after an audio segment is committed. Automatic
  boundaries detect a pause; manual boundaries require Commit turn. The committed segment can then
  produce progressive text before its final result.
- **Live / GPT Live Transcribe:** partial text arrives while audio is still arriving, before commit.
  Commit finalizes a segment; Stop and finalize ends the session. Both live models use segments/turns,
  not assistant replies. See the [OpenAI realtime transcription guide](https://developers.openai.com/api/docs/guides/realtime-transcription).

### Live translation

Open **Speech → Translation**, choose a **Translation model** and **Target Language**, then select
**Start** and allow microphone access. GAIA shows the original speech alongside the translation.
Use **Play translated audio** to listen as you read. You can switch playback on or off during a
session. Stop the session before changing the model or language. Copy any text you want to keep
before leaving the page.

OpenAI GPT Realtime Translate is selected by default when configured. Select **Gemini 4 Live
Translate · google** to use Google's interpreter. It detects the spoken language and translates
into the selected target language using the speaker's tone and pacing. Google stays silent when the
speaker is already using that language. The language list comes from the selected provider.
Only OpenAI exposes a microphone noise-reduction setting. For Google's translation model and
language codes, see the [Gemini Live translation guide](https://aistudio.google.com/docs/live-api/live-translate).

Clients can discover configured providers, model IDs, target language codes and noise-reduction
support with `GET /api/v1/audio/speech/translation/capabilities` or
`client.speech.translationCapabilities()`. For Google, connect the authenticated WebSocket to
`/realtime/translations?platform=google` and send the following before streaming mono 24 kHz PCM16.

```json
{
  "type": "realtime.translation.configure",
  "payload": { "model": "gemini-4-live-translate", "targetLanguage": "es" }
}
```

Wait for `realtime.translation.configured` before sending audio. GAIA returns separate
`realtime.translation.input_transcript.*` and `realtime.translation.output_transcript.*` events,
plus base64-encoded PCM16 in `realtime.translation.output_audio.delta`.

### Cohere Transcribe 2

Set `COHERE_SPEECH_PROVIDER_ENABLED=true` and `COHERE_API_KEY` on the backend. In **Speech → Transcription → File**, select **Cohere** and choose **Transcribe 2** for accuracy or **Transcribe 2 Nano** for speed. Clients can also select `cohere/cohere-transcribe-2.0` or `cohere/cohere-transcribe-2.0-nano`.

Upload audio or use **Record audio** and finish the recording. GAIA sends FLAC, MP3, MPEG, MPGA, OGG and WAV directly. It converts WebM and MP4/M4A to WAV using FFmpeg. The 25 MB limit applies to the uploaded and converted file, and operators can lower GAIA's upload limit. Leave the language empty for automatic recognition or choose one of the 14 supported languages. **Smart** removes disfluencies. **Word timestamps** adds timings to the transcript. [Cohere Transcribe guide](https://docs.cohere.com/docs/transcribe)

### Transcription models

| Provider / model | Completed file | Streamed file output | Live audio |
| --- | --- | --- | --- |
| Cohere Transcribe 2 and Nano | Yes | No | No |
| [MiniMax ASR](./minimax.md#speech) | Yes | Yes | No |
| OpenAI `gpt-transcribe` | Yes | Yes | Committed turns, manual or server VAD |
| OpenAI `gpt-live-transcribe` | No | No | Continuous partial text; manual commits |
| OpenAI `gpt-4o-transcribe` | Yes | Yes | Not exposed here |
| OpenAI `gpt-4o-mini-transcribe`, `gpt-4o-mini-transcribe-2025-12-15` | Yes | Yes | Not exposed here |
| OpenAI `whisper-1` | Yes | No | No |
| Azure `speech-to-text` | Yes | No | No |
| Groq `whisper-large-v3` | Yes | No | No |
| Together AI `openai/whisper-large-v3` | Yes | No | No |
| ElevenLabs `scribe_v1` | Yes | No | No |
| Google Gemini Transcribe 1 and 3.5 Transcribe | Yes | Not advertised | No |
| Google Gemini Transcribe Live 1 and 3.5 Transcribe Live | No | No | Continuous partials, manual or server VAD |
| Meta `muse-voice-transcribe-1.0` | Yes, automatic audio conversion | Yes, replacement snapshots | Continuous partials, automatic boundaries only |

All file adapters support cancellation and bounded timeouts. Azure STT remains separately opt-in.
New-page defaults prefer `openai/gpt-transcribe` for files and `openai/gpt-live-transcribe` with `low`
delay for live audio. Legacy omitted-model recognition still uses `gpt-4o-transcribe`; conversational
voice, translation, TTS, LLM defaults, and existing saved selections are unchanged.

**Verified API distinction (2026-09-04):** OpenAI rejects server VAD for `gpt-live-transcribe` with
`invalid_value` on `session.audio.input.turn_detection`. Consequently GAIA advertises only manual
turn boundaries for that model. It still emits text while audio arrives. Commit a turn explicitly or
use Stop and finalize. Select `gpt-transcribe` for automatic server VAD. Do not silently substitute
another model or infer this capability from general Realtime documentation.

## Authenticated capability discovery

For Meta's configuration, conversion limits, cumulative snapshots and optional turn/speaker
annotations, see [Meta models](meta-providers.md). Google word annotations remain unchanged.

```text
GET /api/v1/audio/speech/stt/capabilities
```

Returns providers with `configured`, `access: "unverified"`, and model metadata: `id`, `providerModel`,
`displayName`, `modes`, `settings`, `languageHintMode`, `formats`, optional `maxUploadBytes`, `delays`,
`liveBehavior`, and `turnDetections`. The response also contains page `defaults` and effective live
`limits`. Configuration does not prove account entitlement; only an actual successful request does.
Unconfigured providers are shown disabled in the page. No credential or deployment name is returned.

## File transcription

Both existing upload routes remain supported:

```text
POST /api/v1/audio/speech/stt/recognize
POST /api/v1/speech/stt/recognize
```

Multipart fields: one `file` or `audio` upload, optional `platform`, `model`, `prompt`, `keywords`,
`languages`, `stream`, `mode`, `diarization`, `timestamps`. Arrays must be JSON-encoded strings;
boolean fields use `true` or `false`. Bare model
names and qualified IDs such as `openai/gpt-transcribe` are accepted. Conflicting provider/model
selections, unknown models, or unsupported settings fail before contacting the provider.

```bash
curl http://localhost:3001/api/v1/audio/speech/stt/recognize \
  -H "Authorization: Bearer $GAIA_TOKEN" \
  -F 'file=@sample.wav' -F 'model=openai/gpt-transcribe' \
  -F 'prompt=A product demonstration.' -F 'keywords=["GAIA"]' \
  -F 'languages=["en","fr"]'
```

Default JSON remains `{ "text": "..." }`, with optional `languages: [{ "code": "en" }]` when supplied
by the provider. New OpenAI models receive plural `languages`; legacy OpenAI and Groq receive one
singular language hint. ElevenLabs exposes its implemented single-language hint. Azure exposes no
context overrides. Follow discovery instead of assuming all models accept the same parameters.

### Google Gemini transcription

Google uses the existing `GOOGLE_AI_API_KEY`/`ai.llm.providers.google.apiKey` credential. No personal
deployments or new global defaults are required. The SDK is pinned to `@google/genai` 2.21.0.

- Select **Gemini Transcribe 1** (`google/gemini-transcribe-1`) for uploaded files and recordings, or
  **Gemini Transcribe Live 1** (`google/gemini-transcribe-live-1`) for live microphone or file replay.
  The Gemini 3.5 file and live model IDs remain available.
- Both support `mode=verbatim|smart`, `keywords` (up to 1,000 terms, 100 characters each), and BCP-47
  `languages` (up to ten). Smaller, focused vocabulary lists are recommended. Free-form `prompt`
  and OpenAI `delay` are rejected for Google and hidden in the UI.
- File-only boolean fields `diarization` and `timestamps` require Verbatim and no vocabulary.
  **Verified Gemini 3.5 limitation:** speaker-only requests returned no annotations on both one- and
  two-speaker fixtures. GAIA therefore advertises `diarizationRequiresTimestamps: true`, rejects a
  speaker-only API request, and visibly enables timestamps when selecting speakers in the UI.
  No undocumented model substitution or hidden request setting is used.
- Optional `words: [{text, speaker?, startSeconds?, endSeconds?}]` remains provider-neutral and is
  retained in JSON downloads. The UI groups speakers and optionally displays word timing.
- Interactions use `store: false`, without background mode or chaining. Each request uploads a
  uniquely named temporary Google File, then deletes that request-owned name in `finally`, including
  cancellation/failure. Cleanup failures are logged as a sanitized category. This is **not** a
  promise of zero Google-side retention. GAIA itself saves neither recording nor transcript.
- GAIA permits 25 MiB by default and a 120-second file-request deadline. Gemini Transcribe 1 supports
  up to eight hours at Google's API with word timing and up to 15 minutes with speaker labeling.
  GAIA's synchronous upload and timeout still apply. GAIA shows a 15-minute ceiling when requesting
  annotations with Gemini Transcribe 1 because the same control supports timestamps and speaker labels.
  [Google audio transcription guide](https://aistudio.google.com/docs/transcribe)
- Live remains browser → GAIA → Google → GAIA → browser. The wire input is 24 kHz mono PCM16;
  a stateful windowed-sinc filter converts to Google's documented 16 kHz input. Setup must be
  acknowledged before audio. Manual activity starts wait for the previous final/completion before
  sending queued audio, preventing interruption of the preceding committed turn.
- Gemini Transcribe Live 1 streams partial and finalized text without word or utterance offsets.
  Use **File** with Gemini Transcribe 1 for word timings or speaker labels.
  [Google Live transcription guide](https://aistudio.google.com/docs/live-api/live-transcribe#limitations)
- Google live has a maximum ten-minute session, configurable shorter global ceiling, two-minute
  default idle limit and 30-second finalization deadline. Binary audio remains limited to 64 KiB;
  bounded JSON configuration allows 384 KiB for multilingual vocabulary, with the same 512 KiB
  aggregate transport queue. No reconnect or replay is automatic.
- Automatic live completion tracks Google's speech activity and authoritative `inputTranscription`
  finals rather than treating every PCM chunk as a new pending turn. Quiet trailing microphone frames
  do not invalidate finalized speech. Stop sends `audioStreamEnd` and allows a two-second receive
  window for in-flight speech events (shorter if the configured drain deadline requires it), then
  completes only when observed speech and partials have final results. This receive window is a
  bounded transport precaution, not a Google stream-wide acknowledgment or an unbounded-latency
  guarantee. Missing finals and silence-only sessions with no final confirmation still fail the
  finalization deadline; received text remains available. Manual activity sequencing is unchanged.
- Google file transcription is advertised as final-response-only. Clients should use the completed transcript for this provider.

See Google’s [file transcription](https://ai.google.dev/gemini-api/docs/transcribe) and [live transcription](https://ai.google.dev/gemini-api/docs/live-api/live-transcribe) guides.

With `stream=true`, output is SSE with these JSON payloads:

```json
{"type":"transcript.delta","delta":"Hello"}
{"type":"transcript.completed","result":{"text":"Hello"}}
{"type":"transcript.failure","code":"speech_provider_unavailable","message":"..."}
```

A final result replaces accumulated deltas. Failure before headers is a sanitized HTTP error; failure
after headers is `transcript.failure`. EOF without completion is incomplete, not success. Uploads
default to 25 MiB; the effective limit is the smaller provider/configured limit. Prompt length is
4096, keyword limits vary by model (100 characters per hint), and the number of language hints
depends on the model.
Google and Azure MAI can return speaker and word annotations.
SRT and VTT are not exposed.

Browser/node SDKs expose `speech.transcriptionCapabilities()`, structured `speech.recognizeSpeech()`
and `speech.streamTranscription()`; request options accept `signal` and context. Supply a `File` to
preserve filename and MIME (ArrayBuffer recognition uses `audio.wav` / `audio/wav`).

```ts
const capabilities = await client.speech.transcriptionCapabilities();
for await (const event of client.speech.streamTranscription(audioFile, {
  model: 'openai/gpt-transcribe', languages: ['en'], signal,
})) {
  // Render delta text, then replace it with event.result on completion.
}
```

## Azure MAI-Transcribe

Azure Speech to Text is the default when a caller selects the Azure provider without a model.
Enable the desired MAI models in the backend environment to make them available under **Speech → Transcription → File**.

```dotenv
AZURE_SPEECH_TO_TEXT_ENABLED=true
AZURE_SPEECH_REGION=eastus
AZURE_SPEECH_KEY=<speech-resource-key>
AZURE_SPEECH_MAI_TRANSCRIBE_25_ENABLED=true
AZURE_SPEECH_MAI_TRANSCRIBE_2_ENABLED=true
```

Both models can share a Speech resource in a [supported Azure region](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/mai-transcribe#supported-regions-for-mai-transcribe-2-and-mai-transcribe-25).
GAIA uses the regional endpoint by default. Set `ai.speech.providers.azure.speechToText.resourceName` in
your local config if the shared resource uses its custom subdomain. To route a model to a separate
Speech resource, configure its region and key together, with an optional custom resource name.

```yaml
ai:
  speech:
    providers:
      azure:
        speechToText:
          mai:
            transcribe25:
              resource:
                region: westus2
                resourceName: example-speech-west
                apiKey: ${MAI_WEST_SPEECH_KEY}
```

Use `transcribe2` for MAI-Transcribe-2. The API model IDs are `azure/mai-transcribe-2.5` and
`azure/mai-transcribe-2`. Upload WAV, MP3, FLAC or Ogg Opus, or record audio in the File tab.
GAIA converts WebM and MP4 browser recordings to WAV before sending them to Azure. Conversion
supports up to ten minutes of audio and the converted file must fit the configured upload limit.
Both models can detect the language or accept one language code and can return speaker labels and word timestamps.
GAIA accepts up to 200 keyword hints on MAI-Transcribe-2 and 1,000 on MAI-Transcribe-2.5.

## Dedicated live transcription

```text
browser -> GAIA /realtime/transcriptions -> OpenAI or Google -> GAIA -> browser
```

Use the same authenticated GAIA session as the application. Browser origins must match configured
HTTP origins; non-browser clients without an Origin must provide an Authorization header. Query-string
tokens are rejected. Credentials remain server-side. This is a transcription-only session, not a voice
agent, translation session, device enrollment, or WebRTC connection.

Client messages (shared SDK `LiveTranscriptionCommand`):

```json
{"type":"transcription.configure","config":{"model":"openai/gpt-live-transcribe","delay":"low","turnDetection":"manual","languages":["en"]}}
{"type":"transcription.audio","audio":"BASE64_PCM16"}
{"type":"transcription.commit"}
{"type":"transcription.stop"}
{"type":"transcription.cancel"}
```

Binary frames can replace base64 audio messages. Audio must be mono PCM16 little-endian, 24 kHz.
Configure before sending audio. Supported live delay choices are `minimal`, `low`, `medium`, `high`,
`xhigh`, only for `gpt-live-transcribe`. The page serializes resampling, and replay sends 100 ms chunks
at real-time pace through exactly the same socket path as microphone capture, without speaker playback.

Server events (`LiveTranscriptionEvent`) include configured, committed, partial, final, stopped, and
failure. Every event has connection-scoped `sessionId` and monotonically increasing `sequence`.
Transcript items have `itemId` and committed predecessor identity; finals replace partials for that
item. Completion arrival order is not assumed to be spoken order.

Stop halts capture, flushes audio, commits pending input once, and drains final results. Cancel closes
promptly with `complete: false`. Disconnect never reconnects or replays buffered audio automatically.
Navigating away, logging out, timeouts, provider failures, and shutdown release session resources.

Limits: 10 seconds to configure, 64 KiB inbound frames, 512 KiB / 128 queued frames, 512 KiB socket
backpressure, two live connections per user, and at most two minutes of uncommitted audio. Default
session/idle/finalization limits are 15 minutes / 2 minutes / 30 seconds. Deployments can lower these
under `ai.speech.transcription.live.{sessionMs,idleMs,finalizationMs}`; discovery reports effective values.
Operational diagnostics exclude audio, prompts, and transcript content.

### Input-level feedback

The Live page displays a local input-level meter for both microphone and replay audio. It measures
the PCM sent by the browser; it does not classify speech, filter audio, or prove upstream receipt.
After five seconds without any nonzero samples, the page suggests checking the microphone/input.
It never asserts that hardware mute is enabled. Low-volume speech is not discarded.

If finalization times out before any transcript arrived, the page distinguishes no captured/sent
samples, entirely zero-valued audio, and nonzero audio without a returned transcript. The original
error code is retained. Once partial or final text exists, the provider's finalization error remains
unchanged. Network, authentication, quota and other errors are never relabeled as silence.
These are presentation diagnostics only: provider settings, audio delivery and Stop deadlines do
not change. Only aggregate level/sample flags are kept in page memory; no audio is retained or logged.

## Provider references

Upstream references: [transcription workflows](https://developers.openai.com/api/docs/guides/transcription),
[file transcription](https://developers.openai.com/api/docs/guides/speech-to-text), and
[realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription).
