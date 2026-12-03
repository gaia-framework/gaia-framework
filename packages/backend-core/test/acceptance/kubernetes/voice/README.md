# Live voice rolling-upgrade release gate

This opt-in gate exercises an existing isolated Kubernetes voice namespace through an actual pinned image upgrade and same-session recovery. It verifies provider audio before/after recovery, increased epoch/generation, finalized assistant/full-call recordings, and preserved PVC identities. WebSocket is the default; `-LiveKitCloud` uses real Cloud RTC with synthetic PCM. Neither mode proves physical microphone/headset audibility or uninterrupted speech.

Run through [the Kubernetes acceptance entry point](../README.md#real-provider-call-during-an-image-upgrade), which validates context/scope and invokes `VoiceLiveUpgrade.acceptance.ts`. `VoiceLiveUpgrade` is excluded from `All`. It requires explicit provider authorization, an idle acceptance namespace, a changed pinned API/media image, private credentials and a synthetic microphone WAV. Secret snapshots and resulting evidence belong outside Git. Temporary secrets are restored; the chosen upgraded image remains the target under test. Do not reuse production namespaces or interrupt existing leases.

Provider-free validation of response and recording evidence:

```powershell
# From packages/backend-core, using repository-required Node 24 and Yarn.
yarn node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/unit/kubernetes/voice/VoiceUpgradeEvidence.test.ts --reporter dot --exit
```

`VoiceUpgradeEvidence.ts` validates API object/identifier/recording/PVC shapes before they can satisfy evidence checks. Failed trials remain failed; cleanup failure sets a failing exit code. This suite must never be included in ordinary provider-free discovery because its entry point performs Kubernetes/provider operations.
