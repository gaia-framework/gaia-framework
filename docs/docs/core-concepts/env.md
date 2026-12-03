---
sidebar_position: 8
---

# Environment variables

Backend and frontend configuration have separate loading rules. Never put provider
keys, signing keys or registry credentials in frontend variables: browser configuration
is visible to users.

## Backend

The consuming application's YAML files define which environment variables map to
backend settings. The shipped backend uses `apps/backend/config.yaml` and local
overlays. A separate app can choose different variable names for the same typed keys.

Common settings include:

| Variable | Purpose |
| --- | --- |
| `PORT` | Backend listening port. |
| `API_BASE_URL` | Externally reachable backend origin. |
| `API_BASE_PATH` | HTTP API prefix, normally `/api/v1`. |
| `FRONTEND_BASE_URL` | Frontend origin used for links and redirects. |
| `ALLOWED_ORIGINS` | Permitted browser request origins. |
| `DATABASE_TYPE` | Selects SQLite or PostgreSQL. |
| `SQLITE_FILENAME` | SQLite file location. |
| `POSTGRES_DATABASE_URL` | PostgreSQL hostname, such as `localhost`; despite its name, this is not a connection URI. |
| `POSTGRES_PORT` | PostgreSQL listening port. |
| `POSTGRES_USER` | PostgreSQL username. |
| `POSTGRES_PASSWORD` | PostgreSQL password. |
| `POSTGRES_DATABASE_NAME` | PostgreSQL database name. |
| `OPENAI_API_KEY` | OpenAI provider credential, when that provider is enabled. |

The checked-in backend defaults include this repository's development tunnel.
Set explicit origins for your deployment rather than relying on those defaults.
See [Setup](../getting-started/setup.md#4-environment-variables) for a loopback example,
[Configuration](../getting-started/configuration.md) for provider settings, and
[Authentication Setup](../deployment/authentication-setup.md) for required auth secrets.

Use ignored `.env` files for local values and a secret store for deployed credentials.
For arbitrary typed-key overrides, see [Environment variable overrides](./config.md#environment-variable-overrides).

## Frontend

The React frontend reads `VITE_*` settings. During development, Vite loads them from
`apps/frontend/.env`. The Docker image supplies runtime values through `env-config.js`;
nonempty runtime values take precedence over build-time values for keys included
in `apps/frontend/public/env-config.template.js`. The current template does not
include `VITE_GAIA_AUTH_TOTP_ENABLED` or
`VITE_GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED`; supply those at build time and rebuild
the frontend image to change them. Setting them only in the container environment
does not override their build-time values.

| Variable | Purpose |
| --- | --- |
| `VITE_API_BASE_URL` | Backend origin, without the API prefix. |
| `VITE_API_BASE_PATH` | API prefix appended to the origin; defaults to `/api/v1`. |
| `VITE_CLIENT_ID` | Public client identifier where required by the sign-in flow. |
| `VITE_AUTHORITY` | Optional Entra authority fallback; backend capabilities remain authoritative. |
| `VITE_REDIRECT_URI` | Browser sign-in callback URL. |
| `VITE_LOGOUT_REDIRECT_URI` | Browser logout callback URL. |
| `VITE_SCOPES` | Comma-separated browser authentication scopes. |
| `VITE_GAIA_AUTH_EMAIL_ENABLED` | Compatibility setting; sign-in availability comes from backend capabilities. |
| `VITE_GAIA_AUTH_PASSKEY_ENABLED` | Passkey availability hint in linked-account settings. |
| `VITE_GAIA_AUTH_TOTP_ENABLED` | Enables authenticator-app controls in account settings. |
| `VITE_GAIA_AUTH_ENTRA_ENABLED` | Compatibility setting; Microsoft sign-in availability comes from backend capabilities. |
| `VITE_GAIA_AUTH_APPLE_ENABLED` | Compatibility setting; Apple sign-in availability comes from backend capabilities. |
| `VITE_GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED` | Enables Entra logout after the local session ends. |

Sign-in methods are advertised by `/auth/capabilities`. Client settings do not
enable or authorize backend features. Configure the matching backend capability and allowed origins as well.
Restart Vite after editing its environment file.
