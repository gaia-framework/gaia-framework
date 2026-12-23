# Insights acceptance tests

Run these from the framework root using the repository's Node version, installed workspace dependencies and a current build of the backend, SDKs and voice worker. The backend launched here loads **compiled** workspace packages. Rebuild after source changes.

## Isolated tests

Run the rule, SQL, connector, preference, initiative and virtual-clock cases without a provider account.

```powershell
Push-Location packages/backend-core
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config --exit --timeout 25000 "src/modules/proactive-intelligence/**/*.test.ts"
node --import tsx test/acceptance/insights/IndependentDetectors.acceptance.mts
Pop-Location
```

The independent check also compares 104 weeks of custom shifts in six time zones against a separate calculation that walks through each 15-minute interval. It checks the available intervals and the latest start and finish around meetings, preparation buffers, weekends and clock changes.

The commitment scenarios vary incident dates, subjects, pledge wording and evidence type. They include affirmative statements, quoted speakers, hedging, invalid hours and expired deadlines. These are deterministic regression cases. Do not extrapolate their pass rate to real users. The ranking scenarios measure a constructed preference at fixed volume. The connected-source tests use controlled responses.

With Docker running, test a separate scheduler, competing replacements, PostgreSQL and Redis.

```powershell
node --import tsx packages/backend-core/test/acceptance/insights/InsightsScheduler.acceptance.mts
```

## Disposable live test

Provide `OPENAI_API_KEY` through your local environment. The live cases send synthetic text or audio to the configured provider, incur usage and need access to the selected models. Use a test account. The server creates its own SQLite database, local credentials and configuration. Never use a normal deployment or a live owner's database for these tests.

For a single smoke test, leave `GAIA_INSIGHTS_FIXTURE_FILE` unset and run `node --import tsx packages/backend-core/test/acceptance/insights/Insights.local.mts`. This checks enrollment, memory ingestion, preview, confirmation, history and withdrawal.

Run `node --import tsx packages/backend-core/test/acceptance/insights/InsightsBurst.acceptance.mts` to measure a simultaneous burst of 120 owners with 15 ms synthetic source latency. It uses in-memory SQLite, exercises the real worker and commitment rules, and verifies an immediate replay. The measured interval starts at worker wake-up and ends at SQL commit. It excludes host polling, network providers, other workloads and OS delivery.

For a longer session, use the same private, unused temporary file path in both shells. The file contains temporary credentials. Do not print, copy into a worktree or share its contents. Keep the fixture and browser on loopback. The following examples use Windows PowerShell.

```powershell
$env:GAIA_INSIGHTS_FIXTURE_FILE = Join-Path $env:TEMP 'gaia-insights-disposable-test.json'
$env:GAIA_INSIGHTS_TEST_PORT = '32471'
$env:GAIA_INSIGHTS_FRONTEND = 'http://127.0.0.1:32470'
node --import tsx packages/backend-core/test/acceptance/insights/Insights.local.mts --voice
```

Wait for the ready message. Start a **development** React server in `apps/frontend` with `yarn dev --host 127.0.0.1 --port 32470 --strictPort`. In another shell at the repository root, run checks sequentially. The checks change the temporary owner's preferences and share notification limits. The browser cases require Puppeteer and Chrome. Voice uses synthetic speech. The browser case accepts `GAIA_INSIGHTS_MIC_WAV` as an alternative to local Windows speech synthesis.

```powershell
$env:GAIA_INSIGHTS_FIXTURE_FILE = Join-Path $env:TEMP 'gaia-insights-disposable-test.json'
$env:GAIA_INSIGHTS_WEB_URL = 'http://127.0.0.1:32470'
$tests = 'packages/backend-core/test/acceptance/insights'
node --import tsx "$tests/InsightsBrowser.acceptance.mts"
node --import tsx "$tests/InsightsTabs.acceptance.mts"
node --import tsx "$tests/InsightsScope.acceptance.mts"
# Use a new disposable fixture before each voice case.
# Add --expect-offer for an explicit timed commitment and a conditional control.
# --local-caller generates the input with Windows speech synthesis. The live call still uses the provider.
node --import tsx "$tests/InsightsVoice.acceptance.mts" --expect-offer
node --import tsx "$tests/InsightsBrowserVoice.acceptance.mts"
```

### Goal forecasts and spoken briefings

