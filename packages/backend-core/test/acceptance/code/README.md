# GAIA Code test environment

This is a disposable acceptance host. It does not install a production Code router, change existing accounts, or enable an unrestricted coding agent. The default Workspace acceptance path remains offline. The separate web app is a single-user local review surface for this exercise.

The [portable review example](./fixtures/review.v1.json) shows the format expected by an offline review client.

## Reproduce on Windows

Use Node 24, the repository Yarn release, Docker Desktop with Linux containers, and the published or locally built Workspace Executor. Build all dependencies from the repository root.

```powershell
yarn install --immutable
$env:NODE_OPTIONS = '--max-old-space-size=8192'
yarn build:backend
yarn workspace @gaia-framework/action-executor-core build
yarn workspace @gaia-framework/local-agent build
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/code-frontend calendar
$env:GAIA_RUN_WORKSPACE_DOCKER_ACCEPTANCE = 'true'
$env:WORKSPACE_EXECUTOR_TEST_IMAGE = 'ghcr.io/gaia-framework/gaia-workspace-executor@sha256:caa352f0660c69a9b4e63e58847b32b5bf3b0356c3291c972a5286416f617db4'
docker pull $env:WORKSPACE_EXECUTOR_TEST_IMAGE
$env:GAIA_CODE_ACCEPTANCE = 'fixture'
$env:GAIA_CODE_DISCOVERY = 'true'
node --test packages/backend-core/test/acceptance/code/CodePilot.test.ts packages/backend-core/test/acceptance/code/CalendarDocker.test.ts
node --import tsx --test "packages/code-preview-client/test/*.test.ts"
node packages/backend-core/test/acceptance/workspaces/WorkspaceDocker.acceptance.ts
```

For the paid check, provide OPENAI_API_KEY through the process environment. The voice option uses Windows synthetic speech and the existing WebSocket qualification client. Both speech and model requests can incur charges. Use a new shell to return to offline defaults.

```powershell
$env:GAIA_CODE_ACCEPTANCE = 'live'
$env:GAIA_CODE_VOICE = 'true'
$env:TSX_TSCONFIG_PATH = 'packages/backend-core/tsconfig.json'
$env:GAIA_CODE_PREVIEW_PORT = '24552'
node --import tsx packages/backend-core/test/acceptance/workspaces/WorkspaceDocker.acceptance.ts
```

Omit the port to exit after validation. A preview holds two Docker volumes, a temporary SQLite database and the authenticated test backend. The executor needs its random callback port accessible to Docker. The browser preview binds only to loopback. Stop with Ctrl+C for normal cleanup. Never expose this acceptance host through a tunnel. It has no public sign-in and trusts local processes. Only synthetic inputs are appropriate.

## Browser qualification

With the preview already listening, use a second shell at the repository root. This creates an isolated browser profile and requests one real test rerun on the retained disposable repository. The rerun uses the fixture provider and requires Docker. No paid model request is made.

```powershell
$env:GAIA_RUN_WORKSPACE_DOCKER_ACCEPTANCE = 'true'
$env:GAIA_CODE_PREVIEW_PORT = '24552'
$env:PUPPETEER_EXECUTABLE_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node --test packages/backend-core/test/acceptance/code/workspace/Browser.test.ts
```

## What this proves

- A versioned profile with an explicit function grant and a single permitted target. An isolated service user owns the execution conversation. The personal owner keeps a separate visible chat and can only see the review projection through the demo. This is a test of account separation, not the final application audience policy.
- SQLite admissions reserve the execution conversation before dispatch. Duplicate requests return the current snapshot. Version conflicts reject concurrent and stale edits. Interrupted decisions and uncertain commands cannot automatically dispatch again.
- The agent receives a failing test and the source. The live model supplies the new Calendar function in a narrowly permitted JavaScript form. The fixture model uses a known patch. A preimage check protects the one allowed file. Git must have no remote and no staged changes. A second Run reuses retained storage after the first executor exits.
- The check compares the original Git base and exact diff, tests the daylight-saving boundary, verifies the owner and conversation boundary, samples notification and voice catalogs, and waits for an independent scheduled message. The negative writer and conversation tests deliberately produce failed Runs in the isolated backend.
- Optional paired discovery starts an actual Local Agent with only read access to a synthetic folder. Voice probes measure connection and non-silent output from the start of synthetic input. Neither timing is a latency guarantee.
- The browser can inspect results, rerun the fixed check using the deterministic provider, and download a JSON snapshot for offline review. Notes are stored by session and revision in IndexedDB and excluded from export. Edits migrate legacy local notes after the transaction succeeds. No arbitrary shell, repository picker, push, PR creation or credentials are available in this preview.

