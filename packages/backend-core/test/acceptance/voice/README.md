# Voice release contracts

For a recorded cart comparison, run `DelegationComparison.acceptance.ts` with
`GAIA_RUN_PAIRED_DELEGATION=true`, a JSON array of authorized function schemas in `GAIA_CART_BENCHMARK_CATALOG`,
and a 24 kHz mono PCM16 WAV of the paused order in `GAIA_CART_SPEECH_WAV`. Set `GAIA_PAIRED_CASE` to
`amend` for “two tacos … one without cheese” or `more` for “two tacos … one more without cheese.”
Each call starts with three regular tacos. The expected totals are five and six respectively,
with one taco without cheese. Use `simple` for the unmodified “two tacos” control. It should
save five regular tacos and speak that quantity.

The spoken tool, cart and End Call suites use `openai:gpt-live-1.1`.
For the paired delegation comparison, set `GAIA_ACCEPTANCE_VOICE` to the voice to test.
The report includes the GPT Live models offered in the call dialog and the model and voice used by the media worker.
Use the same input recording, tool catalog, voice and text model when comparing delegation modes.

Set `GAIA_PAIRED_ACTIVE_RECEIPT=true` to test the current call reading the saved cart
aloud. Leave it unset for the separately rendered, verified receipt. Use the same
voice, tool catalog and recordings for both runs. In the active-call trial, the suite
transcribes browser speaker audio after playback and measures when the total was
spoken. The report records the transcriber's word-time estimate. When the saved
quantity opens the only post-save utterance, the suite times its onset from the
browser waveform. Other utterances retain the word-time estimate. The report
identifies the timing source. Transcription checks audio that already reached the browser.

Set `GAIA_PAIRED_REPLAY_WAV` to replay the same recorded order across both modes and across revisions.

Set `GAIA_PAIRED_RECEIPT_CHECKOUT=true` to test spoken checkout after the saved receipt.
For a disconnect between readback and checkout, also set
`GAIA_PAIRED_RECONNECT_AFTER_RECEIPT=true` and run repeat 1. The replacement
connection must retain its delegation mode and obtain a new checkout approval.

Use `GAIA_PAIRED_CASE=weather` with an OpenWeather key to test current conditions.
Use `GAIA_PAIRED_CASE=calculator-simple` for a single request to multiply 17 × 23.
The first repeat approves and verifies a single execution and audible 391. The second
repeat declines and verifies that the calculator did not run. Weather and calculator
reports include microphone turn times and worker and backend handoff events, even
when the call times out before the tool runs.

Use `GAIA_PAIRED_CASE=calculator` to correct 17 × 33 to 17 × 23 while approval is
pending. Calculator repeat 1 approves the corrected request and checks the browser
audio for 391. Set `GAIA_PAIRED_CALCULATOR_RECONNECT=true` to disconnect after the corrected offer and require its readback on the replacement connection before responding. Calculator repeat 2 declines and checks that the handler never ran.
For a checkout run, use a full Mocha test filter such as
`--grep "responses delegation, more repeat 2"`. Select each mode, case and repeat in
its own invocation to give it a fresh 32-request Run model budget. Repeat 2 reconnects
with approval pending. The evidence directory
contains the original synthesized clip, the full browser recording, the matched browser
receipt audio and a per-call report. The report timestamps the provider handoff, first
decision, cart write, synthesis, verification,
and first and last audible receipt samples relative to the last injected microphone sample.
In `providerHandoffTiming`, compare the last input caption with `session.delegation.created`
and the hosted function and response events. The worker records these events as it
receives them. For input captions and delegation creation, `mediaMs` also records
the provider's session clock. Compare the delegation offset with the final caption's
end on that same clock to see whether the handoff preceded the end of the order.
Compare `response.completed` with `gaia.worker.handoff` and the API
handoff in `beforeSave` to measure the local forwarding delay. A delegation can
start during the pause. Use the completed decision when a later caption cancels
an earlier proposal. An acknowledgment mentioning the order does not count as
the saved receipt. The check matches both ends of the verified clip to browser playback,
then uses a separate, unprompted transcription of those browser samples to check the
spoken quantity and modifier.
Before speaking, the replay waits for the first microphone frame at the provider peer.
The report’s `microphone` entries distinguish that frame from the first non-silent input
in each connection. If a saved receipt cannot play, check the media worker error stage
for a synthesis failure, a transcription failure, or a mismatch with the saved text.

Maintained voice tests use TypeScript and the candidate SDK protocol. Default
unit/integration tests require no provider credentials, physical microphone,
speaker or native app. Socket integration checks use an owned local server;
storage and consent checks use disposable files and synthetic data.

From the repository root, `yarn test:voice-provider-acceptance` loads opt-in
Mocha suites. Without their explicit environment flags every provider case skips.

