# GAIA Kubernetes Acceptance

This opt-in harness validates the standalone and distributed backend profiles on
an isolated Docker Desktop Kubernetes cluster. It never targets a context other
than the explicitly supplied context and deletes only namespaces labeled
`app.kubernetes.io/managed-by=gaia-acceptance`.

## Image

Docker Desktop Kubernetes uses a separate containerd image store. Publish an
already-built backend image to the Docker Desktop loopback registry:

```powershell
$image = powershell -NoProfile -ExecutionPolicy Bypass -File `
  scripts/publish-kubernetes-acceptance-image.ps1 `
  -SourceImage gaiaframework-backend:distributed `
  -Tag (git rev-parse HEAD)
```

The publisher creates or reuses `gaia-acceptance-registry` on port `5000`.
Kubernetes reaches it through Docker Desktop's built-in registry mirror as
`localhost:5000`.
The full source commit is required because distributed chart validation rejects
mutable and abbreviated image tags. If `-Image` is omitted from the harness, it
derives `gaiaframework-backend:<full-source-commit>` and expects that image to
already exist locally.

## Stages

```powershell
yarn test:kubernetes-acceptance -Stage Preflight -Image $image
yarn test:kubernetes-acceptance -Stage StandaloneRaw -Image $image
yarn test:kubernetes-acceptance -Stage StandaloneHelm -Image $image
yarn test:kubernetes-acceptance -Stage StandaloneCombined -Image $image
yarn test:kubernetes-acceptance -Stage DistributedHelm -Image $image
yarn test:kubernetes-acceptance -Stage DistributedFaults -Image $image
yarn test:kubernetes-acceptance -Stage All -Image $image
```

Pass `-LogLevel debug` to run the same scenarios with debug logging. The
sanitized summary records the selected level so timing evidence from `info` and
`debug` runs cannot be confused.

Standalone namespaces are removed after evidence is captured. Distributed GAIA
is retained by default in the acceptance-owned `gaia-distributed-acceptance`
namespace; pass `-KeepDistributed $false` for a transient run. The harness does
not target historical or Argo-managed GAIA namespaces. Sanitized reports are written to a
new timestamped directory under `out/kubernetes-acceptance/`, which is ignored by Git. An
explicit `-ReportDirectory` must be empty so evidence from separate runs cannot be mixed.
Each summary records the base commit, whether the source tree was dirty, and the exact
container image ID.

`All` performs image preflight, raw SQLite and Helm standalone compatibility,
a combined PostgreSQL/Redis standalone deployment with memory queues and inline
workers,
distributed installation and HPA scaling, and the distributed routing,
media-registry/delivery, rate-limit, worker-loss, Redis-loss, and rolling-restart
fault suite. The distributed media check executes a real image-bearing Run,
verifies Library registration and signed byte delivery, rejects deletion while
the media is referenced, and audits durable JSON for forbidden inline or
storage-coordinate representations. The
summary records the source state and exact image identity, Kubernetes and tool versions,
node identities, timing, and the names of all payload-free evidence files.

The deterministic model fixture is acceptance-only. GAIA reaches it through the
production LM Studio provider, but the fixture does not expose arbitrary code,
network access, or tools. Real-provider smoke testing remains a separate,
opt-in check.

Each API verification also requests a bounded 1,000-delta deterministic stream.
The verifier requires exact delta counts and strictly increasing Run sequences,
then records first-delta, total, and SSE inter-arrival p50/p95/p99 timings in the
sanitized acceptance report. No generated content is retained in that report.

The fixture advertises only `lmstudio/gaia-acceptance`, and the acceptance
Secret configures that model as GAIA's default. Browser clients reconcile a
persisted model preference against the current backend catalog, so a model
selected while connected to another GAIA environment cannot be submitted
silently to this fixture. The API also rejects an unavailable explicit Run
model before persisting the trigger message or durable Run.

### Exercise a VM-backed Computer through the deployed UI

In a disposable Computers installation, configure the Azure Responses provider
to use the private deterministic fixture and select that model in chat. The
fixture supplies the model's tool calls. The deployed GAIA API, worker, guest,
browser and storage handle those calls normally. The regular Kubernetes harness
stages do not provision a Computer or run this browser journey.

Use two ordinary signed-in owners with separate assigned Computers. In Settings
enable the workspace file and GUI functions and the approval calculator used by
the fixture. For file publication also enable `workspace_artifacts_publish`.
Use a fresh UUID for each request nonce.

| Message to send in the test chat | What to verify |
| --- | --- |
| `GAIA-K3S-QA <signed-in-owner-uuid> <nonce>` | Select the intended Computer first. At the approval, open Desktop and take control. Click the blue button and type `K3s-QA` into Review notes. The remote button turns green and the input indicator turns pink for those exact six characters. Return control before approving. |
| `GAIA-K3S-READ <signed-in-owner-uuid> <new-nonce> <original-workspace-uuid>` | After stopping and waking the Computer, choose **Continue in chat** on its original workspace. The returned marker must equal `gaia-retained-<original QA nonce>`. Verify the same Computer and DATA disk independently. |
| `GAIA-K3S-FILE <signed-in-owner-uuid> <nonce>` | On the selected Computer, download the returned artifact as its owner. Compare the bytes to the UTF-8 encoding of `gaia-retained-<nonce>` with no trailing newline. Verify that the other owner cannot access the artifact metadata. |

Repeat the desktop journey on each enabled transport through the actual
ingress. Verify that both owners see new frames, can hand control back and
cannot access the other's workspace. With a viewer active in one tab, sign
out in a second tab and verify that video stops and protected desktop requests
require a new sign-in. If the owner held control at sign-out, sign back in,
reclaim the desktop and return control before approving. Record which guest,
backend image, transport and storage service each result exercised.

## Isolated voice hosting

Use a run-specific namespace prefix with the opt-in `VoiceDistributed` stage and supply both
`-Image` and `-MediaImage` from the existing localhost acceptance registry by digest.
`VoiceVerify` rechecks a retained installation. `VoiceFaults` checks worker recovery during an
active deterministic Run, rolls API/ordinary-worker/media workloads, verifies all PVC identities
and unique per-volume sentinels, and repeats API/routing/TLS checks. Use the same namespace prefix
as the retained `VoiceDistributed` installation and a new empty report directory. These stages
do not run as part of `All`. A deterministic active Run does not prove a live provider call survives
a rollout; qualify that separately. No Argo application is changed by these local Helm stages.

The voice stage reuses disposable PostgreSQL, Redis, object storage and deterministic-model
fixtures. It installs two APIs, two ordinary workers and two media workers through the backend
chart, with media-only credentials and a private test CA covering individual worker DNS names.
It verifies API/routing behavior and authenticated TLS channel readiness. This is infrastructure
qualification; it does not count as a real GPT-Live provider or physical-audio test.

Docker Desktop's mirror may reject an uncached digest while accepting its local tag. The
preflight warms both nodes with run-specific tags and verifies their resolved immutable
identities before the digest-pinned workload is installed. It does not modify registry settings
or shared image tags. Reports and private generated credentials remain outside Git.

### Real-provider call during an image upgrade

`VoiceLiveUpgrade` is an explicit paid-provider stage, excluded from `All`. Use an existing idle
`vc<digits>-voice-acceptance` namespace, a different complete-backend candidate image from the local
registry pinned by digest, and a generated mono 24 kHz PCM16 WAV fixture. Prewarm and verify the
candidate digest on both Docker Desktop nodes as described above. The stage refuses to start while
the acceptance database has active voice leases.

```powershell
./packages/backend-core/test/acceptance/kubernetes/Invoke-GaiaKubernetesAcceptance.ps1 `
  -Stage VoiceLiveUpgrade -Context docker-desktop -NamespacePrefix vc20260922 `
  -Image localhost:5000/gaia-voice-matrix-backend@sha256:<candidate-digest> `
  -MediaImage localhost:5000/gaia-voice-matrix-media@sha256:<media-digest> `
  -LiveCredentialFile C:/private/gaia-provider.env `
  -MicrophoneFixture C:/acceptance/synthetic-english.wav `
  -ReportDirectory C:/acceptance/upgrade-run-001
