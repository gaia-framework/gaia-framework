---
sidebar_position: 3
---

# How to Add a Speech Provider

Speech providers are infrastructure adapters behind provider-neutral Core ports. A one-shot
transcription provider implements `SpeechToTextProvider`; dedicated live transcription implements
`LiveTranscriptionProvider`. Conversational voice and translation implement separate Realtime contracts.

## Register the adapters in your backend

The example imports two configured instances from the application's `providers.ts`.
`speechToTextProvider` implements `SpeechToTextProvider` for transcription, and
`textToSpeechProvider` implements `TextToSpeechProvider` for synthesis. Include only
the registrations your application uses.

```ts
import { createGaiaBackend } from "@gaia-framework/backend-core";
import { speechToTextProvider, textToSpeechProvider } from "./providers.js";

const backend = createGaiaBackend()
  .addSpeechToTextProvider(speechToTextProvider)
  .addTextToSpeechProvider(textToSpeechProvider);
await backend.start();
```

## Implement file transcription

For uploaded-file recognition:

1. Accept `Buffer`, optional provider model, and optional `SpeechRecognitionOptions`.
2. Treat filename and MIME as untrusted transport hints and sanitize them before provider use.
3. Propagate `abortSignal` and enforce a bounded provider timeout.
4. Validate provider responses before returning a transcript.
5. Advertise only configured models through `getModels()`.
6. Map provider failures to typed, sanitized recognition errors without retries.

Do not retain recognizers, push streams, audio chunks, or transcript state on a singleton provider.
Do not log audio, transcripts, filenames, provider bodies, endpoints containing tenant details, or
credentials. A custom provider may ignore optional recognition metadata for compatibility, but new
built-in adapters should support cancellation.

Provider enablement and credentials must be cross-field validated at startup. Optional providers
should return no catalog models while disabled. A selected but unusable provider must fail safely;
it must not fall back to a different provider or model.

## Structured transcription capabilities

Implement `getTranscriptionCapabilities()` with provider-owned model IDs, file/live modes, settings,
formats, and actual limits. `configured` reports configuration only, never verified API access.
Implement `transcribe()` returning `TranscriptionResult`; keep `recognizeSpeech()` as a string-returning
facade. Implement `streamTranscription()` only when the adapter can normalize deltas, completion, and
failure; never advertise streamed output merely because an upstream model supports it.

Use `TranscriptionPolicy` for bare/qualified model resolution and capability-gated context validation.
Unknown or conflicting selections and unsupported explicit settings must fail before upstream I/O.
File upload limits and HTTP/SSE adaptation belong to the API edge, not provider policy.

For live adapters, each `connect()` returns a connection-owned session with append, commit, stop, and
cancel operations. Graceful stop drains committed results; cancellation must not claim complete output.
The application service owns connection identity, ownership, sequence, idle/session limits, and cleanup.
The root WebSocket adapter owns authentication, origins, frame/queue bounds, and transport backpressure.
Provider adapters own vendor protocol serialization and partial/final item reconciliation metadata.
Do not put session resources in shared singleton provider fields or reuse conversational Runs/tools.

See [Transcription](../using-gaia/transcription.md) for current contracts and live-verified model
differences, including GPT Live Transcribe's manual-only turn detection.
