# Create and edit music

Use **Media Library → Create music** to generate a song or instrumental, or ask a chat assistant with the `generate_music` function enabled. Each generation and each edit uses a paid provider request. The built-in provider uses [Lyria 4 on the Gemini API](https://aistudio.google.com/docs/music-generation). Enabling Google chat, speech or Vertex AI alone does not enable music.

## Set up the backend

Configure working GAIA media storage, FFmpeg and FFprobe. Use a paid Gemini API key on the backend. In the supplied configuration, enable the provider and optionally the chat tool.

```dotenv
BLOB_STORAGE_ENABLED=true
GOOGLE_AI_API_KEY=<your-server-key>
GOOGLE_MUSIC_PROVIDER_ENABLED=true
MUSIC_GENERATION_TOOL_ENABLED=true
```

For custom YAML, set `ai.music.providers.google.enabled` and `ai.music.providers.google.apiKey` for the Media Library. To also offer music in chat, explicitly set `tools.capabilities.musicGeneration.enabled` to `true`, even if tools are enabled by default. Then enable `generate_music` in tool settings or your assistant’s tool policy.

Keep the signing keys and storage configuration required by your [media backend](../core-concepts/storage.md). Restart the backend after changing deployment settings.

## Choose a starting point

- **New song** takes a description. Include instrumentation, suggested length, lyrics and language. Try “Instrumental synth pop, about 50 seconds. Introduce the melody with soft bells, add drums at 0:15 and end on a piano chord.”
- **Instrumental reference** uses one MP3 or WAV from your library or an upload. Tell the model whether to use the style for a new song or arrange the recording on its original timeline. Lyria 4 accepts 3–307 seconds without speech, humming or singing. A lower configured audio duration limit also applies. GAIA limits references to the smaller of the configured audio upload limit and 64 MiB. Uploads are saved to your library.
- **Edit a saved song** creates a new track. Specify a time span, extend or prepend a section, change lyrics, or ask for one instrument layer to change. You can edit generated vocals this way. Editing requires the original model and an active provider interaction. If that interaction expires, saved audio remains playable.

Lyria 4 produces 48 kHz stereo MP3 or WAV. Aim for roughly 45 seconds to five minutes. The model interprets timing instructions and may vary the duration. Song text appears in Details when the model supplies it.

For chat references, use a chat model with audio input, attach a single complete instrumental MP3 or WAV, and explicitly request its use. Selecting only part of an audio attachment prevents the tool from forwarding the whole recording. A text-only chat model with function support can request new music using just a prompt. The music model does not appear in the chat model picker.

## API and storage

Request `GET /api/v1/music/models` to discover music models, formats and input limits. A disabled installation returns an empty music catalog. The separate endpoint keeps both representations of `GET /api/v1/models` compatible with existing clients.

```http
POST /api/v1/music?delivery=library
Content-Type: application/json

{
  "model": "google/lyria-4",
  "format": "mp3",
  "prompt": "An instrumental jazz waltz for piano and muted trumpet."
}
```

Use one optional `referenceMediaId` or `editMediaId` from the signed-in owner’s library. Send a prompt of 1–8,000 characters. The response contains `media` with the saved audio item. Browser and Node SDKs expose `client.music.listModels()` and `client.music.generateMusic(request, { delivery: 'library' })`.

Library delivery continues after the client disconnects while the backend process is running. Look for `media.music_saved` or `media.music_failed` in the notification inbox. If the connection drops or an outcome is uncertain, check the library first. Repeating the request can incur a second charge.

The tool returns a GAIA audio media ID. Clients receive playback URLs from GAIA. The Google adapter sends small references inline and requests deletion of temporary Files API uploads after use. Google processes the prompt and any reference. For multi-turn edits GAIA keeps a private provider continuation with the saved track. The API accepts only the GAIA song ID and checks ownership before resolving it. The provider’s retention rules apply to its stored interactions.

Generated tracks can include a display title in `metadata.songTitle` and plain text in `metadata.songText`. The original prompt is available separately.

A custom backend can call `GaiaBackendBuilder.addMusicGenerationProvider` with a `MusicGenerationProvider` implementation. Use unique model IDs in the form `provider/model` so an edit stays with the original provider. Advertise the supported formats, input modes and applicable limits. The backend handles authorization, validation, library storage and delivery.