Use a fresh disposable owner from the `--voice` setup for **each** of these commands. Reusing a fixture can exhaust the alert budget or leave a prior goal. The first case links an existing commitment, edits estimates, reopens a milestone and checks the schedule and feedback controls at phone and desktop widths in both themes. It also checks invalid zones, overlapping shifts and stale revisions. It saves Tokyo hours and an overnight shift, verifies synchronization between Settings and Goals in two tabs, and changes the emulated device zone from Los Angeles to Paris. The forecast must reflect the shifts while the target stays fixed. The test restores UTC and the default week. It then injects a legacy offset into the disposable owner’s SQLite record, revokes Conversation recall, and verifies that correcting the zone resumes forecasting. Set `GAIA_INSIGHTS_CAPTURE` to an existing private directory to save screenshots.

```powershell
node --import tsx "$tests/HorizonBrowser.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsBrowserVoice.acceptance.mts" --briefing
node --import tsx "$tests/InsightsBrowserVoice.acceptance.mts" --spoken-reply
```

The two voice cases exercise the managed provider using a synthetic microphone. Append `--companion` to either command to turn on AI Companion in the regular call and check that the animation renders before the first utterance. Both require a quiet Fresh call with no offer and a regular call with an invitation. The first accepts by clicking the control. The second sends a synthesized “Read my briefing” through the call. The browser checks the verified test item and speech synthesis start and end events. A successful HTTP response alone is insufficient. Headless playback does not measure physical speaker output.

Start a clean fixture with `--semantic` to run the following optional reviews. The semantic case sends a synthetic text turn and embedding queries to the configured provider. It checks the difference between keyword search and a paraphrase, verifies a model reservation, changes the source chat to Fresh and confirms withdrawal. Only the marked disposable SQLite fixture is eligible for the simulated dates.

```powershell
node --import tsx "$tests/InsightsReview.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsBrowserReview.acceptance.mts" --disposable-owner
```

### Discussion and delivery controls

Run against a fresh disposable owner with a positive server model ceiling, the React app and a synthetic inbox item. The first command checks authentication, revision conflicts, server clamping, a saved zero limit, inbox-only delivery and cancellation. It opens one unsent draft. Add `--send` to send the edited synthetic message to the configured provider and verify that the quotation stays out of memory learning. The scope check uses real model calls and checks project and assistant draft routing. Use a separate fixture if the earlier test changed the budget.

```powershell
node --import tsx "$tests/InsightsDiscussion.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsScope.acceptance.mts" --discuss
```

### Approved actions

Use a **new disposable fixture for each command** below. The default case approves local resources for the test owner and checks duplicate confirmation. The other cases reject the operation or dismiss the source while approval is pending. They must leave no linked resource. Each case uses real model calls.

```powershell
node --import tsx "$tests/InsightsAutomation.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsAutomation.acceptance.mts" --disposable-owner --reject
node --import tsx "$tests/InsightsAutomation.acceptance.mts" --disposable-owner --withdraw
node --import tsx "$tests/InsightsAutomation.acceptance.mts" --disposable-owner --single create_reminder --reschedule
```

To isolate an operation, append `--single create_watcher`, `--single create_reminder` or `--single create_workflow_draft`. The reschedule case approves a reminder 15 minutes before a deadline, then uses two additional regular chats to move and cancel the commitment. It checks both review cards and verifies that exactly one task remains at its approved time. Run browser and managed voice on separate fresh fixtures to give each one a free interruption slot.

Use a newly started fixture for `InsightsDelivery.acceptance.mts` to avoid sharing an interruption budget. Use another new fixture for `InsightsDelegation.acceptance.mts --disposable-owner`. The latter seeds one isolated task failure and requests a real model Run.

After each session, remove only the credential file you just created with `Remove-Item -LiteralPath $env:GAIA_INSIGHTS_FIXTURE_FILE`. Wait for the server's withdrawal check and automatic cleanup before reusing ports. Stop your development server when done.

## Missing-day clarification

Use a fresh, disposable loopback fixture with `--voice` for each test. The browser test also needs the React dev server and `GAIA_INSIGHTS_WEB_URL`. Optionally set `GAIA_INSIGHTS_SHOTS` to an existing private folder for screenshots. These tests use live provider requests and synthetic content. The managed call uses local Windows speech synthesis for its input.

```powershell
node --import tsx "$tests/InsightsDates.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsDateBrowser.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsDateVoice.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsDateRealtime.acceptance.mts" --disposable-owner
```

The tests check separate evidence, an expiry derived from the caller's or writer's date, and withdrawal. Text also checks Fresh exclusion and re-enrollment. Browser verification checks both source links. Voice verification checks audio and finalized captions within one call. Device speaker output needs its own check.

