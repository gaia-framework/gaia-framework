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
