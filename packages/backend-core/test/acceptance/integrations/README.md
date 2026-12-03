# Google Workspace live HTTP contract

`GoogleWorkspace.acceptance.ts` exercises a running GAIA backend with actual connected Google
accounts and an existing synthetic file reference. The suite skips by default and never loads
the application's private environment file. It does not send mail, revoke grants, approve tools,
or replace account defaults. It creates one unopened consent transaction, which expires normally.

From `packages/backend-core`, run the maintained suite with the existing Mocha runner:

```powershell
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/acceptance/integrations/GoogleWorkspace.acceptance.ts
```

Set explicit environment inputs before opting in:

| Variable | Value |
| --- | --- |
| `GAIA_RUN_GOOGLE_WORKSPACE_ACCEPTANCE` | `true` |
| `GAIA_GOOGLE_ACCEPTANCE_API_BASE_URL` | Exact API base, for example `http://localhost:3001/api/v1` |
| `GAIA_GOOGLE_ACCEPTANCE_OWNER_TOKEN` | Short-lived GAIA bearer access token for the fixture owner |
| `GAIA_GOOGLE_ACCEPTANCE_OTHER_TOKEN` | Short-lived bearer token for a different GAIA user |
| `GAIA_GOOGLE_ACCEPTANCE_GMAIL_ACCOUNT_ID` | Connected Google account selected as Gmail default |
| `GAIA_GOOGLE_ACCEPTANCE_DRIVE_ACCOUNT_ID` | A different connected Google account selected as Drive default |
| `GAIA_GOOGLE_ACCEPTANCE_DOWNLOAD_ID` | Unexpired reference created by reading a synthetic fixture through GAIA |
| `GAIA_GOOGLE_ACCEPTANCE_DOWNLOAD_SHA256` | Fixture/reference SHA-256; never use a real private document |
| `GAIA_GOOGLE_ACCEPTANCE_RETURN_URI` | Exact GAIA-allowlisted browser or native return URI |
| `GAIA_GOOGLE_ACCEPTANCE_OUTPUT_DIRECTORY` | Absolute private evidence directory for the persistent request budget |

The 16-request persistent ceiling survives reruns and includes failures. Retries are disabled.
The suite records only fixed request labels/times in the existing budget format; it does not save
tokens, mail, documents, provider URLs, or response bodies. Assertions avoid printing account IDs
and fixture bytes. Use an isolated development deployment and disposable accounts. Existing
tokens must belong to the intended deployment. Non-local endpoints require HTTPS.

This suite qualifies HTTP ownership, usable capability/default discovery, one pending transaction,
and one authenticated download. It does not qualify interactive OAuth, search/read tool invocation,
send approval, reconnect/revocation, process restart recovery, native UI, or production readiness.

The separate `test/integration/persistence/GoogleWorkspacePostgres.integration.test.ts` suite covers
real PostgreSQL migration and multi-connection conflicts. Enable only
`GAIA_RUN_POSTGRES_GOOGLE_INTEGRATION_TESTS=true` and supply
`POSTGRES_INTEGRATION_DATABASE_URL` for a disposable test database; it creates and removes randomized
schemas through the existing integration harness. This database suite never contacts Google.