## Review and sync

Run `node --import tsx "$tests/InsightsVisits.acceptance.mts"` against a fresh loopback fixture and React. It needs an unreviewed item. This test checks header alignment against Knowledge, a narrow viewport, a read-only alert simulation, a review from another session, immediate WebSocket refresh, stale checkpoint rejection, preserved read state and detail revisions. Set `GAIA_INSIGHTS_SHOTS` to an existing private directory to save optional screenshots of the synthetic owner. Use a separate clean owner for voice so an earlier reservation cannot mask the result.

The PostgreSQL scheduler exercise submits concurrent acknowledgements. It expects exactly one success and a conflict, then verifies the next update survives worker replacement. During recovery it pauses and resumes a future local task while listing Watchers and reading catch-up, detail and alert previews. It deletes the test task at the end.

## Account controls, longevity and recovery

Run these against separate, newly started local fixtures with the memory worker running. The controls case needs Adaptive Identity and model-backed action previews. The browser case also needs the React fixture. Long-term tracking changes the synthetic enrollment date and seeds two large memory histories.

```powershell
node --import tsx "$tests/InsightsControls.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsControlsBrowser.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsLongTerm.acceptance.mts" --disposable-owner
```

Run the following independently from the repository root. The first compares ranking policies using synthetic preferences. The second needs Docker and uses disposable SQLite and PostgreSQL databases for migrations, worker concurrency and recovery. These measure controlled workloads. They cannot predict production throughput or confirm individual satisfaction.

```powershell
node --import tsx "$tests/InsightsPersonalization.acceptance.mts"
node --import tsx "$tests/InsightsUpgrade.acceptance.mts"
```

## Goals, investigations and feedback

Start a separate disposable owner for each run. The first exercise seeds synthetic learned commitments and eligible source records in the loopback database. It checks worker delivery to the inbox, goal matches, stale saves, grouped updates, consent boundaries, undo, reset and revocation. The browser exercise requires the matching React preview and a new owner. It checks both themes and narrow and desktop layouts. No private provider credentials are required for either.

```powershell
node --import tsx "$tests/InsightsContinuity.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsContinuityBrowser.acceptance.mts" --disposable-owner
```

## Situations and owner approvals

Start a new disposable fixture with `--voice --situation` to seed one goal and a possible link. Set the browser URL and fixture file as above. Run the cases in sequence. The browser changes settings revisions, while each read-only chat and speech check expects an unchanged revision.

```powershell
$tests = 'packages/backend-core/test/acceptance/insights'
node --import tsx "$tests/SituationsBrowser.acceptance.mts" --disposable-owner
node --import tsx "$tests/SituationsConversation.acceptance.mts" --disposable-owner
node --import tsx "$tests/SituationsConversation.acceptance.mts" --disposable-owner --voice
node --import tsx "$tests/SituationsConversation.acceptance.mts" --disposable-owner --realtime
```

Both speech cases synthesize the caller and inspect returned audio and captions. The same question should reveal the exact first step in a regular conversation and withhold it in a Fresh one. This does not test physical speaker playback.

For approval checks, use a separate fresh fixture **without** `--situation`. Run `node --import tsx packages/backend-core/test/acceptance/insights/SituationApprovals.acceptance.mts --disposable-owner`. It rejects one new goal, approves another, removes the association, approves linking the same item to the existing goal, and checks that no permissions changed. Use another empty fixture for `InsightsContinuity.acceptance.mts` to verify journal evidence on a supported proposal, acceptance, reversal and loss of consent. These checks incur live model usage.

## Independent resilience replay

From the repository root run the replay against in-memory SQLite.

```sh
node --import tsx packages/backend-core/test/acceptance/insights/InsightsResilience.acceptance.mts
node --import tsx packages/backend-core/test/acceptance/insights/InsightsResilience.acceptance.mts --two-years
```

The backend unit suite also runs the same deadline and recovery scenarios plus a 16-day version of the ranking comparison. The standalone run uses 64 simulated days per profile. Both exercise the production worker, account settings, memory rules, queue, ranking, reactions, and SQL repository. Only synthetic owner statements, external events, elapsed time, transport responses and client requests are supplied. No service, credentials or provider calls are required.

Run with `--two-years` for 730 simulated days per profile. The device check alternates the acknowledging device at 24 monthly checkpoints. The outage check isolates a failed source for seven days and verifies that stale events stay suppressed on recovery. These checks simulate devices and providers.

