# Object Storage

GAIA uses object storage for durable message, Run, tool-display, approval, and realtime-audio media. The
storage target is private; clients receive time-limited URLs rather than
anonymous bucket access.

Before recognized media enters canonical messages, Run snapshots, queue payloads, non-delta Run
events, approval checkpoints, or tool displays, `ContentMediaService` stores the bytes and replaces
inline or temporary URLs with a server-authoritative `mediaId`. Provider input resolves that ID into
a bounded data URL only immediately before inference. Delivery resolves it into a temporary signed
URL only at API or SSE boundaries. Text and streamed text/reasoning deltas do not pass through media
processing.

## Media Registry And Library

The registry stores one Media record per durable media asset. It records the owner, type,
MIME type, size, content hash, origin, and private storage coordinates. Canonical content stores only
`{ type, mediaId }`; bucket names, keys, physical paths, signed URLs, and base64 are infrastructure
details and never enter durable Run or Message JSON.

`media_references` records which Messages, Run snapshots/events, approvals, tool invocations, and
connected-device events still depend on each item. Permanent deletion returns `409 media_in_use`
while any reference remains. Removing an item from the Library only clears its listing state and
does not remove bytes or break a Conversation. Generated media, uploads, Conversation attachments,
and connected-device captures are listed by policy; realtime recordings and intermediate tool
artifacts remain unlisted unless explicitly added later.

Clients use the authenticated `/media` API for pagination, filtering, fresh signed URLs, listing,
unlisting, and safe deletion. A delivery DTO contains `mediaId`, `url`, and `urlExpiresAt`; clients
refresh only the affected item when its URL expires. The storage provider supplies both the URL and
its authoritative expiration, so client metadata cannot drift from a filesystem capability or
Azure SAS token.

Workspace artifacts use origin `workspace_artifact` and retain a safe `fileName`. Their canonical
Message shape is `{ type: "file", mediaId }`; delivery additionally contains `url`, `urlExpiresAt`,
`fileName`, `mimeType`, and `fileSize`. Every Workspace artifact is served as a download, including
artifacts whose MIME type is image, audio, or video. Safe non-artifact image, audio, and video Media
retain inline delivery. Workspace output and its
`media_references` rows commit in one database transaction, so referenced artifacts cannot be
permanently deleted while a Workspace Run or Message still owns them.

<a id="personal-desk-storage"></a>

## Desk storage