## Next integration boundary

The Assistant navigation requires VITE_GAIA_CODE_PREVIEW=true plus a compatible server response from GET /api/v1/code/capabilities. Leave it off for normal installations. Scope the execution conversation and Code-only login on the server before enabling production routes. Use authenticated, owner-scoped APIs with CSRF, versioned mutations and durable receipts. Do not point any Assistant at the test web server or forward a personal session to it.

The local review host implements only the capability, list, detail and fixed rerun subset. Creation, arbitrary turns and stop are exercised by client contract tests. Session journal reload tests cover local state only. Run the independent RunRecoveryApi and WorkspaceRecoveryDocker suites for actual worker interruption, command replay and retention behavior. A combined production Code restart still requires qualification.
## Standby takeover

After building backend-core, run `node packages/backend-core/test/acceptance/code/storage/standby.ts` from the workspace root with Docker available. It starts a disposable PostgreSQL 17 instance on a loopback port and uses two local processes against an isolated journal. It exercises duplicate writer exclusion, forced exit, wrong-volume rejection, takeover and coordination loss. It never connects to an existing cluster. Storage attachment, routing and supervisor behavior require separate deployment tests.

### Production-mode access and replicated recovery

From the repository root with Node 24, Docker, Git and a compiled backend-core, run

```sh
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts --with-api
```

The shorter mode exercises nested writers and a retained lease. Both use a private temporary directory and two disposable PostgreSQL 17 containers. If Docker has exhausted its bridge subnet pool, set `GAIA_TEST_DOCKER_SUBNET` to a free private subnet. Use a local Linux Docker engine with the GAIA workspace executor image cached or accessible. The test removes its own database containers, network and temporary repository.

The second mode boots GAIA twice on loopback with production mode, an isolated identity database and temporary credentials. It verifies parent session revocation and policy changes, edits the checkout, waits for standby WAL replay, promotes the standby, restores into a new directory and checks the exact file revision, request receipt and schedule. It lets the approval window expire in real time, then approves a commit and push from a fresh sign-in and verifies the bare local remote. No live inference or external Git credentials are needed. This scenario does not replicate the separate identity database or exercise public TLS termination, an external IdP or automatic promotion.

### Large repositories

Build action-executor-core, local-agent and backend-core first. Run the tests sequentially using a local Docker engine. Use an SSD with free space for disposable Git worktrees, WAL and two database containers.

```sh
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts --large
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts --with-api --large
node packages/backend-core/test/acceptance/code/workspace/large-worktree.ts
node packages/backend-core/test/acceptance/code/workspace/large-worktree.ts --huge
```

The first command checks a directory with 20,050 files plus a 72 MiB random binary after standby promotion. The second uses the same scale in Git and checks paged search and Docker checkout integrity as part of the production-mode flow. The Local Agent commands exercise signed operations, ignored files, stale cursors, edits, a binary and an offline check. They create 20,010 or 100,010 text files respectively. They do not exercise a hosted provider.

### Debugger runtime and project coverage

Configure the optional debugger images by immutable ID, including the Chromium
sandbox policy for browser tests. Run only against disposable checkouts and
the local test service. The browser tests use an ephemeral loopback service
and synthetic token. In authenticated runs the test withdraws that token while
Chromium is open. The guest must see a service failure without an upstream
request. Restoring the token must allow another click to fetch fresh data in
the same session. This runs against both React and plain TypeScript.

```sh
node packages/backend-core/test/acceptance/code/debugger/debug-matrix.ts
node packages/backend-core/test/acceptance/code/debugger/debug-project.ts
node packages/backend-core/test/acceptance/code/debugger/debug-project.ts --release
node packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --authenticated
node packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --authenticated --vanilla
```

The matrix runs configured adapters only. Check the printed runtime and file
names before claiming coverage. Project checks launch ASP.NET and stop in a
referenced class library. For cross-file stops, use the selected frame's path
and line. The session line is scoped to the original entry file. Release
optimization can remove a statement or make locals unavailable even when the
adapter binds a breakpoint. The test uses a runtime computation followed by
an observable call. A rejected locals request in a Release frame must leave
the stack and Continue available. Use Debug when inspecting local values.

### TLS and multifactor sign-in

Run from the repository root with the compiled backend, Node 24 and OpenSSL 3 on PATH.

```sh
node packages/backend-core/test/acceptance/code/identity/tls-mfa.ts
```