Each run emits one JSON report per line. The stability report pairs each learning run with a second run using the same arrival order and no ratings. Both items must reach the inbox each day. The owner prefers production failures and gives an incorrect rating on exactly half the days. The nine deterministic schedules cover paired arrivals, two previously unstable arrival seeds (2635 and 3455) and six separately shuffled arrival and rating sequences. A large apparent improvement under contradictory feedback can signal the same instability as a large decline.

The regression gates allow up to four decisions of drift for alternating errors and the square root of the number of days, rounded up, for shuffled errors. The longest unwanted streak can exceed the paired baseline by at most fourteen days. These are test tolerances for a single routine alert slot. They do not measure urgent delivery. After a genuine preference reversal the engine must at least match recency for that half of the run with at most seven unwanted alerts.

The situations check follows a reviewed milestone into a later visit. It requires matching source evidence before verifying a link, checks a similar title and another project separately, exercises exclusion, stale requests and withdrawal, and rejects unwarranted installation or failure-cause claims. Every SQL replay rejects duplicate persisted notification IDs. Retrying the same reservation after an interrupted write remains valid.

Run `InsightsBehavior.acceptance.mts --disposable-owner` with a separate local fixture to check opt-in, review, scoped scheduling, one-use investigation, reset and revocation against HTTP, the scheduler and Adaptive Identity. Use a fresh disposable owner for each acceptance script.

The clarification check plays four mixed ratings, waits for an evidence-backed question, and verifies no schedule change before acceptance. It checks routine holds, delivery during a release, undo, dismissal and unchanged account permissions.

Read the JSON reports separately.

- **Wording** checks twelve positive examples against exact UTC deadlines and twelve cases that should never schedule an interruption. Missed phrase numbers refer to the numbered order in `replay/Commitments.ts`. These include indirect phrasing to expose coverage limits. A second independently written set in `replay/Holdout.ts` adds 16 statements and 16 decoys. The unit suite requires all 28 exact times and zero false alerts across both sets. These are regression cases once used to improve the detector.
- **Delivery** checks competing project deadlines, edits and cancellation, source recovery, a notification store outage longer than 15 minutes, and a protected deadline with repeats. The expected total counts eligible in-app notifications, including authorized follow-ups. Separate fields show intentional holds and delays. A mismatch fails the run. The push probe distinguishes transport failure, unavailable endpoints, provider acceptance, client receipt and cross-device acknowledgment. It cannot establish delivery on a physical device.
- **Ranking** compares two ordinary items per day with one interruption available. The expected useful topic is set independently of ratings. The silent profile measures recency alone. Sparse and noisy profiles must at least match it, consistent dismissals must improve it, and explicit priorities must survive adversarial ratings. When the useful topic switches halfway through, the engine must follow the change and at least match the silent score overall. When every other rating is reversed, the score can lag the silent score by at most two decisions. These scores measure unwanted interruptions separately from missed deadlines.

## Deadline and delivery reliability

Use a separate isolated owner for each browser or API exercise. The scheduled reminder test waits for a one-time task to fire and verifies the rendered message and conversation. Identity, account and provider data are synthetic.

```powershell
node --import tsx "$tests/InsightsReliability.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsScheduledReminder.acceptance.mts" --disposable-owner
# Requires a configured OpenAI model for two synthetic follow-up conversations.
node --import tsx "$tests/InsightsReminderRevision.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsPlanning.acceptance.mts" --disposable-owner
node --import tsx "$tests/InsightsReliabilityBrowser.acceptance.mts" --disposable-owner
```

The 180-day personalization replay compares fixed ordering, short-lived feedback, seven-day feedback, 30-day opt-in feedback, stated priorities and a no-hold control. The opt-in run has a 90% usefulness gate. Stated priorities have a 98% gate. It asserts that urgent choices survive and remembered feedback never reduces useful deliveries versus the two baseline modes in each synthetic profile. This is a regression check. Measure real owner satisfaction separately.

## Activity in chat and voice

Use the disposable paths and ports above. For a blank Activity owner, start the fixture with
`--activity --voice`. Append `--responses` to use hosted Responses delegation on a separate
run. Hosted Responses uses the OpenAI model ID without the GAIA provider prefix. Set
`GPT_LIVE_RESPONSES_MODEL` to override it. This enables local planning and context references with preparation permissions.
No external write permissions are needed. The managed voice tests use a synthetic microphone.

