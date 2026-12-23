# Workspace acceptance

These suites create isolated resources. They do not use the developer's normal database,
workspace containers or conversations. Build the candidate executor image before running them.
Use Node 24 and the repository's installed Yarn dependencies.

## Computer/profile compatibility checkpoint

The `WorkspaceRecoveryDocker.acceptance.ts` suite can exercise the new profile router
with `GAIA_WORKSPACE_EXECUTION_PROFILE_ACCEPTANCE=true` and persisted Computer admission
with `GAIA_WORKSPACE_COMPUTER_ACCEPTANCE=true`. Leave the profile flag false to verify
the built-in Local Docker profile with Computer bindings. The Computer mode
also exercises simultaneous workspaces with separate storage on the same logical Computer.
Each invocation uses a fresh SQLite database and generated workspace/storage identities;
receipts include those identities and retain failed state. These are local Docker gates,
not VM or hostile-public-user isolation qualification.


To exercise desktop reconnection and journal migration, set `WORKSPACE_EXECUTOR_GUI_TEST_IMAGE`
to the matching GUI image. Point `WORKSPACE_EXECUTOR_PREVIOUS_TEST_IMAGE` and
`WORKSPACE_EXECUTOR_PREVIOUS_GUI_TEST_IMAGE` at previous headless and desktop images
available on the local daemon. The suite creates a disposable checkout
and state volume. It never needs an existing user workspace.

## Full Task Run and workspace retention

Build the backend and candidate image from the repository root first:

```sh
yarn workspace @gaia-framework/backend-core build
docker build -f apps/workspace-executor/docker/Dockerfile -t gaia-workspace-executor:local .
```

Set `GAIA_RUN_WORKSPACE_DOCKER_ACCEPTANCE=true` and
`WORKSPACE_EXECUTOR_TEST_IMAGE=<candidate-image>`, then run:

```sh
node packages/backend-core/test/acceptance/workspaces/WorkspaceDocker.acceptance.ts
```

This starts an isolated backend from its compiled output and drives actual Run APIs with a
deterministic provider and disposable account. It verifies sequential file/shell actions,
retained working directory, move/delete, and artifact download before and after workspace finish.
It checks durable tool-round
accounting, terminal compute shutdown with retained volumes, a later Run attaching
the same workspace through `workspaceIds`, restored files and working directory,
and explicit deletion through the workspace API. The published artifact must remain
downloadable after both workspace volumes are deleted. The deterministic provider
uses the execution session and checkpoint coordinator; no paid model is called.

### Artifact storage selection

The same entry point supports `GAIA_WORKSPACE_ACCEPTANCE_STORAGE=filesystem` (default),
`azurite` or `azure`. These choices configure published artifact/media storage. Working
files and the executor command journal still use the two Docker volumes. Azurite emulates
Azure Blob Storage.

For Azurite, start a dedicated local Blob service and set
`GAIA_TEST_AZURITE_BLOB_ENDPOINT=http://127.0.0.1:<port>/devstoreaccount1`.
For example:

```sh
docker run --name gaia-workspace-azurite-acceptance --rm -d \
  -p 127.0.0.1:11000:10000 mcr.microsoft.com/azure-storage/azurite \
  azurite-blob --blobHost 0.0.0.0 --skipApiVersionCheck
```

Run the full Run entry point with
`GAIA_WORKSPACE_ACCEPTANCE_STORAGE=azurite` and that endpoint, alongside the Docker
opt-in and executor image settings above. Stop only the dedicated Azurite container
when finished. Use a separate service because backend startup configures its Blob CORS.

For real Azure Blob Storage, set `GAIA_WORKSPACE_ACCEPTANCE_STORAGE=azure`,
`GAIA_TEST_AZURE_ACCOUNT_NAME` and `GAIA_TEST_AZURE_ACCOUNT_KEY`. Supply the key through
the process environment, never a committed file, command argument or report. Use an
isolated acceptance account; provision and remove that account/resource group separately.
The fixture creates a unique private container with `create()` and deletes only that
container in cleanup. It never uses an existing storage container.

Both Blob paths verify actual Run publication, signed-URL download bytes and independent
SDK readback of the stored blob before and after explicit workspace deletion. The durable
journey also verifies later Run attachment and restored files/working directory. Reported
`artifactStorage`, `artifactBytesVerified` and `artifactSurvivesStorageDeletion` identify
the exercised path. These checks qualify Docker workspaces with the selected Blob backend.

The 2026-10-19 validation passed the full durable journey with filesystem, a dedicated
local Azurite container, and Azure Blob in a temporary private account. The default legacy
filesystem journey also passed. Both stores were independently confirmed to have no
remaining containers after fixture cleanup before removing the dedicated emulator/account resources.

The entry point uses Node 24's TypeScript stripping for test code and imports the compiled
backend so decorator metadata follows the normal package build. It runs in its own process,
clears application configuration while retaining Docker transport and home/config settings,
and binds a random authenticated callback port for Docker Desktop. It requires
`host.docker.internal`; it does not redirect retained GAIA services. Cleanup finishes its
own Workspace Runs, removes its disposable database/blob directory and deletes its
task-owned Blob container when selected. Default unit and
integration discovery does not execute it.

## Durable Docker lifecycle

Set `GAIA_RUN_DURABLE_WORKSPACE_DOCKER_ACCEPTANCE=true` and
`WORKSPACE_EXECUTOR_TEST_IMAGE=<candidate-image>`, then run:

```sh
TSX_TSCONFIG_PATH=packages/backend-core/tsconfig.json \
node --import tsx --import reflect-metadata node_modules/mocha/bin/mocha.js \
  --no-config packages/backend-core/test/acceptance/workspaces/WorkspaceRecoveryDocker.acceptance.ts
```

This suite uses real SQLite persistence, lifecycle services, HTTP credential renewal,
WebSocket delivery and Docker volumes. Parent Run status is a fixture; the separate full
Run suite covers the Run engine. It kills a task-owned container to test uncertain command
outcomes, then checks replacement, retained files, later attachment and explicit deletion.

The default uses 60-second access tokens. For a real-time renewal soak, set
`GAIA_WORKSPACE_TOKEN_SECONDS=3600` and `GAIA_WORKSPACE_SOAK_SECONDS=7500`.
The suite first waits for real renewal, then runs the configured soak. It does not accelerate
the clock. Allow roughly three hours for that configuration. Test cleanup removes only
the containers and volumes created by the suite.
