---
title: Passkey Metadata Catalog
---

# Passkey Metadata Catalog

GAIA keeps passkey display metadata in its own database instead of depending on live third-party lookups during normal user requests.

## What Is Stored Where

Per-user passkey state lives in `user_authenticators`.

- `nickname` is saved on the user authenticator row
- `aaguid`, `deviceType`, `backedUp`, `transports`, and `signCount` are saved on the same row

Shared authenticator metadata lives in `passkey_aaguid_catalog`.

- friendly authenticator names
- curated fallback vendor names for common authenticators
- generic authenticator icons from FIDO metadata statements when available
- provider logos from the FIDO Convenience Metadata feed when available
- cached raw FIDO metadata blobs used to build GAIA's local catalog

Sync state lives in `passkey_aaguid_catalog_sync_state`.

- last successful sync time
- current blob serial
- cached `ETag`
- next update time from FIDO MDS when available
- last attempted sync time
- last sync error per source when a fetch fails

GAIA keeps one sync-state row per upstream source.

- `fido-mds3` tracks the signed FIDO Metadata Service blob
- `fido-convenience` tracks the Convenience Metadata feed used for friendly names and display assets

## Runtime Behavior

GAIA resolves passkey labels from the local database only.

- nickname wins when the user sets one
- otherwise GAIA shows the synced authenticator name when available
- if metadata is missing, GAIA falls back to a generic passkey label
- a small built-in override layer covers common authenticators such as Windows Hello and 1Password even before the first successful sync, and still applies when metadata ingestion is disabled entirely

For images, GAIA keeps both generic and theme-specific assets.

- `providerIcon` stores a generic authenticator icon, typically from the main FIDO metadata statement `icon`
- `providerLogoLight` and `providerLogoDark` store theme-aware display logos when the Convenience Metadata feed provides them
- frontend selection prefers the theme-matched convenience logo first and falls back to `providerIcon`

This means GAIA account settings stay deterministic even if FIDO services are unavailable.

GAIA also keeps the raw WebAuthn `transports` values on each user authenticator record, but the UI intentionally translates them into product wording instead of exposing protocol terms directly.

- `internal` is shown as `Built into a device`
- `hybrid` is shown as `Nearby device`
- `usb` is shown as `USB security key`
- `nfc` is shown as `NFC security key`
- `ble` is shown as `Bluetooth security key`

That wording is intentional.

- `internal` means the authenticator is platform-bound or device-integrated, such as Windows Hello, Touch ID, or a device-backed passkey
- GAIA does **not** show `This device` because that would imply the label refers to the device the user is currently viewing settings from, which may not be true later
- `hybrid` means the passkey can be approved through a second nearby device, commonly a phone assisting a sign-in on another machine through a cross-device WebAuthn flow
- `Nearby device` is the product wording because it describes the user-visible behavior more clearly than the protocol term `hybrid`

The built-in catalog is not a second source of truth that competes with the database. It is a curated fallback layer.

- runtime DB entries win over built-ins when both exist
- built-ins fill naming gaps before the first sync or during upstream outages
- when metadata sync is disabled, built-ins can still label a few common authenticators without writing metadata into the database

## Sync Sources

GAIA syncs from two FIDO sources:

- FIDO MDS3 for signed authenticator metadata statements
- FIDO Convenience Metadata Service for friendly names and provider logos

GAIA treats those as ingestion sources, not request-time dependencies.

That split matters for images.

- the main MDS statement may contain a single generic `icon`
- the Convenience Metadata feed is the better source for polished UX assets like light and dark logos
- GAIA stores both so the UI can fall back gracefully instead of picking one source exclusively

## How Sync Runs

GAIA runs passkey metadata sync through the maintenance task system.

- the maintenance task `auth.passkeyMetadataSync` is enabled by default
- `maintenance.hostMode: inline` is the default
- set `maintenance.hostMode: dedicated-worker` when you want a separate maintenance worker process
- the maintenance loop still respects the global maintenance interval, which defaults to hourly
- Redis is optional and only adds cross-process locking when multiple app instances might try to run the same maintenance task

