---
sidebar_position: 2
title: First sign-in and login methods
---

# First sign-in and login methods

On a new database, the API creates the **initial owner** from the bootstrap email and password supplied by the operator. Use that account to sign in to the chat web app or the optional Admin dashboard. Each web app establishes its own browser session.

## Find or set the owner password

| How you start the backend | Where the first credentials come from |
| --- | --- |
| [Single-host Compose](./quickstart.md#self-host-with-docker-compose), using source builds or published images | Run `node infra/compose/self-hosted/init.mts you@example.com` once. Use the generated `INITIAL_OWNER_PASSWORD` in `~/.gaia/self-hosted/backend.env`, or edit that value to choose your own password before the first backend startup. If you supplied a custom host directory, look for `backend.env` there. |
| [Yarn from a checkout](./setup.md#5-authentication-and-startup) | Set `INITIAL_OWNER_EMAIL`, `INITIAL_OWNER_PASSWORD` and `GAIA_AUTH_EMAIL_ENABLED=true` in `apps/backend/.env` before starting the API. Choose your own strong password. |
| [Repository-root development Compose](./quickstart.md#root-development-compose) | Set `GAIA_COMPOSE_INITIAL_OWNER_EMAIL` and `GAIA_COMPOSE_INITIAL_OWNER_PASSWORD` in the root `.env` or shell. Compose passes these to the API as `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD`. Enable `GAIA_AUTH_EMAIL_ENABLED=true` in `apps/backend/.env`. |
| [Your own containers](../deployment/overriding-containers.md), [Kubernetes](../deployment/kubernetes.md) or a managed host | Supply `INITIAL_OWNER_EMAIL`, `INITIAL_OWNER_PASSWORD` and `GAIA_AUTH_EMAIL_ENABLED=true` to the **API** process through its deployment configuration. Keep the password in a secret. Apply migrations and configure the [server’s authorization keys](../deployment/authentication-setup.md#2-generate-authorization-secrets) before startup. |

Open the chat URL (locally, `http://localhost:3000`), choose the email sign-in option and enter those credentials. Save the password in your password manager. Once sign-in succeeds, remove **only the two initial-owner values** from the configuration supplying them, restart or recreate the API with its existing database, and sign in again. Keep email sign-in enabled while the owner relies on it. The database persists the account and records completion of bootstrap. Changing the environment password later cannot reset that account. See [owner bootstrap and recovery](../deployment/owner-bootstrap.md).

In the default `GAIA_ACCESS_MODE=restricted`, the owner is automatically allowlisted. To admit someone else, open **Allowed Users → Add User** in Admin, enter their sign-in email, then share the chat URL. Adding an address grants admission. The user signs up or authenticates with an enabled method. In `open` mode the email allowlist is optional. The Admin dashboard always requires the owner or admin role. [Manage users and roles](../using-gaia/clients/admin-dashboard.md#grant-access-and-manage-roles).

## Choose login methods

Both login pages obtain their buttons from the backend’s `GET /api/v1/auth/capabilities` response (adjust the prefix if you changed `apiBasePath`). Start with email. Once the owner is signed in, link any additional identities or enroll a passkey in Account Access before switching off the method used for bootstrap.

| Method | Backend configuration | Browser configuration |
| --- | --- | --- |
| Email and password | `GAIA_AUTH_EMAIL_ENABLED=true`. The initial owner can log in without SMTP. Enable `EMAIL_ENABLED=true` and configure mail delivery for registration confirmation and password recovery. | Set `VITE_GAIA_AUTH_EMAIL_ENABLED=true` when offering email credential management in Admin. |
| Microsoft Entra | `GAIA_AUTH_AZURE_ENABLED=true`. Register the API, expose its delegated scope and select your tenant policy. | Register each SPA’s exact callback and logout URIs. Set its `VITE_CLIENT_ID` and comma-separated `VITE_SCOPES`, including the full API scope. Leave `VITE_AUTHORITY` empty to follow backend policy. [Entra registration and examples](../deployment/azure/azure-ms-entra.md). |
| Google | `GAIA_AUTH_GOOGLE_ENABLED=true` with a Google Web OAuth client. Configure the authorized JavaScript origins and the backend and frontend redirect endpoints for hosted sign-in. | Both sites receive the public client ID from capabilities. Register any Admin origin as well as the chat origin. Google Workspace access uses separate integration credentials. [Google sign-in setup](../deployment/google-sign-in.md). |
| Apple | `GAIA_AUTH_APPLE_ENABLED=true`. Set the Apple Services ID, Team ID, signing key ID, private key and `APPLE_CALLBACK_URL`. The Apple return URL is the HTTPS API endpoint ending in `/auth/apple/callback`. | Configure the permitted browser return destination, `VITE_APPLE_POST_LOGIN_REDIRECT_URI`, when overriding the app default. [Apple sign-in and native audiences](../deployment/authentication-setup.md#sign-in-with-apple). |
| Passkey | Enable WebAuthn (`WEBAUTHN_ENABLED`) and web login (`AUTH_CLIENT_WEB_PASSKEY_LOGIN_ENABLED`). Set the relying-party ID and allow each exact browser origin under `auth.webauthn.origins`. The user enrolls a compatible authenticator first. | Enable `VITE_GAIA_AUTH_PASSKEY_ENABLED=true` to offer passkey setup in the web interfaces. Use HTTPS for deployed clients; localhost supports local development. [Passkey policy](../core-concepts/assurance-and-passkeys.md). |
| Authenticator app (TOTP) | Enable `AUTH_TOTP_ENABLED=true` and `AUTH_CLIENT_WEB_TOTP_ENABLED=true` with a persistent `AUTH_TOTP_SECRET_ENCRYPTION_KEY` and the desired login and step-up policy. | Enable `VITE_GAIA_AUTH_TOTP_ENABLED=true` for management controls. TOTP provides a second factor after a primary login. |

## Connect the chat and Admin frontends

For a Vite dev server, set public values in `apps/frontend/.env` and `apps/admin-frontend/.env`, then restart Vite. For static builds, set them before building. The Nginx images read their supported public `VITE_*` settings at container startup and serve them in `env-config.js`; recreate the container to apply an environment change. A value supplied there takes precedence over a baked-in value. Use `VITE_*` names for both React apps. Keep provider secrets, private keys and owner passwords in the backend.

- **API address.** `VITE_API_BASE_URL` is the browser-reachable origin, for example `https://api.example.org`. `VITE_API_BASE_PATH` is the separate prefix, normally `/api/v1`. For the Nginx image, `API_URL` is the proxy upstream visible from the container. It may be a different address from the one visible in a browser.
- **Browser origins.** Set the backend’s `FRONTEND_BASE_URL` to the chat site. Include chat and Admin origins in `allowedOrigins`, `frontendAllowedUrls` and `auth.clients.web.allowedOrigins`. For passkeys, include the appropriate origins under `auth.webauthn.origins`. A local example with ports 3000 and 3002 is in the [Admin setup guide](../using-gaia/clients/admin-dashboard.md#on-demand-admin-console).
- **Microsoft redirects.** Set the chat site’s `VITE_REDIRECT_URI` and `VITE_LOGOUT_REDIRECT_URI` to its public `/auth/callback` and `/auth/logout`; the defaults are on localhost:3000. Admin derives the paths from its visible origin and base unless overridden. An Admin installation under `https://chat.example.org/admin/` needs `/admin/auth/callback` and `/admin/auth/logout` registered on that host. To sign out of Microsoft’s browser session as well as the GAIA session, enable `VITE_GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED=true`.
- **Provider flags.** The web config also recognizes `VITE_GAIA_AUTH_ENTRA_ENABLED` and `VITE_GAIA_AUTH_APPLE_ENABLED`. The backend’s capabilities decide which providers appear on the login screen. Enabling a browser flag alone cannot authorize a provider.

The **1.0.0 images** omit the TOTP and Microsoft SSO logout flags from both runtime templates and the passkey flag from the Admin template. To set those options with that release, bind-mount a complete `env-config.js` **read-only** at `/usr/share/nginx/html/env-config.js`. The entrypoint preserves that file and Nginx serves it. Include your other public settings and the additional keys in `window._env_`, using string values such as `"true"`. A writable mount is eligible for regeneration. This affects optional settings and logout behavior; the backend still advertises the login methods. [Web container configuration](../deployment/overriding-containers.md).

To troubleshoot a missing login option, visit the API capabilities endpoint and compare its response with the settings delivered by the frontend’s `env-config.js`. If capabilities fails to load, check the API origin, prefix, CORS and reverse proxy first.
