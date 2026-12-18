# Native media dependencies

This optional package loads native code only in the voice media worker. Ordinary API and Realtime
processes do not load its native bindings.

| Dependency | Version | License | Upstream and binary distribution |
| --- | --- | --- | --- |
| @roamhq/wrtc | 0.10.0 | BSD-2-Clause | https://github.com/WonderInventions/node-webrtc; platform packages published under @roamhq/wrtc-* |
| @livekit/rtc-node | 1.1.0 | Apache-2.0 | https://github.com/livekit/node-sdks |
| @livekit/rtc-ffi-bindings | 0.12.73 | Apache-2.0 | https://github.com/livekit/rust-sdks; platform packages under @livekit/rtc-ffi-bindings-* |
| werift | 0.29.4 | MIT | https://github.com/shinyoshiaki/werift-webrtc, including its third-party notices |
| libopus-wasm | 0.5.1 | MIT | https://www.npmjs.com/package/libopus-wasm, including THIRD_PARTY_NOTICES.md |

Video encoding invokes the system FFmpeg executable with libx264. Neither binary is
bundled in this npm package. Container distributions use the operating system packages.

Retain the packages' license notices when distributing binaries. WebRTC and native transitive
libraries have their own third-party notices. Yarn's generated lockfile pins the downloaded package
archives and checksums; this is integrity evidence, not a claim of independently audited binaries.

Run `yarn workspace @gaia-framework/voice-media-runtime qualify` on each deployment platform using
Node 24. The test sends synthetic non-silent audio through two native peers, checks resampling and
bounded LiveKit source initialization, and releases all resources. It does not contact OpenAI or
LiveKit. Provider and room connectivity require separate acceptance.

Linux qualification uses `scripts/Dockerfile.qualification` from the repository root. Use a glibc
Node image; the selected upstream prebuilt packages do not advertise musl support. Do not silently
replace the provider transport when native initialization fails.

## Node 24 shutdown requirement

The 0.10.0 native RTP receiver wrappers can crash during process teardown if their finalizers run
after the N-API environment is destroyed. GAIA's worker must run with `--expose-gc`, release all peer
handles, then call `disposeVoiceMediaRuntime()` once at process shutdown. It performs ten collection
passes separated by 100 ms so asynchronous native releases finish before Node tears down the
environment. This is outside the API process and the live audio path. A successful media callback
does not constitute a passing qualification: the process must also exit zero.

The failure was reproduced under Node 24.19.0 on Linux x64 and during a real Windows x64 provider
call. The bounded cleanup was then exercised successfully on both. See the dated repository journal
for evidence and remaining acceptance. Upstream context:
https://github.com/WonderInventions/node-webrtc/issues/35.