Maintenance does **not** turn passkey metadata sync into a BullMQ queue job.

- maintenance is an in-process interval loop
- on each cycle it runs enabled maintenance tasks directly
- `maintenance.hostMode` decides whether that loop should live inline in the API process or in a dedicated maintenance worker process
- Redis locking is only used to avoid duplicate execution across multiple processes; it is not required for the maintenance loop to function

If you want to override the default, set the host mode explicitly.

- set `maintenance.hostMode: inline` to keep maintenance inside the API process
- set `maintenance.hostMode: dedicated-worker`
- run the dedicated maintenance worker for steady-state execution
- keep Redis enabled if you want cross-process coordination across multiple nodes

The main config keys involved are:

- `maintenance.enabled`
- `maintenance.hostMode`
- `maintenance.runOnStartup`
- `maintenance.intervalMs`
- `maintenance.lock.enabled`
- `maintenance.tasks.auth.passkeyMetadataSync.enabled`

### Runtime Flows

The sync currently runs through these flows:

1. Default API flow.
	With the default config, `maintenance.hostMode` is `inline` and `maintenance.runOnStartup` is `true`, so API bootstrap starts the inline maintenance host, runs passkey metadata sync once on startup, and then checks again on each maintenance interval.
2. Dedicated maintenance worker flow.
	If `maintenance.hostMode` is `dedicated-worker`, the API process does not host the maintenance loop. In that mode, the standalone maintenance worker owns the same `auth.passkeyMetadataSync` task and runs it on startup and on each maintenance interval.
3. Manual operator flow.
	Operators can force a sync immediately with the backend metadata sync script, which is useful for priming or refreshing the catalog outside the normal maintenance cadence.
4. Request-time read flow.
	Passkey enrollment, sign-in, verification, and settings reads do not trigger live upstream sync. Those flows only resolve metadata from the local catalog and built-in fallbacks.

This uses the same starter pattern as the scheduler, but not the same placement decision.

- bootstrap may call the inline host starter
- the starter checks the effective host mode at runtime
- in dedicated-worker mode, the inline starter exits without starting the loop
- in inline mode, the API process owns the loop directly

GAIA already avoids unnecessary upstream traffic inside that hourly scheduler.

- the maintenance loop itself runs on `maintenance.intervalMs`, which defaults to `3600000` milliseconds, or once per hour
- FIDO MDS sync respects the signed blob `nextUpdate` timestamp
- Convenience Metadata uses `ETag` and `localCopySerial` checks so unchanged polls are cheap

So the practical cadence is:

- GAIA checks whether passkey metadata work should run once per maintenance interval
- MDS may be skipped entirely until its stored `nextUpdateAt` time is reached
- Convenience metadata may still be polled each interval, but unchanged responses are cheap because GAIA sends both `If-None-Match` and `localCopySerial`

## What The Sync State Rows Mean

The `passkey_aaguid_catalog_sync_state` table is intentionally kept.

- it prevents wasteful upstream downloads
- it lets GAIA resume incremental sync behavior across process restarts
- it records operational health for each source independently
- it gives operators something concrete to inspect when metadata looks stale

Each row represents one upstream source.

- `sourceKey = fido-mds3` stores the MDS blob number, cached `ETag`, and `nextUpdateAt`
- `sourceKey = fido-convenience` stores the convenience feed serial and cached `ETag`

Reading the sample rows you pasted:

- both sources have blob or serial `238`, so GAIA has synced source version `238` for each feed
- `fido-mds3.nextUpdateAt = 2026-04-01 04:00:00+00` means GAIA should skip a full MDS refresh until that time unless a forced sync is requested
- the convenience row has no `nextUpdateAt` because that feed does not provide the same signed next-update contract as MDS
- `lastAttemptedAt` shows when GAIA most recently tried each source
- `lastSuccessfulSyncAt` shows when that source last completed successfully
- `lastError` being null means the last attempt did not record a source-level error

Without this table, GAIA would lose its ETag, blob serial, next-update, and source-health memory on every restart.

You can also trigger a one-shot sync manually:

```bash
yarn workspace @gaia-framework/backend build
yarn workspace @gaia-framework/backend sync:passkey-metadata
```

