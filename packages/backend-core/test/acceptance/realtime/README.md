# Realtime bootstrap client acceptance

This check starts a loopback HTTP server with GAIA's real realtime router/controller, authentication,
signed bearer tokens and CSRF implementation. Persistence ports use disposable fixture identities.
It exercises the built Node SDK and the browser SDK in headless Chromium with an HttpOnly cookie.
It does not use your existing browser profile, database, backend service or production deployment.

From the repository root, install with `yarn install --immutable` and run `yarn build:sdks`.
Puppeteer's browser must be installed. Then, from `packages/backend-core`, run:

```sh
GAIA_RUN_REALTIME_BOOTSTRAP_ACCEPTANCE=true node --import tsx test/acceptance/realtime/RealtimeBootstrapClients.acceptance.ts
```

The default uses a controlled provider. To verify OpenAI itself, also set
`GAIA_REALTIME_BOOTSTRAP_OPENAI=true` and supply `OPENAI_API_KEY` through your private environment.
This mode creates short-lived client secrets and opens one WebRTC data channel using the production
OpenAI HTTP adapter methods. By default, it closes the connection after negotiation without generating speech.
No credentials are printed or persisted. Provider access and quota are required; upstream failures
fail acceptance rather than falling back to the controlled provider.

`browser/RealtimeBootstrapBrowser.ts` is the browser-only test entrypoint bundled with the actual SDK.
Its local `tsconfig.json` includes DOM types without adding them to the backend's Node environment.
The existing `yarn workspace @gaia-framework/backend-core typecheck:tests` command checks both configurations.
It checks rejection of cookie POSTs without CSRF, then lets `BrowserTransport` obtain and send the
session's CSRF token. The server regression suite in `test/integration/realtime/` separately covers
invalid origins, expired/wrong-session CSRF, invalid/revoked credentials and scoped keys, asserting
that rejected calls never reach the provider.

Set `GAIA_REALTIME_BOOTSTRAP_DIRECT=true` alongside both opt-ins to have Chromium send
the offer to OpenAI using the short-lived credential. The test verifies that GAIA never receives
the authenticated SDP offer in this mode. The default exchanges SDP through GAIA. Both modes
send media directly between Chromium and OpenAI. Run each separately to compare them.
The direct mode prefixes recording and evidence filenames with `direct-`.

## Spoken audio acceptance

To test a complete audio turn, supply a WAV file containing this spoken question:

> What is seventeen multiplied by twenty-three? Please answer in one short sentence.

Use a synthetic voice or a recording between 1 and 30 seconds long. Set
`GAIA_REALTIME_BOOTSTRAP_AUDIO_FILE` to its path alongside the two opt-in flags above.
The audio file is sent to OpenAI through a WebRTC audio track; the question is not sent as text.
The check disables automatic turn detection and explicitly commits the finished audio input.
It then requires all of the following:

- A completed provider response and completed audio playout.
- Audio RTP bytes sent and received by Chromium.
- A decodable, non-silent recording of the remote audio.
- An audio transcript containing the answer, 391.

The received audio and measurements are saved in the ignored repository directory
`artifacts/realtime-bootstrap/` as `spoken-response.webm` and `audio-evidence.json`.
The recording retains the remote audio even though local speaker output is silent.
No microphone permission or existing browser profile is needed. This mode uses provider audio quota.

For example, on Windows PowerShell, create the input file using the installed system voice:

```powershell
$speech = New-Object -ComObject SAPI.SpVoice
$file = New-Object -ComObject SAPI.SpFileStream
$inputPath = Join-Path $env:TEMP 'gaia-realtime-question.wav'
$file.Open($inputPath, 3)
try {
    $speech.AudioOutputStream = $file
    $speech.Speak('What is seventeen multiplied by twenty three? Please answer in one short sentence.') | Out-Null
} finally {
    $file.Close()
}

$env:GAIA_RUN_REALTIME_BOOTSTRAP_ACCEPTANCE = 'true'
$env:GAIA_REALTIME_BOOTSTRAP_OPENAI = 'true'
$env:GAIA_REALTIME_BOOTSTRAP_AUDIO_FILE = $inputPath
# Supply OPENAI_API_KEY privately, then run from packages/backend-core:
node --import tsx test/acceptance/realtime/RealtimeBootstrapClients.acceptance.ts
```

This verifies authenticated HTTP bootstrap and a browser WebRTC audio round trip. It does not qualify
physical microphone/speaker hardware, full conversation persistence, native application UI, GPT Live
or the separate WebSocket transports. A transcript and audio measurements do not replace human listening.

The OpenAI adapter uses the [current client-secret request shape](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create),
including `session.audio.output.voice`. The regression suite also verifies that failed provider
requests and malformed successful responses cannot appear as successful GAIA bootstrap responses.
The audio check follows OpenAI's [WebRTC push-to-talk sequence](https://developers.openai.com/api/docs/guides/realtime-conversations#push-to-talk)
and waits for output playout rather than closing as soon as text generation finishes.