[Desk](./integrations.md#desk) keeps private document text, contacts, drafts and
review details in encrypted SQL payloads in `integration_desk`. The database also holds searchable
metadata such as owner, kind, status and expiry. Preserve `integrations.oauthTokenEncryptionKey`
in a secret store. Configure every replica with that key, including after a database restore.

A completed private document is rendered on demand for its owner. The
[download endpoint](./integrations.md#developer-contract) returns an attachment with `no-store`.
It creates no Media record, bucket URL or workspace path. Restoring object storage alone cannot
recover these documents.

Pending reviews and read-only results expire after 24 hours. Saved private originals persist.
Most terminal receipts expire after seven days. Listing the Desk removes expired rows for the
owner except those still `dispatching` or `unknown`. Follow the
[recovery procedure](./activity-recovery.md#recover-a-desk-action) for unresolved writes.

## Message Media Lifecycle

Message media deliberately has different request, canonical, delivery, and model-input shapes.
These are separate trust boundaries, not interchangeable DTOs.

Clients may submit new bytes through a URL or data URL:

```json
{
  "type": "image",
  "url": "data:image/png;base64,..."
}
```

They may also reuse an existing item they own:

```json
{
  "type": "image",
  "mediaId": "018f..."
}
```

Before the user Message and Run execution snapshot are committed, GAIA validates and stores new
bytes and converts both request forms into canonical content:

```json
{
  "type": "image",
  "mediaId": "018f..."
}
```

That is the only media shape stored in Messages, Run snapshots, durable Run events, queue payloads,
approval checkpoints, and recognized tool displays. The owner write and its `media_references` rows
commit in the same database transaction.

At an authenticated Message, Run result, recovery, or SSE boundary, GAIA returns a temporary
delivery representation:

```json
{
  "type": "image",
  "mediaId": "018f...",
  "url": "https://temporary-delivery.example/...",
  "urlExpiresAt": "2026-08-10T18:00:00.000Z"
}
```

Clients render `url`, retain `mediaId`, and request a fresh Media DTO when the URL expires or fails.
They never save the delivery URL back into Message content. Immediately before provider inference,
the Run engine resolves supported canonical media into a bounded provider-compatible data URL in
memory. That provider representation is never cached, queued, emitted as a durable event, or
persisted.

The current LLM execution adapters support image input. Audio, video, and document records remain
valid durable Message and Library media, but submitting one as a user Run input fails with
`unsupported_media_input` before the trigger Message is stored. This explicit failure prevents an
adapter from silently omitting part of the user's request; provider-specific audio, video, or file
input can be added later behind an intentional capability contract.

Text-only Messages never require object storage. Required image, audio, video, or document input
fails before canonical persistence when storage is disabled or unavailable. Optional incidental tool
display media may be replaced with sanitized unavailable metadata, while explicitly requested input media
continues to fail closed.

## Ingestion Security

GAIA verifies media bytes before registration instead of trusting a request MIME type or remote
`Content-Type` header. The initial allowlist is JPEG, PNG, WebP, GIF, and AVIF images; MP3, WAV,
Ogg, AAC/M4A audio; MP4, WebM, and QuickTime video; and PDF, UTF-8 plain text, and Markdown
documents. Declared type mismatches, malformed base64, unknown binary data, and active HTML,
XHTML, SVG, XML, or JavaScript content fail with `422 invalid_media`.

Remote URL ingestion accepts only global-unicast IPv4 or IPv6 destinations. GAIA validates every
DNS answer, pins the validated address for the request, and repeats validation for each redirect.
Loopback, private, link-local, carrier-grade NAT, multicast, reserved, documentation, NAT64, 6to4,
Teredo, unspecified, and every IPv4-mapped spelling of those ranges are rejected.

Filesystem delivery serves safe image, audio, and video content inline. Documents and general files always use a
sanitized generated filename with `Content-Disposition: attachment`; Azure objects receive
equivalent disposition metadata. All delivery paths retain `nosniff`, private caching, bounded range,
ETag, and capability protections.

## Reference And Orphan Lifecycle

Before GAIA mutates object storage, it creates or claims an `upload_pending` Media row for the
deterministic bucket/key. The claim has a renewable database lease. The lease owner creates or
verifies the immutable object and then compare-and-sets the row to `ready`; stale uploaders cannot
complete or record failure after another process reclaims the lease. Concurrent callers either reuse
the ready row, wait for the active owner, or reclaim an expired lease. No database transaction remains
open while filesystem or provider I/O is in progress.

Media created for a pending Message, Run snapshot/event, approval, tool invocation, or device event
starts as `pending_reference`. The canonical owner write and `media_references` replacement commit in
one transaction, promoting attached media to `referenced`. Standalone uploads, generated Library
items, and connected-device captures are `independent` and are never treated as abandoned owner
writes.

The maintenance worker reclaims abandoned `upload_pending` rows only after the configured grace
period, only when their lease is absent or expired, and only after confirming no reference exists. It
deletes the deterministic object if present, so a crash after object creation but before the ready CAS
remains recoverable. It also reclaims `pending_reference` rows only after the grace period and after
transactionally confirming that no reference exists. It reclaims unlisted
`tool_output` and `realtime_audio` media after their final reference has been absent for that period.
Independent uploads, generated items, device captures, and deliberately unlisted Library media are
never deleted automatically. Storage deletion failures remain `deletion_pending` for the existing
retry worker.

The database is authoritative before object storage is changed. If the database is unavailable, no
upload starts. If a process stops during or immediately after an upload, the pending row retains the
exact location for lease recovery and maintenance reconciliation. Provider inventory against
registered bucket/key values is therefore a disaster-recovery audit for manual or out-of-band storage
mutations, not part of GAIA's ordinary correctness path. Never delete inventory differences without
an age threshold, a database comparison, and quiesced writers.

```dotenv
MAINTENANCE_MEDIA_ORPHAN_CLEANUP_ENABLED=true
MAINTENANCE_MEDIA_ORPHAN_CLEANUP_GRACE_PERIOD_MS=86400000
MAINTENANCE_MEDIA_ORPHAN_CLEANUP_BATCH_SIZE=100
MAINTENANCE_MEDIA_ORPHAN_CLEANUP_MAX_BATCHES_PER_RUN=5
```

## Configuration

Object storage is disabled by default. Choose `filesystem` for a simple
single-instance installation, Azurite for local shared-storage testing, or
Azure Blob Storage for production shared storage.

### Standalone Filesystem

```dotenv
BLOB_STORAGE_ENABLED=true
BLOB_STORAGE_PROVIDER=filesystem
BLOB_STORAGE_FILESYSTEM_ROOT=./data/blobs
BLOB_STORAGE_BUCKET_NAME=private
BLOB_STORAGE_DELIVERY_SIGNING_KEY=<stable-random-secret-at-least-32-characters>
BLOB_STORAGE_SIGNED_URL_TTL_SECONDS=3600
BLOB_STORAGE_UPLOAD_LEASE_DURATION_MS=120000
BLOB_STORAGE_UPLOAD_CONTENTION_WAIT_MS=30000
BLOB_STORAGE_UPLOAD_POLL_INTERVAL_MS=200
```

Relative roots resolve from `GAIA_FRAMEWORK_CONFIG_DIR` when it is set and
otherwise from the process working directory. GAIA creates and validates its
configured filesystem bucket during standalone initialization. `start:proxy`
also performs the same idempotent preparation before launching the backend;
ordinary `start` performs it as part of runtime initialization.

Files remain private under `<root>/<bucket>/<key>`. GAIA never exposes this
directory through static middleware. Delivery uses an expiring capability URL
under the configured public API root, such as
`http://localhost:3001/api/v1/media/content/:token` locally or
`https://api.example.com/v1/media/content/:token` behind a production proxy.
Set `PUBLIC_API_BASE_URL` to the complete externally visible API root when the
derived `API_BASE_URL + API_BASE_PATH` value is not public. GAIA never derives
this URL from the request `Host`. The token identifies the Media record and
contains no bucket, key, physical path, or credential; tampered or expired
tokens are rejected. The signing key must contain at least 32 characters and
remain stable across restarts.
Rotation invalidates existing URLs only; clients can request freshly resolved
messages or Media records to receive new URLs.

Filesystem storage is accepted only in `standalone` mode. Distributed API and
worker processes require Azure Blob Storage so every instance sees the same
object authority.

### Azure Blob Storage

Cloud mode accepts either a connection string or an account-name/key pair. Do
not configure both forms. The private container must already exist; GAIA checks
it during readiness but does not create production containers.

```dotenv
BLOB_STORAGE_ENABLED=true
BLOB_STORAGE_PROVIDER=azure
BLOB_STORAGE_BUCKET_NAME=private
BLOB_STORAGE_MAX_INPUT_MEDIA_BYTES=26214400
BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES=134217728
BLOB_STORAGE_MEDIA_FETCH_TIMEOUT_MS=30000
BLOB_STORAGE_UPLOAD_LEASE_DURATION_MS=120000
BLOB_STORAGE_UPLOAD_CONTENTION_WAIT_MS=30000
BLOB_STORAGE_UPLOAD_POLL_INTERVAL_MS=200
AZURE_STORAGE_MODE=cloud
AZURE_STORAGE_CONNECTION_STRING=<shared-key-connection-string>
# Or, instead of the connection string:
# AZURE_STORAGE_ACCOUNT_NAME=<account-name>
# AZURE_STORAGE_ACCOUNT_KEY=<account-key>
```

Choose exactly one Blob credential form. Deployments that also run the ACI runtime executor should use
`AZURE_STORAGE_ACCOUNT_NAME` plus `AZURE_STORAGE_ACCOUNT_KEY`; GAIA uses that same pair for Blob Storage,
Azure File Share operations, and the ACI volume mount without requiring a duplicate connection string.

GAIA currently requires shared-key authority because it mints short-lived SAS
URLs for individual objects. Connection strings using only a SAS token or
managed identity are rejected. Cloud endpoints remain native Azure HTTPS URLs.
The `BLOB_STORAGE_BUCKET_NAME` value is the Azure container name.

GAIA bounds media fetched for model input by both size and time. `BLOB_STORAGE_MAX_INPUT_MEDIA_BYTES`
applies to inline data, remote HTTP media, and stored objects resolved for inference.
`BLOB_STORAGE_MEDIA_FETCH_TIMEOUT_MS` bounds remote HTTP reads. These limits protect API and worker
memory without changing ordinary streamed text or reasoning delivery.

Generated videos from the Media Library and the chat video tool use
`BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES`, which defaults to 128 MiB. Individual
providers can impose smaller download limits. FLUX uses its resolution-specific
limit of 128 MiB, or 256 MiB for 4K.

### Local Azurite

Azurite emulates Blob Storage locally and requires no Azure subscription or
storage account. The repository Compose stack starts a pinned blob-only image:

```powershell
docker compose up -d azurite
```

For a fresh full-stack database, provide the one-time owner bootstrap values before starting the
stack. Do not commit them:

```powershell
$env:GAIA_COMPOSE_INITIAL_OWNER_EMAIL = "you@example.com"
$env:GAIA_COMPOSE_INITIAL_OWNER_PASSWORD = "<strong-local-password>"
docker compose up -d --build
```

After the owner is sealed in the database, later starts no longer use these values.

The pinned emulator is launched with `--skipApiVersionCheck` because the Azure
SDK can advertise a newer service version before Azurite publishes a matching
version table. GAIA still validates requests and responses normally; this flag
is never used with Azure cloud storage.

Configure a host process with:

```dotenv
BLOB_STORAGE_ENABLED=true
BLOB_STORAGE_PROVIDER=azure
BLOB_STORAGE_BUCKET_NAME=private
AZURE_STORAGE_MODE=azurite
AZURITE_BLOB_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1
AZURITE_PUBLIC_BLOB_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1
```

Users do not configure Azure credentials in Azurite mode. GAIA supplies the
documented emulator development credential internally. In Compose, the backend
uses `http://azurite:10000/devstoreaccount1` internally while signed browser
URLs use `http://localhost:10000/devstoreaccount1`. Only the origin is rewritten;
the account path, container, object path, and SAS query remain unchanged.

When an HTTPS reverse proxy or tunnel serves the frontend, the public endpoint
must use that same HTTPS origin while the internal endpoint continues to point
directly at Azurite:

```dotenv
AZURITE_BLOB_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1
AZURITE_PUBLIC_BLOB_ENDPOINT=https://gaia-development.example.com/devstoreaccount1
```

Proxy `/devstoreaccount1/` to the internal Azurite listener without changing
the account or object path. This keeps signed Media URLs inside the frontend's
`img-src 'self'` policy and avoids mixed-content failures. Do not add loopback
HTTP origins to an HTTPS deployment's CSP.

`yarn workspace @gaia-framework/backend start:proxy` runs an idempotent local
preparation step. It creates the configured Azurite container or filesystem
directory when absent. For Azurite it also installs CORS entries for configured
HTTP(S) application origins; wildcard origins are never added. An unavailable
target or insufficient permission stops local startup with a sanitized error.

Azure cloud containers remain externally provisioned. Azurite and filesystem
targets are development-owned and may be created by the preparation command.

## Docker And Kubernetes

The repository Compose file uses the named `azurite-data` volume and configures
the backend with the Azure adapter in Azurite mode. The simple host development
profile can still use filesystem storage. Container-local storage without a
volume is ephemeral and is not supported for durable media.

For Kubernetes, use a `ReadWriteOnce` PVC with one standalone replica. The
canonical Helm example is:

```bash
kubectl apply -f charts/gaia-backend/examples/filesystem-pvc.yaml
helm upgrade --install gaia-backend charts/gaia-backend \
  --namespace gaia --create-namespace \
  --values charts/gaia-backend/examples/values-standalone.yaml \
  --values charts/gaia-backend/examples/values-standalone-filesystem.yaml
```

Back up the configured root together with SQLite when point-in-time consistency
matters. A disk-full or permission failure makes readiness unavailable and
required media fails with the sanitized storage error; text-only Runs remain
available after the target recovers.

## Realtime Audio

Realtime audio deltas continue to stream directly to the connected client.
GAIA also spools each provider response locally, converts the complete PCM
stream to one WAV, and uploads that WAV once after the provider completes the
audio output.

The assistant message receives a canonical audio `mediaId` only after the
upload and Media registration succeed. Delivery responses resolve that ID to a
temporary URL. If storage becomes unavailable mid-session, live playback,
transcript, text, and the canonical assistant message remain available; GAIA
omits the unavailable attachment and records sanitized telemetry. Creating a
previously missing bucket cannot reconstruct recordings that were never
archived.

## Readiness

When storage is enabled, `/health/ready` validates endpoint reachability,
credentials, and configured bucket or container existence. A storage outage
returns `503` readiness while `/health/live` remains healthy. Readiness
recovers automatically when the target is available again.

Only the dependency name and `ready` or `unavailable` state are exposed.
Endpoints, object names, credentials, and provider payloads are not included.

## Deployment Provisioning

The distributed Compose fixture and Kubernetes acceptance environment run
Azurite plus GAIA's idempotent object-storage preparation command before normal
workloads. Production Azure containers must be provisioned by deployment
automation, not by API or worker pods. Production application credentials need
only the object permissions required by GAIA after provisioning.

## Troubleshooting

**Audit or remediate legacy inline media**

The read-only audit reports counts only and never logs stored payloads:

```powershell
yarn workspace @gaia-framework/backend content-media:audit
```

After provisioning object storage, run the explicit idempotent remediation command:

```powershell
yarn workspace @gaia-framework/backend content-media:remediate
```

Remediation covers canonical messages, Run snapshots and events, tool displays, and approval
records. Required media fails closed if it cannot be stored; optional tool-display media receives
sanitized unavailable metadata.

**Local preparation reports that Azurite is unavailable**

Verify Azurite is listening at the configured internal endpoint, then rerun
`start:proxy`. The preparation command does not launch the emulator.

**Readiness reports `object-storage: unavailable`**

Check network reachability, credential scope, and the exact configured bucket
or container name. Do not weaken the readiness check or enable anonymous
access.

**Filesystem storage is rejected at startup**

Confirm `runtime.deploymentMode` is `standalone`, the signing key contains at
least 32 characters,
and the root is writable by the backend process. Distributed mode requires a
shared provider.

**Moving between filesystem and Azure**

Stop writers, copy every object while preserving the exact bucket/key layout,
verify object counts and sample hashes, then change the provider configuration.
Database records intentionally remain provider-neutral and do not need a
migration. Do not switch providers before the copy is complete.

**A historical message has no audio player**

The referenced object is unavailable. GAIA retains the canonical text message
and omits only that audio attachment during hydration. Restore the object from
backup when possible.

**Pending media is not reclaimed on SQLite**

Use a build containing the normalized SQLite timestamp comparison. GAIA accepts both SQLite
`CURRENT_TIMESTAMP` strings and Knex epoch-millisecond values when applying the orphan grace cutoff.
Do not work around this by shortening the production grace period.
