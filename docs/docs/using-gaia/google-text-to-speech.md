# Google text-to-speech

Google is available through GAIA's existing authenticated synthesis API, voice settings,
and SDK. Set the server-side `GOOGLE_AI_API_KEY` already used by the Google provider.
No key belongs in a browser or native client. An unconfigured Google provider returns
no voices without preventing other providers from loading.

To synthesize through your Google Cloud project, enable Vertex speech and select provider `vertex` with `vertex/gemini-3.8-flash-lite-tts` or `vertex/gemini-3.8-flash-tts`. The backend uses Application Default Credentials. [Vertex AI speech configuration](./google-vertex-ai.md#enable-individual-capabilities)

## Models and voices

Select provider `google`, then **Provider default** (Gemini 3.8 Flash-Lite TTS),
`google/gemini-3.8-flash-lite-tts`, or `google/gemini-3.8-flash-tts`.
The API also accepts those two unqualified native model IDs. Invalid explicit models
and voice names are rejected, never replaced. The global GAIA provider default remains Azure.

Voice discovery exposes Google's 30 multilingual prebuilt voices, including Kore,
Puck, Zephyr, and Charon. Gender is unspecified. Google TTS models are speech models,
not chat models, and do not change Google chat, image, transcription, or Live routing.

```json
{
  "platform": "google",
  "model": "google/gemini-3.8-flash-lite-tts",
  "voiceName": "Kore",
  "text": "Welcome to Gaia.",
  "instructions": "Speak warmly and clearly."
}
```

POST this body to `/api/v1/audio/speech/tts/synthesize` or its native-client alias
`/api/v1/speech/tts/synthesize`, using normal GAIA authentication. Omitting `model`
selects the provider default. Spoken text is sent unchanged as the transcript;
instructions are separate `speech_metadata.style` annotations, not spoken text.

The Google adapter uses the installed GenAI SDK's Interactions API with `store: false`.
Only complete, single-speaker WAV files are supported in this release. Streaming,
multi-speaker generation, voice design, replication, and extended voice libraries are
not included. See [Google's speech guide](https://ai.google.dev/gemini-api/docs/speech-generation).

## Audio and cancellation

The response remains binary. Trust the returned `Content-Type` and matching
`Content-Disposition` filename instead of assuming MP3. Google returns verified WAV;
existing MP3 providers retain their original MP3 bytes. No transcoding or second WAV
header is added. Unknown legacy custom formats use `application/octet-stream` and `.bin`.
Empty, oversized, recognizable non-audio, and malformed WAV output fail before success.

Google synthesis has a 120-second deadline, zero automatic retries, a 32-MiB decoded
audio limit, and a 48-MiB encoded-response limit. Abort/cancel terminates the request-owned
worker; disconnects suppress late responses. Cancellation cannot guarantee that an
upstream generation was not already billed. Retrying is an explicit new request.

Public buffer-returning synthesis methods remain available. Enhanced providers may
implement optional `synthesizeSpeechResult` metadata; legacy providers need not change.
Optional cancellation context is additive. The SDK's `synthesizeSpeech` still returns
`Promise<Blob>`, now forwarding its model argument and abort signal correctly.

Clients retain explicit model choices per provider. **Provider default** omits the
model, and remains usable against older servers without speech-model catalog entries.
Existing ElevenLabs voice ownership checks are unchanged.
