# Hosted realtime-media storage acceptance

`yarn test:realtime-media-staging` explicitly invokes
`RealtimeMediaStorage.acceptance.ts`. It is a direct Node 24 TypeScript entry
point, not a default Mocha test. It requires the documented
`REALTIME_MEDIA_TEMP_STORAGE_*` provider, endpoint and credential environment values.
No credentials are inferred from the normal backend.

Use a disposable bucket or container. The check exercises real S3/Azure storage,
including multipart upload, abort and recovery receipts. Its synthetic object
names and cleanup semantics are unchanged from the former operational driver.
The separate `write` and `verify` recovery modes intentionally retain a probe
between invocations; clean up the owned staging environment afterward.

Local crash-boundary and simulated image tests belong in
`test/integration/storage/`; they require no hosted storage credentials. The
Compose bridge and Windows UDP setup remain in the root `scripts/realtime-media/`
directory because they configure supported development topologies.

## Real Azure upload acceptance

`AzureBlobUpload.acceptance.ts` protects the storage contract that an upload
reported as successful must contain remotely readable, unchanged bytes. It uses
the real framework adapter and SDK, checks blob properties and SDK download,
then independently checks signed HTTP HEAD/GET and SHA-256 hashes. It covers
legacy text/file/image/video upload methods, immutable buffer/file writes,
idempotent reuse, conflicting content and invalid credentials. Video methods
are checked for binary integrity, not codec/playback behavior.

This suite is opt-in and does not run in normal unit or integration CI. Provide
credentials for an existing private test container through the environment:

- `GAIA_RUN_AZURE_STORAGE_TESTS=true`
- `GAIA_TEST_AZURE_ACCOUNT_NAME`
- `GAIA_TEST_AZURE_ACCOUNT_KEY`
- `GAIA_TEST_AZURE_CONTAINER`

From `packages/backend-core`, using Node 24 and the root Yarn release:

```sh
yarn node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config --timeout 60000 test/acceptance/storage/AzureBlobUpload.acceptance.ts
```

The account key needs read, write, list and delete permissions. The suite never
creates or deletes a container. Each run uses fresh UUID prefixes, deletes only
its own blobs and verifies their deletion. Credentials and signed URLs are not
printed or committed. Unset the credential variables after running.

Provider-free regressions in `AzureBlobStorageService.test.ts` simulate a
resolved upload or a precondition conflict followed by a missing blob. Both
buffer and file writes must reject these false-success responses.

`RealtimeMediaStorage.acceptance.ts` separately protects staging-store
conformance and restart/recovery behavior; it is not part of this upload suite.
