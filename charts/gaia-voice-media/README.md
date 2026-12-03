# GAIA voice media workers

This is a worker deployment, not a second GAIA API or a LiveKit server. The API owns conversations,
Runs, tools and approvals. These workers own provider WebRTC, optional LiveKit room participation,
timed audio archival and recording recovery.

The chart provides a StatefulSet with stable per-worker DNS, a private headless Service, persistent
spool volumes, TLS sidecars, capacity/readiness probes, resource limits and graceful drain. Sessions
pin their control and audio sockets to the same worker; a generic load-balanced endpoint is unsuitable.

Use the `voice-media` digest from the GAIA platform release. Set `image.repository` to `ghcr.io/gaia-framework/voice-media` and `image.digest` to the full `sha256:…` value from its `containers.json`. When using the backend chart, set these under `voiceMedia.image`. You can also build the worker from the backend Dockerfile for your own registry.

```sh
docker build --target voice-media -f apps/backend/Dockerfile -t YOUR_REGISTRY/gaia-voice-media:TAG .
```

Qualify the image on the target Linux host and deploy by immutable digest. Supply the existing GAIA
media runtime ConfigMap, media-only credentials and a TLS certificate covering the individual worker names. The API
uses `voiceMedia.worker.mode: external`, those worker endpoints and the matching shared secret.
The worker waits for the required database schema; it does not run migrations or tool execution.

`gaia-backend` includes this chart as an optional dependency (`voiceMedia.enabled`). That is the
standard single-release installation. `infra/argocd/voice-media-application.example.yaml` remains an
independently managed deployment example; do not install both over the same resources.
It is a template with placeholders, not an active deployment. LiveKit is separately operated or Cloud
hosted; this chart does not install it. Local supervised mode does not need this chart.

See [voice operations](../../docs/docs/using-gaia/live/live-voice-operations.md) for the transport,
network, capacity, recovery and deployment qualification requirements.

See [hosting and ownership transfer](../../docs/docs/using-gaia/live/live-hosting.md) before moving an existing standalone release into the backend installation.
