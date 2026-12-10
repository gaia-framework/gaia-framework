# Six-type memory acceptance

This suite uses fictional people, chats, devices and tasks. It creates a loopback backend, a temporary SQLite database and a new owner session. It uses the configured model for both extraction and answers. No manually labelled conversations are required.

| Memory | What is checked | Evidence |
| --- | --- | --- |
| Working | A chat keeps its objective, offline constraint, failed attempt and next step across a backend restart with learning disabled. No learned row is created. | Live chat. Continued Run dispatch and realtime revocation also have separate deterministic coverage. |
| Episodic | A printer incident in one chat and a later verification in another can be recalled from a third. Earlier evidence carries its message, conversation and timestamp. | Live chat and SQL integration tests. |
| Semantic | A project cannot borrow a private hosting fact. A later GCP correction supersedes Azure and the previous wording remains available through history. Repeated exact assertions can corroborate a single fact. | Live fresh-chat answers and SQL history, isolation, edit, pin and replay tests. |
| Procedural | The answer distinguishes the failed restart, successful roller repair and calibration-page check. A linked export creates an unpublished workflow. | Live model, actual workflow API, SQL and generated negative outcome cases. |
| Prospective | An open backup check survives restart. An approved reminder creates a real task. A sent delivery does not mark the check done. A later owner completion closes it. The SQL suite separately tests an extractor that entirely misses the outcome, and two identical open commitments that must remain ambiguous. | Live model, approved task creation and actual local conversation delivery. Watcher results and duplicate activation also use controlled database receipts. |
| User model | The ownerâ€™s stated preference is retrieved in a new memory-enabled chat. A behavioral pattern needs independent observations. A saved preference retains its original saved-memory ID even with learning disabled. | Live answer plus SQL tests with a simulated clock. |

## Reproduce

Build the backend from the repository root with `yarn build:backend`. From `packages/backend-core`, set `OPENAI_API_KEY` in the process environment and run:

```sh
node --import tsx test/acceptance/memory/MemoryConsolidation.acceptance.ts
```

The React settings integration mounts the real component in a test DOM and uses its browser SDK transport against the same loopback server to read evidence and change a pin. It does not use a browser engine. Build the frontend packages with `yarn build:frontend` before this check.

Set `GAIA_MEMORY_WINDOWS_WORKTREE` or `GAIA_MEMORY_ANDROID_WORKTREE` to a native checkout to also run its memory client against that server. Android requires its configured JDK and Android SDK. Set `GAIA_MEMORY_ACCEPTANCE_CASE=cross-chat` to isolate the multi-chat repair case. The full run is the default. A real-model pass demonstrates the scenario on that route and can vary on a subsequent run.

The acceptance run also copies its disposable database and starts two separate Node processes. It kills the lease holder, advances the clock beyond lease expiry, and checks that recovery publishes once and rejects stale tokens.

The backend's `CognitiveMemory.integration.test.ts` runs on SQLite by default. Set `GAIA_MEMORY_TEST_PG` to a disposable PostgreSQL connection to also run the same cases in private schemas. The fixture advances a test clock for retry, lease expiry, daily budgets and next-day retrieval. `KnexMemoryEmbeddingProjectionRepository.test.ts` exercises stale leases and reindexing after partial supersession. `MemoryExtractionProvider.test.ts` checks generated changes of wording, subject and environment against expected outcomes. SQL fixtures for retrieval use controlled vectors. These tests do not measure the precision of a hosted embedding model.

The fixture delivers its reminder only into the local test conversation. A physical device, a live voice call, external notification delivery and an Apple simulator each require their own environment. Model recall quality over months of ordinary use is a separate measurement from these scenario checks.


## Local audit on December 8, 2026

Two independent full runs with `openai/gpt-5.4-mini` exercised the restart, all six memory types, project isolation, the owner correction, the approved reminder and conversation delivery, the unpublished workflow draft, and the cross-chat repair. A separate integrated React check used the real local HTTP server. The Windows and Android SDKs also read and changed the local server's learned records.

The focused backend command passed 665 checks including the SQLite and PostgreSQL cases. The HTTP contract suite passed 447. The TypeScript SDK passed 217, the web settings suite passed 15 and the separate React HTTP check passed one. Android and Windows app builds passed. All five changed Swift files parsed. Xcode and an Apple simulator were unavailable on the Windows host.

On the existing conversation-recall holdout, both lexical and hybrid retrieval put the expected source first for 100% of positive cases. Semantic-only retrieval reached 84.6%. The forbidden-source and unauthorized-source counters were zero. This measures original-passage retrieval on the synthetic holdout. It does not measure lifetime recall or establish that all extracted beliefs are correct.

## Fresh chat checks

Run the same acceptance script with `GAIA_MEMORY_ACCEPTANCE_CASE=fresh` for a real model Run using an account default, a per-chat override, same-chat history and a planted saved fact. The fixture checks the persisted transcript, saved memories, consolidation sources and recall projections before and after toggling the chat setting. Use `GAIA_MEMORY_ACCEPTANCE_CASE=fresh-clients` to exercise the browser settings and optional Windows and Android clients against the disposable API. Neither mode uses a physical microphone.