To include the actual Assistant sign-in and pairing screens, build
`apps/frontend/build` and append `--browser`. If needed, set
`PUPPETEER_EXECUTABLE_PATH` to the local Chrome executable. The headless
browser uses a fresh profile and pins the temporary test certificate key.
Only the two loopback test origins serve the page and its API. At phone
width the test enters a real TOTP and exercises both temporary pairing
and a remembered installation. It confirms a matching code, explicitly
selects until-removed access, checks the signed reconnect, then disconnects
each device from Assistant and verifies that further requests are refused. This adds
one authenticator window to the normal drill.

If concurrent builds on a development machine delay backend startup,
append `--slow-start` to allow nine minutes for the test host to report
ready. The default is three minutes. Request deadlines, sign-in windows,
TOTP validation and browser checks are unchanged.

This starts a production-mode GAIA backend with an ephemeral SQLite database, temporary TLS key and certificate and a synthetic owner. Requests go to loopback with the TLS name and Host header for `api.gaia.test`. The test trusts the ephemeral certificate only for these requests. An untrusted chain, a mismatched hostname, an unapproved origin and an invalid CSRF token must fail. It verifies a secure HttpOnly cookie, refuses password-only Code pairing, enrolls a real TOTP authenticator in memory, waits for the next period and requires a second factor at login. Replaying the challenge must fail. An elevated session can pair with Code, and Assistant logout must revoke that credential. Google and Entra fixtures use local signing keys and simulated discovery. Each federated login must issue a pending TOTP challenge without a session, then allow pairing after GAIA's second factor. Logout must invalidate the paired token. Allow several TOTP windows. The drill never uses an existing user's MFA settings. Test the deployed hostname, reverse proxy and external provider policies separately.

As a negative control, run the same command with `--without-code`. This
starts an Assistant-only backend. The anonymous probe must reject the missing
Code route while ordinary login succeeds. The authenticated request must
also return 404. This distinguishes absent registration from a failed login.
Run the normal drill separately to exercise the actual MFA flow.

Before using a real account, check the deployed API base URL (including its
version prefix) and Assistant web origin. For example, run

```sh
node packages/backend-core/test/acceptance/code/host/route-check.ts https://api.example.org/v1 https://chat.example.org
```

This reads only anonymous response headers over HTTPS. It expects HTTP 401 on
both `/auth/verify` and `/code/capabilities`, plus credentialed CORS for a
cross-origin frontend. It sends no credentials and follows no redirects. If only
Code returns 404, check the deployed backend version, `GAIA_CODE_CONFIG` and
reverse proxy routing before troubleshooting identity providers. A gateway
can return 401 without reaching GAIA. Follow a passing probe with an actual
login, second factor, pairing, authorized capabilities request and logout
revocation test on the deployment.

On the Assistant web container, set `VITE_GAIA_CODE_PREVIEW=true` only when
the API is ready. Leave `VITE_GAIA_CODE_ORIGIN` empty for direct device pairing.
For a separate web workbench, use its approved HTTPS origin and confirm it
matches the server allowlist. Enable `VITE_GAIA_AUTH_TOTP_ENABLED=true` when
the deployment supports GAIA authenticator enrollment. Check the values served
by `/env-config.js` after restarting the container. The API enforces the
authentication policy independently of these display settings.

The TLS drill checks `stronger_authentication` for an insufficient sign-in and
`recent_login` after the approval window expires. It also disconnects one of
two paired devices and verifies that the other retains access. Run the same
sequence in a test tenant for each provider. Record the identity provider's
policy result separately from GAIA's TOTP challenge. A successful redirect
alone cannot establish that a provider required a second factor.

### Synchronous replication and identity recovery

```sh
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts --sync
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts --sync --replicate-identity
```

The synchronous drill uses three disposable PostgreSQL containers over two promotions. It pauses replay and checks that a test commit waits in PostgreSQL's SyncRep state. With the Code host stopped, it kills the first primary. A coordinator with `requireSynchronousReplica` enabled must reject the promoted primary until a new physical standby has been seeded and `remote_apply` is in effect. The drill repeats the replay test and verifies that a downgrade fences an active coordinator. It restores the policy before the application resumes. After a second primary loss it recovers a post-promotion receipt on a fresh volume. This last step is an isolated recovery inspection with the strict guard off, and does not resume the application on an unprotected node.

The second command adds the API checks and puts GAIA's identity and application tables in a separate database in the same replicated PostgreSQL cluster using `pgvector/pgvector:pg17`. It verifies an existing browser login, an existing paired token and a revoked token on the recovered host before signing in again. Both hosts share the deployment's temporary signing secrets. No hosted identity provider, public Git service or remote user data is involved. These tests run on a single Docker host with explicit promotion and fencing.
### Federated sign-in and routine notifications

