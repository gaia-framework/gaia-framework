# @gaia-framework/cli-core

Shared command-line infrastructure for the GAIA user and administration CLIs:
profiles, authentication/session handling, browser OAuth, operation authorization,
credential-store adapters and output helpers. This is a library, not a standalone
`gaia` command or an action/device execution runtime.

## Use

```ts
import { CliProfileStore } from "@gaia-framework/cli-core";

const profiles = new CliProfileStore("cli");
const profile = await profiles.resolve("default");
console.log(profile.apiUrl);
```

User and admin namespaces have separate profile files beneath
`~/.gaia/cli` and `~/.gaia/admin-cli`. `GAIA_PROFILE` and
`GAIA_API_URL` can select/override the target. Resolving a profile does not authenticate
the user; the CLI's authentication flow and credential store own that step.

On first use, each CLI moves its existing `~/.gaiaframework/<namespace>` directory
to `~/.gaia/<namespace>`, keeping profiles, file credentials and the legacy environment
file together. Native keychain entries retain their identifiers. If both directories
already exist for a namespace, the CLI stops and names both paths. Back them up and
reconcile the profiles and credentials before retrying. Upgrade clients that share
a home together, since older clients still use the historical location.

Public exports include `CliAuthSession`, `CliOperationAuthorizationFlow`,
`OAuthBrowserFlow`, credential-store interfaces/adapters, `CliProfileStore`, and
output helpers. Choose the appropriate credential store for your platform and
document persistence. Session-only storage and file storage have different lifetimes;
file permissions alone are not an encryption or OS-keychain guarantee. Do not print
access/refresh credentials as ordinary command output.

## Development

From the repository root with Node 24:

```sh
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/cli-core build
yarn workspace @gaia-framework/cli-core test
```

The public package entrypoint resolves to compiled `build/index.js` and declarations.
The source tests use the repository's TypeScript runner; no live login is required
for deterministic unit coverage.

See the concrete consumers: [user CLI](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/cli/README.md) and
[admin CLI](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/admin-cli/README.md).
