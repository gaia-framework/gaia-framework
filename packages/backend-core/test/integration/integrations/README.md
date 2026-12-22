# Workspace integration tests

## PostgreSQL Desk recovery

The main CI workflow runs this suite against its disposable PostgreSQL service. For a local run,
set `GAIA_RUN_POSTGRES_DESK_TESTS=true` and point `POSTGRES_INTEGRATION_DATABASE_URL` to a disposable
PostgreSQL database where the test user can create schemas. From `packages/backend-core` run
`node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/integration/integrations/DeskPersistencePostgres.integration.test.ts`.
The fixture creates a unique schema, races two independent pools, verifies encrypted records and receipt
recovery, tests rollback and re-upgrade, then removes its schema. It does not contact a mail provider.

## Google Workspace recovery fixture

`GoogleWorkspaceRecovery.integration.test.ts` is opt-in because it starts and restarts a complete
backend subprocess. Set `GAIA_RUN_GOOGLE_RECOVERY_INTEGRATION_TESTS=true` and use the existing Mocha
runner from `packages/backend-core`:

```powershell
$env:GAIA_RUN_GOOGLE_RECOVERY_INTEGRATION_TESTS = 'true'
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/integration/integrations/GoogleWorkspaceRecovery.integration.test.ts --exit
```

Build first with `yarn build:backend-dependencies` from the repository root, using Node 24 or newer.
Do not clean a checkout whose compiled output is being used by another active qualification.
The fixture uses the compiled backend and the normal public
provider-extension/approval coordinator. It creates its own loopback ports, disposable SQLite database,
filesystem storage, signing keys and bootstrap owner, then signs in through the normal HTTP API.
Synthetic OAuth goes through start, PKCE exchange and callback; approval decisions use authenticated
Run endpoints. No trusted approval context, account grant or credential is injected into persistence.

A separate loopback HTTP server simulates Google and survives backend restarts. Its vendor gateway
uses loopback URLs, and external requests through `fetch` are rejected. The provider can accept a
synthetic send and deliberately lose its HTTP
acknowledgement; this never delivers real mail. Its counter proves that replaying a stale decision
after restart does not dispatch again. Read-only SQLite assertions inspect terminal approval/send
states; they do not alter authority. Only owned temporary processes and files are cleaned up.

The scenarios cover pending approval restoration/rejection, cancellation invalidating an approval,
disabled read admission, disconnect before approved dispatch, and durable unknown send outcomes.
`expired` means a cancelled Run invalidated its pending approval; GAIA has no wall-clock approval TTL.
These are real HTTP/process/persistence checks against simulated providers, not live Google evidence.
They do not qualify browser/native rendering, real OAuth revocation, multi-account defaults or real
provider timeout behavior. No production service, private candidate or existing account is used.

Optionally set `GAIA_GOOGLE_RECOVERY_EVIDENCE_DIRECTORY` to an absolute private directory to retain
startup diagnostics on failure. Logs are never included in assertion output. Do not publish that
directory: even disposable fixtures have private credentials.
