# Browser audio qualification

Run the opt-in fixture from the frontend development server:

```sh
yarn workspace @gaia-framework/frontend dev --host 127.0.0.1 --port 4010
```

Open <http://127.0.0.1:4010/test/acceptance/voice-audio.html>. Use a free port; do not
stop another application's server to run this test. This fixture is outside the
production entrypoint and does not connect to the backend or an AI provider.

The fixture uses the real capture worklet, conversion hook and browser PCM player.
Capture comes from a generated oscillator; playback contains only zero samples.
It never opens the microphone, sends speech or plays an audible signal.

1. Run 30-second foreground checks at 48 kHz and 44.1 kHz. Compare `outputSeconds`
   with `convertedInputSeconds`, allowing floating-point rounding. A partial input
   frame may remain pending at Stop; `inputSeconds` includes that tail.
2. Select **Native recorder with 48 kHz synthetic microphone** and run 120 seconds.
   This uses the actual recorder hook and the browser's cross-rate MediaStream
   conversion. The test temporarily supplies its synthetic stream instead of
   `getUserMedia` during startup, then restores the original method. Expect a
   24 kHz capture rate in browsers supporting it, no offline conversions, and no
   capture or playback overload. A supported compatibility fallback may instead
   use the device rate and offline conversion.
3. Verify input/output durations, conversion latency, delivery gaps, queued playback
   and errors. Stop and rerun to check that the previous graph is released.

Save the rendered metrics and screenshot with browser/build revisions. Rebuilding
or hot-reloading source during a run invalidates that attempt. Foreground success
does not establish background-tab, CPU-pressure, physical-microphone or human-audio
quality; qualify those separately. Real calls still need the normal development
backend, voice worker, account and user readiness.

For real-call diagnosis, opt-in voice timing records sample counts, queue/conversion
timings, capture context state and playback overload snapshots. It does not record
PCM, message content or credentials. Audio backlog limits remain unchanged.

## Team inspection at compact widths

Use a disposable account and an isolated cookie jar. Open a synthetic team run with overlapping tasks,
a long task key, and a reviewed revision through **Inspect conversation**. Sign out in teardown.

1. Expand every task, **Worker timeline**, **Usage and allowances**, and **Peer messages** if available.
   At 320, 360, 390, 768 and 1120 CSS pixels, verify the dialog content has no horizontal scrolling.
   Long names must wrap and review timestamps must stay readable. Usage values should stack below
   their labels on compact screens.
2. Check decisions appear in time order, including multiple reviews of one attempt. Confirm the
   task total includes each attempt once. While an attempt is running, verify the timeline lists its
   status and leaves its duration unknown.
3. Select **Inspect attempt 2**. Verify the child is the revision, then go back to the parent run
   and the conversation.

## Chat and background companion

Use a disposable account with an isolated cookie jar. Sign out in teardown. Use synthetic text only.
Expressive mode can incur extra usage. Inspect request counts and response status without logging user data.

1. Verify the logo on New Chat. Open **Settings → AI Companion**. Try each motion style and replay.
   The preview should need no microphone, live session or model. Verify narrow, desktop and reduced motion.
2. With text and background off, send a long response request. The normal status should remain. Select
   **Activity** and **All activity**. From the first frame, verify one inline companion status,
   no separate running row or typing dots, and no companion decision request. Check the ordinary
   completed status and elapsed time after the character settles.
3. With **Expressive (AI)**, describe an achievement. Inspect the response to
   `POST /runs/{runId}/companion/decisions` and compare the cue with the canvas attributes. The request
   body should have no text, tool payload or history. Check a worried message in a different chat.
4. Leave the first chat immediately after the character appears, before three seconds have elapsed.
   Verify that the same canvas moves into the task panel. Check both narrow and wide screens. Dock,
   return, and dismiss without ending the run. Check that typing, page changes and tokens do not generate
   more dialogue requests. Test a voice call in the same session and check for a single character.
5. With **Key updates**, exercise a disposable read-only tool requiring approval. Check that **Review request**
   returns to the correct conversation without submitting the decision. Leave the request pending and
   confirm the same character stays with **Waiting for approval**. Dismiss it and verify both decision
   controls still work with the ordinary status. Confirm cancellation or failure is
   distinct from success. Repeat with the companion visible. Check that its left edge lines up with
   the tool and approval cards. Approve and watch the reply finish. The eyes should soften and the
   card should give way to one ordinary completed row without a final jump. With duration hidden,
   the card should close completely. Verify that short replies leave no persistent card.
