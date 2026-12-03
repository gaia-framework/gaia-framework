# @gaia-framework/auth-ui

Private workspace containing shared React authentication/account UI used by GAIA's
frontend and admin frontend. It provides login, TOTP, password recovery, passkey,
email sign-in/linking, account email-change, Google identity and CLI-authorization
components. Backend authentication and authorization remain server responsibilities.

## Use inside a frontend

```tsx
import { SignedInAccountSummary } from "@gaia-framework/auth-ui";

export function AccountHeader() {
  return <SignedInAccountSummary name="Example User" email="user@example.test" />;
}
```

Check each exported component's props for required clients, callbacks and state.
The host owns session wiring, navigation, providers and asynchronous actions.
Client types come from `browser-sdk`. Do not place backend credentials in UI props
or bundled browser code.

The package exports TypeScript/TSX source from `src/index.ts` and imports component
CSS. It currently has no independent build or test script and is not a prebuilt npm
UI bundle. The consuming bundler must compile the source and handle CSS. Provide the
declared React, React Bootstrap, MUI/Emotion and toast peer dependencies; load the
host application's styling/providers as required by the chosen components.

## Validation

From the repository root:

```sh
yarn build:sdks
yarn build:frontend
yarn build:admin-frontend
yarn workspace @gaia-framework/frontend test --run
yarn workspace @gaia-framework/admin-frontend test --run
```

These validate the consuming applications. Browser/passkey/hardware-key flows need
their own authenticated acceptance checks; a UI build does not establish those flows.

See [authentication](../../docs/docs/core-concepts/auth.md) and the
consumers in [`apps/frontend`](../../apps/frontend) and
[`apps/admin-frontend`](../../apps/admin-frontend).
