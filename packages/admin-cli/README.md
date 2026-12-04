# GAIA Administrator CLI

`gaia-admin` is GAIA's management-plane command line. Installing it grants no authority: every command uses browser PKCE login, and protected mutations satisfy the backend's configured assurance policy.

## Install from npm

With Node.js 24 or later, install the administrator CLI and check that the `gaia-admin` command is available.

```sh
npm install --global @gaia-framework/admin-cli
gaia-admin --help
```

Follow the [administrator first-login guide](https://docs.gaiaframework.com/docs/using-gaia/admin-cli/#configure-and-sign-in) to select your installation's API URL and sign in as an owner or administrator.

## Run from a checkout

From the GAIA repository root, build the CLI and run its entrypoint.

```bash
yarn build:admin-cli
node packages/admin-cli/build/cli.js --help
```

Use `node packages/admin-cli/build/cli.js` in place of `gaia-admin` when running from the checkout.

## Credentials

Administrator refresh credentials are stored in the operating-system credential vault when available. Otherwise the CLI is session-only. Generated credentials are shown only in an interactive terminal or written to a new protected file with `--secret-file`.

Use `--no-store` for an explicitly session-only invocation. Commands may authenticate interactively
when no stored session is available, but protected mutations require explicit confirmation after
that login and are never replayed silently. Logout refreshes the current session when necessary, confirms
server-side revocation, and only then removes the vault entry; transient API failures retain the
credential so the operator can retry logout.

## Authentication

```bash
gaia-admin --profile production config set --api-url https://api.example.com/v1 --default
gaia-admin --profile production auth login
gaia-admin --profile production auth status
gaia-admin --profile production auth logout
```

Set `GAIA_API_URL` to the complete API root or save a named profile. Login uses the fixed
`gaia-admin-cli` public client, Authorization Code with PKCE, and a loopback callback on
`127.0.0.1`. Ordinary users are rejected, and API keys are never accepted by this CLI.

`gaia-admin auth status` verifies the current administrator through `/users/me` and displays the
canonical GAIA name and email. JSON output includes nullable `name` and `email` fields. An offline
status check reports that identity could not be verified without launching a browser, clearing the
stored refresh credential, or changing the local session state.

Protected mutations open the shared GAIA browser authorization page. The backend applies the
configured assurance action and returns only a short-lived, action-bound, one-time proof to the
CLI. A stale elevated session requires a fresh interactive login; a phishing-resistant policy
requires passkey verification.

Global options:

```text
--profile <name>   select an isolated Admin endpoint and credential namespace
--no-browser       print the browser URL instead of opening it
--no-store         keep the login session in memory only
--json             emit structured, secret-redacted output
```

## Command Reference

```text
auth              login, logout, status
config            set, get, list
users             list, get, create, set-role, delete
allowed-users     list, add, remove
bot-services      list, create, rotate, revoke, delete
credentials       list, create, revoke
recovery          list, get, approve, reject
operations        status
```

### Profiles and login

```bash
gaia-admin --profile production config set --api-url https://api.example.com/v1 --default
gaia-admin config get
gaia-admin config list
gaia-admin auth login
gaia-admin auth status
gaia-admin auth logout
```

`GAIA_API_URL` overrides the stored API root. `GAIA_PROFILE` selects a profile when `--profile` is
not supplied. `API_BASE_URL` and `API_BASE_PATH` remain compatibility inputs.

### Users and allowlist

```bash
gaia-admin users list
gaia-admin users get <userId>
gaia-admin users create --name "Operator" --email operator@example.com --provider email --role admin
gaia-admin users set-role <userId> admin
gaia-admin users delete <userId>

gaia-admin allowed-users list
gaia-admin allowed-users add person@example.com
gaia-admin allowed-users remove person@example.com
```

Use `--type service` only for general service identities. Bot identities and their fixed capabilities
must be created through `bot-services create`. Owner authority cannot be assigned through these
commands. Destructive commands accept `--yes` for an intentional non-interactive operator workflow.

### Bot Services and credentials

```bash
gaia-admin bot-services list
gaia-admin bot-services create "Production bots"
gaia-admin bot-services create "Production bots" --secret-file ./bot-service.key
gaia-admin bot-services rotate <serviceId> <keyId> --secret-file ./rotated-bot-service.key
gaia-admin bot-services revoke <keyId>
gaia-admin bot-services delete <serviceId>

gaia-admin credentials list
gaia-admin credentials create <userId> "Automation key" --secret-file ./automation.key
gaia-admin credentials revoke <keyId>
```

Bot Service credentials are scoped to linked-identity exchange and link/unlink token operations;
they cannot call normal user or Admin routes. General credentials retain the authority of their
owning account and should not be used as Bot Service credentials.

### Recovery and operations

```bash
gaia-admin recovery list
gaia-admin recovery get <requestId>
gaia-admin recovery approve <requestId>
gaia-admin recovery reject <requestId> --reason "Identity could not be verified"

gaia-admin operations status
```

Recovery commands satisfy the configured account-recovery assurance policy. `operations status`
is read-only and reports only the responding API instance's sanitized runtime and dependency state;
it is not a cluster-wide control command.

Credential creation and rotation require an interactive TTY unless `--secret-file <path>` is
provided. The file is created exclusively with restrictive permissions and is never overwritten.
The secret is written successfully before metadata is reported. JSON output always redacts the raw
secret and requires `--secret-file` so stdout remains valid JSON.

See the full operator guide at `docs/docs/using-gaia/admin-cli.mdx`.