```powershell
$tests = 'packages/backend-core/test/acceptance/insights'
node --import tsx "$tests/Insights.local.mts" --activity --voice
```

In the other shell, run these individually. Use a new fixture for each to avoid old titles,
pending reviews or an already spent interruption budget. `--listen` needs `OPENAI_API_KEY`
in the test shell to independently transcribe received audio. These cases use live providers
and can incur charges. Browser readout additionally requires the matching React preview.

```powershell
node --import tsx "$tests/ActivityConversation.acceptance.mts" --disposable-owner --lookup
node --import tsx "$tests/ActivityConversation.acceptance.mts" --disposable-owner --lookup --voice --listen
node --import tsx "$tests/ActivityConversation.acceptance.mts" --disposable-owner --lookup --realtime --listen
node --import tsx "$tests/RoutinePreview.acceptance.mts" --disposable-owner
node --import tsx "$tests/RoutinePreview.acceptance.mts" --disposable-owner --package-release
node --import tsx "$tests/InsightsBrowserVoice.acceptance.mts" --assignments --spoken-reply
```

The first three checks compare a private lookup with a Fresh request. The routine test
creates a completed timer, previews an explicit replacement date and uses a second Live call
to check the source. With `--package-release`, this test enables dependency investigations on
the disposable owner, verifies the public npm release of Express 5.0.1 and previews a read-only
check for Express 5.1.0. Neither variant may change assignments, saved drafts or routine use
counts during preview. The browser test checks a generic offer and local playback after acceptance.
Stop the fixture by removing its temporary credential file, as above.

### Cross-chat continuity and Fresh isolation

Start the disposable Activity and voice fixture above with a new owner. Use the same
`GAIA_INSIGHTS_FIXTURE_FILE` and provider configuration in the second shell. This test sends
synthetic text and audio to live providers and can incur charges. It needs no mailbox or
repository access.

```powershell
node --import tsx "$tests/ConversationContinuity.acceptance.mts" --disposable-owner --voice
```

The test supplies a correction in one conversation, asks in a second, verifies the returned
source against its original message, then asks again in Fresh. With `--voice` it also connects
two managed calls. The test transcribes received audio separately from the response captions
to check what the caller would hear. Omit `--voice` to run only the text and source checks.
Use `--voice --voice-only` only to repeat the audio checks against the same seeded owner.

The offline `MessageWindow.test.ts` suite covers the 100,000-message traversal, pin revisions,
stale references and access changes. `ConversationRecallMigration.test.ts` compares incremental
and full index results during edits, late voice inserts and interrupted publication.

### Known-answer continuation evaluation

Run each suite against its own disposable owner started with `--activity --voice --semantic`. It uses real model calls and embeddings for generated content. Avoid accounts containing user chats. Run the following in a second shell pointing at the fixture.

```powershell
$env:GAIA_CONTINUITY_TRIALS = '20'
node --import tsx "$tests/ContinuityEvaluation.acceptance.mts" --disposable-owner
```

Two additional modes use separate disposable fixtures. `--multilingual` runs eight questions without project identifiers. It verifies the final number and the exact corrected user message across Spanish, French, German, Japanese, Arabic, Portuguese, Chinese and Italian. `--compare` asks for both release dates in each topic group. It checks the two platform and date pairs, rejects extra citations and requires both original sources. The ordinary ambiguity test asks for only one date.

Use `--holdout` on a separate fixture for alternate questions including Spanish and French. Use `--cold` to include the initial indexing delay in the search. The normal run reports initial readiness separately. The default five topic groups run 30 checks. Twenty groups run 60. Each run records latency, tool count, grounding, correction, ambiguity and isolation outcomes. Any failed check exits nonzero. The assertions use controlled expected values and source IDs. They do not measure the quality of open-ended conversation, and failures such as a clarification without a question mark require inspection. If a provider request fails, keep that result separate from answer quality.

### Managed WebRTC on GPT-Live

Use a disposable LiveKit instance. Set `VOICE_MEDIA_LIVEKIT_API_URL`,
`VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL`, `VOICE_MEDIA_LIVEKIT_API_KEY` and
`VOICE_MEDIA_LIVEKIT_API_SECRET` in the fixture shell. Keep secrets out of logs.
Start a new fixture and run the second command in the test shell after it is ready.

```sh
node --import tsx "$tests/Insights.local.mts" --activity --voice --webrtc
node --expose-gc --import tsx "$tests/ActivityConversation.acceptance.mts" --disposable-owner --lookup --voice --webrtc --listen
```