Run from the repository root after compiling the backend. Use a free Docker subnet through `GAIA_TEST_DOCKER_SUBNET` when the local address pool is full.

```sh
node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts --sync --replicate-identity --google-fixture --entra-fixture --monitor --large
```

The Google fixture generates a throwaway signing pair in the test process. Only discovery of the verification key is substituted in the isolated child. The test uses the Google library, links the QA owner through GAIA, rejects nonce mismatch and replay, exchanges a pairing, promotes PostgreSQL and checks revocation. The Microsoft Entra fixture similarly substitutes metadata and the public key in this child. It exercises the Microsoft verifier, rejects the wrong tenant and missing delegated scope, and checks a linked, paired session before and after promotion. Both fixtures use ephemeral keys. They do not call hosted identity providers. A staging tenant is still required to verify redirects, real credentials, MFA and deployed TLS. The monitor fixture uses the Assistant template with a failing Docker check, verifies a one-shot alert and a workflow notification, and checks that neither mutated the task. These flags are for the disposable acceptance server only.

### Two-machine storage test

The cross-host drill records a workflow with an accepted task and a dependent step. Recovery checks the original submission ID, advances the next step and verifies both receipts on a fresh volume. The fixture does not launch a real agent. The drill covers database promotion and coordinator fencing. Site routing, quorum and external identity availability require separate infrastructure.

Use two computers with Node 24, Git, the same compiled backend-core and its pg dependencies. Provision a disposable PostgreSQL database accessible over loopback, using authenticated SSH forwarding from the second computer. Keep the database private. Run `storage/cross-host.ts` from an empty temporary directory on each computer by its absolute path. Each invocation reads one JSON line on standard input with the local loopback `url`, a freshly generated random 32-byte hex `key` and a shared `cluster` of `qa_` followed by 16 lowercase hex digits. Supply the credentials through a pipe. Do not place them in shell arguments or logs.

1. Run `seed` on A and keep stdin open when it prints READY.
2. Run `blocked` on B. The second writer must be refused.
3. For a clean handoff, write `release` followed by a newline to A and close its stdin. Wait for exit. For a separate connection-loss drill on a fresh cluster, write `disconnect` followed by a newline instead. Keep stdin open and wait for FENCED. This closes the seed process's own loopback proxy, checks that it refuses an attempted write and leaves the process alive.
4. Run `resume` on B. It restores the journal and Git object, verifies the receipt and records a second edit. In the connection-loss drill, now send a final `release` line to A. A checks that it still cannot act as writer before exiting.
5. Run `stale` then `verify` on A. The original volume must be refused. A fresh volume must recover both edits and receipts. Each `verify` generates a new directory name. Keep the original volume for `stale` and start `resume` in an empty location so an existing checkout cannot mask missing data.
6. Dispose of the dedicated database and temporary test directories. The default drill checks application leadership and encrypted recovery.

### Isolate a live primary from its standby

Use only the disposable setup described below. Give the replication stream its own SSH forward independent of management access. After `ARMED`, stop only that forward. Confirm that the old database is still primary, there is no remaining replication sender, the replica is still in recovery and the original Code process prints `FENCED`. Run `degraded` against the unpromoted standby with synchronous mode enabled. Do not promote on heartbeat loss alone. Independently stop and verify the old primary before continuing the promotion and reseeding sequence. If the old node cannot be fenced, keep the standby read-only. This is a replication-path failure drill with operator intervention. It does not demonstrate automatic cross-site fencing.

### Physical primary loss on two computers

Use only disposable databases. Keep each database and its volume on a different computer. Establish synchronous physical replication with `remote_apply` and wait for the primary to report a streaming synchronous standby. Include `"synchronous":true` in the input for each application mount.

After steps 1 and 2 send `primary-loss` to A instead of `disconnect`. Wait for `ARMED`. Terminate only the disposable primary database and wait for `FENCED`. The original application process remains alive and must reject writes. Confirm the old primary is down before promoting B. Before reseeding, run `degraded` on B with `"synchronous":true`. Admission must fail without creating the workspace directory. Seed a fresh standby on A from B, restore synchronous replication and confirm replay before resuming. Follow steps 4–6 with the promoted database. To check a second loss, remove B only after verifying both receipts. Promote the replacement and use a clean directory for a final isolated `verify`. If no synchronous standby remains, omit strict admission for this offline inspection only. Do not resume application writes until redundancy is restored.

