# GAIA Framework - CLI

## Running the CLI

### Install from npm

With Node.js 24 or later, install the CLI and check that the `gaia` command is available.

```sh
npm install --global @gaia-framework/cli
gaia --help
```

Follow the [CLI first-login guide](https://docs.gaiaframework.com/docs/using-gaia/cli/#configure-the-cli-environment) to select your installation's API URL and sign in.

### Run from a checkout

From the repository root, install the locked dependencies and build the CLI with
its workspace dependencies:

```bash
corepack enable
yarn install --immutable
yarn build:cli
node packages/cli/build/cli.js --help
```

Set `GAIA_API_URL` to the complete API root or configure a named profile, then run
`node packages/cli/build/cli.js auth login`. In examples below, `gaia` denotes the
packaged executable; use the Node entrypoint when working from source.

### Locally with Docker

When upgrading an existing bind mount, first run the updated host CLI once (for example
`gaia config list`) to migrate the old namespace. Then mount only the CLI directory
into the container; self-hosting keys and device credentials are separate.

- Windows

  ```bash
  docker run -it --rm -v "%USERPROFILE%\.gaia\cli:/root/.gaia/cli" -e API_BASE_URL=http://host.docker.internal:3001/api/v1 gaia chat init
  ```

  ```bash
  docker run -it --rm --env-file packages/cli/.env gaia chat init
  ```

  ```bash
  docker run -it --rm --env-file packages/cli/.env -e API_BASE_URL=http://host.docker.internal:3001/api/v1 gaia chat init
  ```

## Command Boundary

`gaia` is the user execution-plane CLI for authentication, chat, Runs, Conversations, Assistants,
media, local-agent operation, and profiles. Administrator commands are
shipped separately as `gaia-admin`; installing either binary grants no backend authority.

## Commands

### Computers

`gaia computers list` and `gaia computers get <id>` inspect your persistent execution
locations. Create one with `gaia computers create --name "Development"` and optionally
`--profile-id <operator-configured-profile>`. Use `gaia computers workspaces <id>` to
inspect its workspaces. Lists support `--limit` and `--cursor`.

`gaia computers start|drain|stop|delete <id>` submits an owner-authorized lifecycle action.
The CLI prints its operation ID before submission; pass that ID through `--operation-id`
when retrying an uncertain response. Failed operations require a new ID. Drain leaves
active commands running. Stop refuses active work, and delete also refuses retained
workspace data. Local Computer stop does not shut down the installation's Docker daemon.


```text
auth                 login, logout, status
chat                 init, send
runs                 list, get, cancel, approve, reject
conversations         list, get, create, delete
assistants            list, get
media                 list, get, download
agent                 start, sessions, status, chat
config                get, set, list
utils                 generate-uuid, generate-jwt-secret, generate-continuation-key, get-directory-tree
```

Run listings are bounded at the API and default to 50 records. Use `gaia runs list
--conversation-id <id> --limit <1-200>` to choose a smaller or larger page.

Common examples:

```bash
gaia --profile production config set --api-url https://api.example.com/v1 --default
gaia --profile production auth login
gaia chat send --message "Summarize my open work" --model openai/gpt-5.6-terra
gaia runs list --conversation-id <conversationId> --limit 50
gaia conversations create --title "CLI thread" --model openai/gpt-5.6-terra
gaia media download <mediaId> ./download.bin
gaia agent start --label "Laptop agent"
```

`gaia login`, `gaia logout`, `gaia auth login`, and `gaia auth logout` remain equivalent aliases.
Browser PKCE is preferred; `gaia login --api-key <personal-key>` remains available for compatible
user-plane automation. Bot Service keys are scoped and cannot authenticate ordinary CLI commands.

`gaia auth status` verifies the current account through `/users/me` and displays the canonical
GAIA name and email when available. If the API is temporarily unreachable, it reports that the
local session still exists but the account identity could not be verified; it does not erase the
stored credential. API-key profiles keep their existing behavior, including service accounts that
do not have an email address.

See `docs/docs/using-gaia/cli.mdx` for the complete user CLI guide and
`docs/docs/using-gaia/admin-cli.mdx` for the separate management CLI.