Append `--azure-live` to both commands to use the configured Azure deployment.
The fixture disables WebSocket media fallback. This verifies the GAIA conversation
and its Fresh counterpart through the media worker. The direct SDK bootstrap checks
use a separate provider session without Activity tools.

### Cross-provider voice checks

Start `Insights.local.mts --activity --voice` with the optional flags below. The fixture
uses `OPENAI_API_KEY` for managed voice and synthesis. These checks send synthetic audio
to the chosen services. They use no private conversation data.

| Provider | Fixture flag | Acceptance profile | Environment |
| --- | --- | --- | --- |
| OpenAI | None | `openai` (default) | `OPENAI_API_KEY` |
| Azure OpenAI | `--azure` | `azure` | `AZURE_REALTIME_WSS_ENDPOINT` and `AZURE_REALTIME_WSS_ENDPOINT_KEY` for the same resource. Set `AZURE_REALTIME_DEPLOYMENT` when the GPT-Realtime-2.1 deployment has a custom name. |
| Google AI | `--google` | `google`, `google-3.8`, `google-thinking` | `GOOGLE_AI_API_KEY` |
| Vertex AI | `--vertex` | `vertex` | `VERTEX_PROJECT`, `VERTEX_LOCATION`, `VERTEX_REALTIME_LOCATION` and a valid `GOOGLE_APPLICATION_CREDENTIALS` file |
| xAI | `--xai` | `xai`, `xai-thinking` | `XAI_API_KEY` |

```powershell
node --import tsx "$tests/ActivityConversation.acceptance.mts" --disposable-owner --lookup --realtime --voice-first --profile=google --listen
node --import tsx "$tests/TrackingControl.acceptance.mts" --disposable-owner --realtime --profile=xai
```

The first command asks GPT-Live about a synthetic assignment, ends that
call, then asks in a separate provider conversation. With `--listen`, the lookup requires
the complete title in the regular reply. It uses a second independent transcription
if the first misses the title. For Fresh, both transcripts must omit the private title.
To save verified audio, point `GAIA_ACTIVITY_AUDIO_CAPTURE` to an empty, private directory
outside the repository. The script writes `managed.wav` or `realtime.wav` for regular
calls and `managed-fresh.wav` or `realtime-fresh.wav` for Fresh. It never overwrites a capture.

The tracking case checks an exact in-app
decision for a read-only timer, first starting and then pausing it. Use `--reject`
to exercise denial instead. A model that fails to request the control is a failed scenario.
Inspect the current assignment revision before repeating it.

## Interpreting results

The paired ranking replay uses four synthetic owners with one interruption per available day. Each owner has 180 days, 17 held days and 163 selections. A selection counts as useful when it matches that day's hidden preference or selects an urgent item. The test alternates which ordinary item is newer, checks the urgent choices separately and allows negative feedback on two out of three days. The stated-preference run supplies a recognized preference record three days after a change. It does not test recognition of arbitrary text.

Report this metric as useful selections out of 652. It does not measure detection recall, successful push delivery or whether the owner read an alert. The SQL lifecycle suite separately covers competing Personal and project alerts, enforced limits, acknowledgments and retries.

The managed voice exercise checks the caller transcript, response audio and memory attribution. The browser exercise checks one generic announcement, playback events and Fresh suppression in a muted browser. Neither proves physical speaker output. Use separate native device checks for audible speech, accessibility, background handling, deep links and OS push. Provider sandboxes, signed push delivery, simultaneous device testing and independent held-out incident sets are separate release checks.

### Azure GPT-Live acceptance

For an isolated owner, supply the existing OpenAI test key for synthetic speech, grading
and backend tasks plus the Azure resource settings from the Live voice operations guide.
Pass `--activity --voice --azure-live` to `Insights.local.mts`. Wait for readiness,
then run `ActivityConversation.acceptance.mts --disposable-owner --lookup --voice --listen --azure-live`
with the same `GAIA_INSIGHTS_FIXTURE_FILE`. This checks title readback and Fresh exclusion.
To exercise cold voice discovery, start the disposable backend without opening a client.
Add `--overlap-voices` to the acceptance command. It lists speech voices concurrently with
reading the active session and keeps the normal 30-second HTTP limit. If the read times
out, check API responsiveness separately from the media worker and the returned audio.
Use `RoutinePreview.acceptance.mts --disposable-owner --azure-live` for a read-only
preview and a second call. The existing `--azure` fixture flag targets legacy Realtime.