6. Switch to an unconfigured account. Confirm the defaults, then return to the original account and
   check its saved choices. Verify **Reset to defaults** and that no new decisions follow withdrawal.
7. Save **Expressive (AI)**, **All activity** and automatic voice display. Turn off **Enable AI Companion**
   and reload. Verify no preview, in-call button, floating task, inline character or companion requests.
   Check the original running row, typing dots, approval controls and completed row. Re-enable the
   companion and check the saved choices. Switching off during a call must leave the audio connected.

## AI-directed voice companion

Use an isolated authenticated GAIA session and synthetic microphone input. Run these checks against a real frontend build and the configured backend. Both speech and AI reactions can incur provider usage. The [voice guide](../../../../docs/docs/core-concepts/live.md#ai-companion) explains the configuration.

1. In **Settings → Personalization → Realtime Voice**, choose a display. In **Settings → AI Companion**, select **Balanced**. Leave automatic display off. Connect a voice call and confirm that no companion request runs until you select **AI Companion**.
2. Share a breakthrough, ask for a comparison, then ask for three practical steps. Repeat in another language. Inspect the response from `POST /voice/sessions/{sessionId}/companion-direction` and the canvas attributes `data-reaction`, `data-mood`, `data-face`, `data-manner` and `data-delivery`. A brief acknowledgement may keep the hands still.
3. While speaking, switch between the conversation header and modal. The same canvas, mood, mute settings and session clock should continue. Interrupt a reply. A stale decision should never play over the caller.
4. Try worry followed by relief and an invitation to celebrate. An explicit request for a calmer or livelier manner should carry across ordinary replies. The saved preference starts each new call.
5. Hide the companion, continue the conversation and check that requests stop. Re-enable it and confirm that previously hidden captions are absent. A still image, system reduced motion or failed WebGL initialization should make no direction requests.
6. With the direction provider unavailable, check that speech continues and the interface reports the problem. No caption keyword matching should run. Hang up and sign out. Do not log real user transcripts.
7. During a connected call, navigate directly to Tasks. At a wide desktop width, use **Dock below navigation**, then **Float call**. At 320, 390, 768 and 1280 CSS pixels, check each icon-only button centers its SVG and the four media and hangup controls share a row in the minimized panel. Check the header before and after restoring, including the position of **End Call**. On narrow screens and in a second chat, ensure the panel sits below navigation and leaves the composer usable. Mute and restore the microphone, return to the same conversation, and verify one session and canvas. Minimize manually, visit a different chat, check draft isolation, then end from the panel.
8. Describe a breakthrough after a struggle. Watch `data-step` and `data-cue-id` alongside the rendered expression and gesture. If the model chooses a sequence, check its lead, bridge, main and settling phases as applicable. Interrupt during a gesture and confirm no remaining step replays.
9. Use a disposable, read-only task. Confirm activity requests send an empty caption list and no arguments. An approval prompt should show a return link without its contents. Check that only a completed run can trigger the completion status.
10. With synthetic preferences and identity enabled, opt in to personalization, start a second call, and verify scoped traits reach only dialogue decisions. Check a fresh chat, turn personalization off and sign out.
11. During a connected GPT Live call, confirm that **Recordings** follows **AI Companion** in the header and opens the saved audio view without toggling recording. Check mute feedback in both themes. Minimize mid-second and verify that the timer stays aligned when you return.

### Checking spoken interruptions on the live PCM path

Use the same synthetic microphone track for separate calls with the companion shown and hidden.
Include background noise, isolated keystrokes and a clear spoken change of topic during a long reply.
Use a disposable session. Keep raw sample capture outside the app and out of diagnostic logs.

- Check that the original voice is audible before, during and after the noise. If the reply finishes before the caller speaks, the interruption test is inconclusive.
- Measure from the first voiced microphone samples sent by the browser. Anchor the last voiced output samples to the browser's `voice.playback.report` counters. Include both the audio already queued at onset and the audio received afterward. The provider can send silent frames.
- Distinguish a visible turn toward the caller from the end of audio. Verify that the next reply addresses the new request and that no old gesture resumes. Ordinary speech can interrupt a reply without an explicit `voice.playback.clear`. Check for unexpected discards while connected separately from queue cleanup at hangup.
- Listen to the replay for clipping and test a physical microphone and speaker separately for acoustic echo.
