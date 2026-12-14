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

The 180-day personalization replay compares fixed ordering, short-lived feedback, remembered feedback, stated priorities and a no-hold control. It asserts that urgent choices survive and remembered feedback never reduces useful deliveries versus the two baseline modes in each synthetic profile. This is a regression check. Measure real owner satisfaction separately.

## Interpreting results

The managed voice exercise checks the caller transcript, response audio and memory attribution. The browser exercise checks one generic announcement, playback events and Fresh suppression in a muted browser. Neither proves physical speaker output. Use separate native device checks for audible speech, accessibility, background handling, deep links and OS push. Provider sandboxes, signed push delivery, simultaneous device testing and independent held-out incident sets are separate release checks.