That command bootstraps the backend runtime, downloads the latest metadata, verifies the FIDO MDS blob, and refreshes the local catalog immediately.

For application deployments:

- set `maintenance.hostMode` explicitly for production so maintenance placement is obvious from config
- keep the manual command for first-time bootstrap, repair, or debugging

## Configuration examples {#jarvis-config-examples}

Allow all authenticators while keeping metadata sync on:

```yaml
auth:
	webauthn:
		enabled: true
		rpId: jarvis.example.com
		origins:
			- https://jarvis.example.com
		authenticatorPolicy:
			mode: all
		metadata:
			enabled: true

maintenance:
	enabled: true
	hostMode: inline
	runOnStartup: true
	intervalMs: 3600000
	tasks:
		auth:
			passkeyMetadataSync:
				enabled: true
```

Disable all passkey authenticators by policy without deleting stored credentials:

```yaml
auth:
	webauthn:
		enabled: true
		rpId: jarvis.example.com
		origins:
			- https://jarvis.example.com
		authenticatorPolicy:
			mode: none
		metadata:
			enabled: true
```

Allow only a curated AAGUID set:

```yaml
auth:
	webauthn:
		enabled: true
		rpId: jarvis.example.com
		origins:
			- https://jarvis.example.com
		authenticatorPolicy:
			mode: allow
			allowedAaguids:
				- 08987058-cadc-4b81-b6e1-30de50dcbe96
				- bada5566-a7aa-401f-bd96-45619a55120d
		metadata:
			enabled: true

maintenance:
	enabled: true
	hostMode: inline
	runOnStartup: true
	intervalMs: 3600000
	tasks:
		auth:
			passkeyMetadataSync:
				enabled: true
```

Keep passkeys enabled but disable FIDO metadata ingestion, relying only on local built-ins and already-synced DB rows:

```yaml
auth:
	webauthn:
		enabled: true
		rpId: jarvis.example.com
		origins:
			- https://jarvis.example.com
		authenticatorPolicy:
			mode: all
		metadata:
			enabled: false
```

Run metadata sync from a dedicated maintenance worker instead of inline API hosting:

```yaml
maintenance:
	enabled: true
	hostMode: dedicated-worker
	runOnStartup: true
	intervalMs: 3600000
	tasks:
		auth:
			passkeyMetadataSync:
				enabled: true
```

## Relevant Config

WebAuthn metadata source settings:

- `auth.webauthn.authenticatorPolicy.mode`
- `auth.webauthn.authenticatorPolicy.allowedAaguids`
- `auth.webauthn.metadata.enabled`
- `auth.webauthn.metadata.locale`
- `auth.webauthn.metadata.mdsUrl`
- `auth.webauthn.metadata.convenienceUrl`

Maintenance task settings:

- `maintenance.enabled`
- `maintenance.hostMode`
- `maintenance.runOnStartup`
- `maintenance.intervalMs`
- `maintenance.tasks.auth.passkeyMetadataSync.enabled`

## Why This Shape

Credential-specific labels and shared authenticator metadata have separate ownership:

- user-specific labels stay attached to the credential that owns them
- shared AAGUID metadata stays normalized in one place
- FIDO remains the primary ingestion source
- GAIA still controls the runtime experience and can keep curated overrides where FIDO naming is missing or too awkward for product UI

## Authenticator Policy

GAIA can optionally restrict which authenticators may be used.

- `mode: all` allows any authenticator and is the default
- `mode: none` disables passkey usage through policy without deleting stored credentials
- `mode: allow` requires an explicit `allowedAaguids` list

This policy is intentionally AAGUID-based rather than vendor-name-based.

- AAGUIDs are the stable protocol identifier for policy decisions
- vendor and authenticator display names are metadata and may be missing, normalized differently, or changed upstream

The policy applies to enrollment and use.

- new passkey enrollment is blocked if the resulting AAGUID is not allowed
- passkey sign-in and step-up only accept authenticators allowed by policy
- if `mode` is `allow`, authenticators with missing or unknown AAGUIDs are treated as not allowed