| Suite | Opt-in flag | Contract |
| --- | --- | --- |
| VoiceSession.acceptance.ts | GAIA_RUN_VOICE_PROVIDER_ACCEPTANCE=true | Ready, acknowledged typed input, non-silent output/quiet fence, explicit reconnect and End |
| Transcription.acceptance.ts | GAIA_RUN_TRANSCRIPTION_PROVIDER_ACCEPTANCE=true | Paced synthetic input, ordered final transcription and stop |
| VoiceRecording.acceptance.ts | GAIA_RUN_VOICE_RECORDING_ACCEPTANCE=true | Explicit recording consent/revocation and same-session finalized media receipts |
| SubagentSpeech.acceptance.ts | GAIA_RUN_SUBAGENT_SPEECH_ACCEPTANCE=true | Locally synthesized spoken assignment, two real child Runs, canonical arithmetic results and returned parent audio |
| DriveThrough.acceptance.ts | GAIA_RUN_DRIVE_THROUGH_ACCEPTANCE=true | Spoken cart edits in React, missed receipt recovery on reconnect, interrupted corrections, checkout approval and refusal |

The warm-order target is a visible committed cart edit within 1,000 ms at the median and 2,000 ms at p95, measured from the last speech sample. The browser times the rendered revision and samples the speaker graph. Word timestamps locate the spoken quantity and item after the edit commits. If the timestamped transcript misses the receipt, the test transcribes the last distinct post-commit utterance once with a second recognizer. That recognizer receives only browser audio. Its transcript must start with the expected quantity and item to use the audible onset for timing. A caption alone cannot satisfy the check.

Each automated session first reads an empty cart, then plays “two tacos,” “two more,” “make that one,” and “two tacos, one without cheese” with synthetic background noise. The board must show successive saved quantities of two, four, one and three. The final spoken receipt must include the cheese modifier. A skipped edit, duplicate edit, wrong revision or missing readback fails the test.

Set `GAIA_CART_LATENCY_SESSIONS=20` and `GAIA_ENFORCE_CART_LATENCY=true` to enforce the visible-cart target over 80 edits. For the single-phrase human recording test, set `GAIA_CART_SPEECH_WAV` to a local recording of “add one more regular taco to my current cart.” That mode plays the recording three times per session using its original background audio. Both modes send audio to the live provider and incur provider charges.

For the drive-through test, build the backend and workspace SDKs, set `OPENAI_API_KEY`,
and run `yarn test:voice-provider-acceptance` on Windows. Set
`PUPPETEER_EXECUTABLE_PATH` if using a locally installed Chrome. Each case starts its own
backend, React frontend, browser and in-memory cart. Windows synthesizes the customer’s
speech. GPT Live and the text model use paid provider requests. The checkout tool only
records the order in the fixture. For the confirmed order, the fixture suppresses the
provider handoff during the correction and checks that the backend recovers it exactly once.
The refusal case qualifies consent on the price before declining checkout. The test reports
consent interpretation, handler entry, result delivery and receipt caption timing separately.
Set `LOG_LEVEL=debug` for the spoken-tool fixture to include corrected-result reason codes
and their Run IDs in the trace. Keep debug logs and trace artifacts private.

Warm edit timings start at the browser's last injected speech sample. The provider handoff
timestamp is when the backend receives the delegation, so the first interval includes audio
transport, turn detection and the provider's decision to delegate. When the trace identifies a
single user utterance, it also records the last caption update relative to speech end and handoff.
This is a retrospective timing marker. Later caption updates can change quantities and modifiers.
Subsequent intervals
measure receipt to claim, claim to intent review, review preparation, the first model request,
and the remaining time to the committed cart edit. The browser measures the visible cart
revision and the start of the first rendered utterance that confirms it separately.

Set `GAIA_CART_BENCHMARK_CATALOG` to a local JSON array of the function schemas authorized for the test user. Both the standalone model comparison and the browser calls add those schemas to the three cart functions. The cart functions have working handlers. The weather and calculator scenarios also install their respective GAIA tool. The remaining schemas exercise tool selection. The standalone comparison checks quantities, modifiers, corrections and inputs that require ordinary review. The browser records the model and catalog size at the outgoing first decision.

`SpokenToolHandoff.acceptance.ts` starts a disposable backend for each Windows
speech test. Set `GAIA_RUN_SPOKEN_TOOL_ACCEPTANCE=true`, `OPENAI_API_KEY`,
`AZURE_FOUNDRY_PROJECT_ENDPOINT` and `AZURE_FOUNDRY_PROJECT_API_KEY`.
The default uses GPT-Live-1.1 speech and the Azure `gpt-6.1-sol` text deployment.
Set `GAIA_SPOKEN_TOOL_MODEL=openai/gpt-6.2-sol` to use OpenAI for both.
The direct OpenAI profile requires only `OPENAI_API_KEY`. Set
`GAIA_SPOKEN_TOOL_EFFORT=low` or `high` (default) to select both intent and Run
reasoning effort. Each case uses a two-minute voice limit and a separate budget
of 24 text generation requests capped at 4,096 output tokens each. The tests
check successive lookups, a count after two city lookups, a mid-sentence correction, spoken approval
and refusal, and a quoted instruction. The trace identifies whether the Run used the proposed
function or selected it independently. Tests check registered handler calls, saved results,
returned audio and the assistant's result caption. With no strategy override, the fixture uses the backend configuration default. Set `GAIA_SPOKEN_TOOL_STRATEGY=baseline`
to run the same cases with ordinary selection. For a focused qualifying case,
`GAIA_SPOKEN_TOOL_REQUIRE_PROPOSAL=true` also requires a Run to use the proposal.
The spoken receipt case returns a randomly selected word from the lookup and transcribes up to thirty seconds
of its returned synthetic audio with Whisper. It reports receipt of the PCM chunk containing the word.
The timing starts when the last synthetic PCM frame is sent. A negative value means the
handler started while input was still being sent.