Promotion and host isolation are operator actions. A broken tunnel alone never proves that a primary is down. The test exercises two physical computers and cannot certify recovery from a whole-site partition.

### Repeat the automatic partition exercise

From the repository root after compiling backend-core, run the following checks with Node 24. The terminal test requires the same pinned executor image as the other local checks.

```powershell
node --test packages/backend-core/test/acceptance/code/storage/partition-drill.test.ts
node packages/backend-core/test/acceptance/code/storage/terminal-fence.ts
```

The optional live drill needs a second trusted Mac running Docker Desktop with amd64 support. Use two test Docker engines with the PostgreSQL 17 images referenced by `storage/two-computer.ts`. Install Git and Node 24 on both machines. Configure a known SSH host with loopback forwarding in both directions. Run only on approved test machines. The script transfers compiled Code storage modules, PostgreSQL client dependencies and the synthetic test worker. It never uses the configured GAIA database.

```powershell
$env:GAIA_TEST_CODE_SSH_TARGET = 'qa-mac'
$env:GAIA_TEST_CODE_REMOTE_NODE = '/absolute/path/to/node'
$env:GAIA_TEST_CODE_PARTITION = 'two-disposable-hosts'
node packages/backend-core/test/acceptance/code/storage/two-computer.ts
```

The remote Node path is optional when Node is already in the login path. An optional `GAIA_TEST_CODE_SSH_KEY` specifies the local identity file. PostgreSQL traffic uses separate loopback tunnels. Keep the management channel available. A random per-run name scopes the two fixture containers and cleanup.

The drill interrupts replication while leaving the old primary alive. It requires the worker to refuse a write, verifies the candidate's database identity, replay position and clean checkpoint, stops and removes the exact primary container, verifies absence and rechecks the candidate before promoting it. Strict admission stays closed until a replacement is replaying. A second loss checks offline recovery on a fresh volume. Keep the deployment orchestrator separate. These checks cannot establish quorum between independent sites or isolate a host on an unreachable management network.

## Browser response contracts

For the paired worktree browser check set `GAIA_CODE_QA_LOCAL=true` and provide a passing review with an added file and an edited file. It checks the host path control, permissions, patch download and line-number columns. The check does not alter the repository.

For a browser regression check, create a disposable reviewed task with several uncommitted text changes and a last-turn snapshot. Use a loopback preview. Supply `GAIA_CODE_QA_URL` (origin), `GAIA_CODE_QA_SESSION` (task ID) and `GAIA_CODE_QA_PAIR` (a fresh single-use pairing code) privately to the test process. Optionally set `PUPPETEER_EXECUTABLE_PATH` for an existing Chrome installation. From the Framework root, run the following.

```sh
node --import tsx packages/backend-core/test/acceptance/code/workspace/managed-browser.ts
```

The test validates JSON response shapes against the generated Code tasks contract. It checks all six comparisons, file navigation, split view, comment cancellation, phone and tablet widths, and sign-out. It rejects network writes except exchange and logout. It never sends a follow-up prompt or approves a repository change.

## Linked reviews

Run `yarn workspace @gaia-framework/code-frontend test`, then the workspace's
`lint` and `build` scripts. For a live exercise, use disposable repositories with
one passing and one failing check. Drop one response after the server accepts
a rerun. Retry only that task, verify the identical request ID and check both
versions. Approve an edited summary on the destination with a different model.
Verify that the peer's version stays unchanged. Revoke a grant or advance a
version in a second client and confirm that the panel requires a fresh review.

## Worker transport and storage checks

For a transport regression check, build backend-core and run
`node packages/backend-core/test/acceptance/code/workspace/worker-transport.ts`
from the repository root with OpenSSL 3 on PATH. It creates a disposable CA,
verifies worker identity and rejection paths, and removes the test keys.

After building backend-core, run `node packages/backend-core/test/acceptance/code/storage/standby.ts` and `node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts` from the repository root. The default drill uses two disposable PostgreSQL 17 containers, streams WAL, promotes a physical standby, restores a receipt, interrupts a writer and exercises refusal cases. Add `--with-api` to the replicated-storage command to exercise production-mode authorization, the GAIA API, checkout edits, scheduling and a real local Git push after promotion. Use `--sync --replicate-identity` for a two-promotion replay and GAIA session recovery drill with three isolated pgvector containers. This option includes the API test. The test stops the Code host before terminating the primary. It does not provide automatic promotion, independent host fencing or production identity-provider configuration. If Docker has exhausted its address pools, provide a free private subnet in `GAIA_TEST_DOCKER_SUBNET`.