```

The credential file needs `OPENAI_API_KEY`, `AZURE_FOUNDRY_PROJECT_ENDPOINT` and
`AZURE_FOUNDRY_PROJECT_API_KEY`. Keep it and all reports outside Git. The stage temporarily updates
only the acceptance provider secrets, preserves signing/owner credentials, and restores the original
secret data in `finally`, followed by a rollout. It leaves the upgraded API/ordinary-worker image and
the synthetic conversation/recordings for inspection. PVCs are retained. Supply `-MediaImage` to
upgrade the native media pods during the call too; omit it to preserve their image. At least one
selected workload must change image. The media-only upgrade may retain the already qualified API image.
This command changes deployment images directly; it is not a Helm reconciliation or Git-driven Argo test.

The protocol client records real audio before and after the upgrade, recovers the same session with a
new epoch/generation, closes it durably, and checks saved recordings and unchanged PVC identities.
It does not execute tools or prove physical headset continuity. Review `result.json`, retained events,
recording metadata, source/image identities and cleanup results; do not count a reconnect-only retry
against an unchanged image as a rolling upgrade.

Add `-LiveKitCloud` to exercise real Cloud RTC audio rather than WebSocket PCM. The credential file must also provide `LIVE_KIT_WEBSOCKET_URL`, `LIVE_KIT_API_KEY` and `LIVE_KIT_API_SECRET`; the URL must be a secure LiveKit Cloud endpoint. The launcher supplies `--expose-gc` for the native test caller. This mode explicitly negotiates WebRTC and refuses a Ready event without a media grant.

Cloud audio evidence counts decoded PCM samples above a small silence threshold. A brief recovered reply need not contain a full second of non-silent speech: the test requires at least 50 ms of audible PCM, then durable close and recordings from both epochs. Reports retain the measured counts. This proves audio delivery, not intelligibility or complete headset playout. WebSocket byte counts and Cloud non-silent counts have different meanings and must not be compared as equivalent durations.