Supply GAIA_ACCEPTANCE_BASE_URL for a disposable backend and use a disposable
account/conversation. Voice requires GAIA_ACCEPTANCE_ACCESS_TOKEN,
GAIA_ACCEPTANCE_CONVERSATION_ID and GAIA_ACCEPTANCE_VOICE_MODEL. Choose exactly
one configured transport per run with GAIA_ACCEPTANCE_TRANSPORT=websocket or
webrtc; the backend determines whether WebRTC uses self-hosted or Cloud LiveKit.
The command enables GC for RTC. VoiceSession sends synthetic silence rather than
opening a physical microphone. It allows two admissions with one explicit recovery and
an absolute 150-second work deadline; it never automatically retries failure.

SubagentSpeech is a separate Windows-only opt-in. It uses local System.Speech
synthesis and paced PCM over WebSocket, without opening a microphone or speaker.
Use a disposable loopback backend with an opted-in conversation, a supported
delegation model, and a configured Live speech model with the `marin` voice.
The test requests two small arithmetic assignments (17 × 23 and 19 × 7), verifies
their canonical Runs, and retains synthetic input, returned audio and session
events in a printed temporary directory. `GAIA_ACCEPTANCE_ORIGIN` can select the
candidate's allowed frontend origin. The test has a 140-second connection/work
deadline and does not retry provider failures. Its evidence covers the SDK audio
protocol and backend delegation; physical microphone capture, browser playback
and subjective listening remain separate checks.

`support/NativeVoiceAcceptanceBridge.ts` adapts the maintained native acceptance
protocol without connecting to a provider. Supply private absolute
`GAIA_NATIVE_VOICE_SESSION` (canonical candidate PKCE credentials) and
`GAIA_NATIVE_VOICE_PCM` (at most thirty seconds of 24 kHz mono PCM16LE), then run
the helper with Node 24 and `--import tsx`. Its ephemeral loopback server exposes
`/session`, `/pcm` and `/result`, saves one bounded result privately, and
closes after fifteen minutes. The actual native engine and playback assertions
belong to the consuming client test; this bridge alone does not qualify them.

The optional `GAIA_NATIVE_VOICE_DATABASE`, `GAIA_NATIVE_VOICE_USER` and
`GAIA_NATIVE_VOICE_CONVERSATION` settings pin one owned disposable candidate
SQLite database and conversation. The private session file must name that same
conversation. They enable `/result-delivery?sessionId=...&runId=...&epoch=...&generation=...`,
which reads the database without writes and returns only the current result
command's acknowledgement state and epoch. It rejects foreign ownership and
stale generations. Provider acknowledgement is not speech completion: the
client must separately observe a fresh result-specific saved caption and
native playback progress/drain before reconnecting or ending the call.

The Subagent UI readiness helper selects the current media worker with
`--live-ready --voice-media-profile voice-ws`. The app uses WebSocket while a
supervised native worker uses provider WebRTC; no LiveKit server is needed.
The omitted profile retains the explicitly labelled `legacy-ws` rollback path.
Use a fresh candidate to change profiles and retain failed legacy evidence;
neither profile silently substitutes the worker model or speech provider.

For provider-free saved-call controls, the maintained Subagent UI helper accepts
`--voice-only --third-pending-child`. It admits two synthetic children through
the ordinary voice service and a third through the parent REST API. Each waits
for its own approval. Approve and close beta, reject alpha, then stop and close
gamma to retain parent authority throughout the journey. The deterministic
parent follows up with the still-open alpha worker before completing. Metadata
identifies each assignment; no speech provider or audio connection is started.

Transcription uses GAIA_ACCEPTANCE_COOKIE, GAIA_ACCEPTANCE_TRANSCRIPTION_MODEL
and GAIA_ACCEPTANCE_SYNTHETIC_WAV. Supply a 24 kHz mono PCM16 synthetic WAV, at
most thirty seconds, containing "blue robot". The socket has a ninety-second
deadline and stops input immediately on terminal failure.

Output bytes and a quiet interval are protocol evidence, not proof of complete
spoken words or physical playback. Finalized or playable recordings can still
be Partial. Keep source gaps truthful. Native UI, human listening, Bluetooth and
long-call hardware acceptance remain with the app/release owner.

The isolated Kubernetes upgrade gate lives in
[../kubernetes/voice](../kubernetes/voice/README.md). Package consumer/install
checks remain in the parent acceptance directory. Removed browser/native
matrices, timing/identifier experiments and model benchmark campaigns retain
historical findings in engineering records; their old commands are retired.