Use `GAIA_MEMORY_ACCEPTANCE_CASE=fresh-voice` for two managed GPT-Live calls on the disposable backend. The test plants a telescope name, checks the provider input, requires the name in the regular spoken answer, changes the chat setting during the call and checks that a separate Fresh call does not receive or say the name. The default submits a typed question in the voice session. Set `GAIA_MEMORY_TELESCOPE_PCM` to a mono 24 kHz PCM16LE clip asking “What is the name of my fictional garden telescope? If you do not know the name, say you do not know” to exercise microphone input instead.

Use `GAIA_MEMORY_ACCEPTANCE_CASE=fresh-voice-save` to request an explicit personal save during a call and check the actual memory rows after each call ends. Both voice fixtures default to the supervised media worker with a WebSocket client and provider WebRTC. Set `GAIA_MEMORY_VOICE_PROFILE=legacy` to run the separate primary WebSocket compatibility path.

The local audit exercised a real provider with synthetic microphone input and with typed input during a call. A regular chat recalled the planted name. Switching it to Fresh ended the active session, and a separate Fresh call did not receive or speak the name. On a one-slot worker the replacement call must wait for the first call's closed event. The current voice-save test also waits for the committed tool receipt, captures the PCM audio delivered to the client and submits it for independent transcription without an answer hint. It checks the destination and fails on the former `context_injection_incomplete` warning. It writes the synthetic playback under `artifacts/voice-memory/`. The default asks through the microphone. Set `GAIA_MEMORY_VOICE_SAVE_INPUT=typed` to type the request during the call.

Run `GAIA_MEMORY_ACCEPTANCE_CASE=voice-learning` for GPT-Live or `GAIA_MEMORY_ACCEPTANCE_CASE=realtime-learning` for the OpenAI realtime gateway to send the same synthetic microphone statement to a learning-disabled chat, a Fresh chat and an opted-in regular chat. The test checks the caller's original message, the consolidated preference, recall from a new chat and removal after opting the source chat out.

Use `GAIA_MEMORY_ACCEPTANCE_CASE=realtime-learning-six-months` to repeat that gateway check across a backend restart. Only the disposable backend's clock advances. The test inspects both persisted message dates, requires the new owner question to be at least 180 days after the spoken source, and checks the live model's answer and subsequent Fresh revocation. A separate clock-driven SQL test consolidates 60 unrelated entries across those 180 days and checks that the older voice preference remains searchable even after it drops out of the default page. These are bounded synthetic histories.

On macOS, set `GAIA_MEMORY_IOS_WORKTREE` to the local iOS checkout and run the `fresh-clients` case to exercise the Swift SDK's Fresh setting against the same loopback backend. The harness supplies a disposable session. For an app build and simulator tests, use the iOS repository's `scripts/validate-connected-devices-macos.sh`.

For a real simulator UI and native audio check, run `fresh-voice-save` first to generate the confirmed 24 kHz WAV. Boot a disposable iPhone simulator and set `GAIA_MEMORY_SIMULATOR_ID` to its UDID. Install the Debug simulator app and grant that app microphone permission with `xcrun simctl privacy "$GAIA_MEMORY_SIMULATOR_ID" grant microphone <app-bundle-id>`. Run `GAIA_MEMORY_ACCEPTANCE_CASE=apple-simulator` with the iOS worktree set. The two targeted Xcode tests operate the native memory switches and play the returned PCM through the app's WebSocket voice audio player, with microphone output muted. A loopback relay accepts only the fixture's memory operations and serves the synthetic playback clip. No user credential is supplied to the simulator. A successful playback callback does not measure sound at a physical speaker.

## Calendar history and Organize now

Set `GAIA_MEMORY_ACCEPTANCE_CASE=dates-organize` for the disposable local acceptance run. It checks the paused-learning response, Web settings for Personal and a real project, a late-reported hosting interval, and abstention before and after it. The historical probe inspects both the tool invocation and the model's answer. Set `GAIA_MEMORY_WINDOWS_WORKTREE` and `GAIA_MEMORY_ANDROID_WORKTREE` for the native HTTP clients. Optional local Windows and Android UI probes use `GAIA_MEMORY_WINDOWS_UI_PROBE` and `GAIA_MEMORY_ANDROID_UI_PROBE`. The Apple simulator fixture also checks Organize in both scopes. Simulator checks use a loopback relay with a disposable account. No Apple or Android device credentials are required.

The calendar suite generates 960 boundary comparisons without any manually labelled personal conversations. Cognitive memory integration tests cover history on both SQLite and PostgreSQL when `GAIA_MEMORY_TEST_PG` points at a disposable PostgreSQL database.

Use `GAIA_MEMORY_ACCEPTANCE_CASE=organize-backlog` to hold only the test worker's lease acquisition, enqueue Personal, project and Fresh turns, and verify that the scoped requests prioritize the two eligible turns independently. The fixture releases the worker, verifies both learned results and then requires zero pending work. The production worker has no test switch.

For browser verification, set `GAIA_MEMORY_CHROME` to the Chrome executable with `dates-organize`. This uses the real local frontend, an isolated browser profile and the disposable backend session.
