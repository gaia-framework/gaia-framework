# Microsoft Entra Authentication And Multitenancy

GAIA validates Microsoft delegated user credentials itself and then applies a separate organizational-tenant policy. Accepting a tenant proves where an identity came from; it does not bypass GAIA account admission, allowed-user rules, account status, MFA, or session policy.

## Choose A Tenant Policy

| Mode | Accepted organizational accounts | Registration requirement |
|---|---|---|
| `single` | Only `appRegistrationTenantId` | Single-tenant is sufficient unless personal accounts are enabled |
| `allowlist` | Only the complete `allowedTenantIds` list | Multitenant organizational registration |
| `any_organization` | Any cryptographically valid Entra organization | Multitenant organizational registration |

`enablePersonalAccounts` is independent. When enabled, consumer Microsoft accounts are accepted in addition to the configured organizational policy.

The default is `single`. Upgrading GAIA never broadens tenant access automatically. An allowlist is complete: the app-registration tenant is not added implicitly.
`appRegistrationTenantId` is required in every mode so the deployment always records which tenant owns its Entra application registrations, even when that tenant is intentionally absent from an allowlist.

## Register the API and browser clients

1. In **Microsoft Entra admin center → App registrations**, register an application for the GAIA API. Record its **Directory (tenant) ID** and **Application (client) ID**. Choose account types matching the policy above. Use **Accounts in any organizational directory and personal Microsoft accounts** if personal accounts are enabled. [Register an application](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app).
2. On the **API registration**, open **Manifest**, set `api.requestedAccessTokenVersion` to `2`, and save. GAIA checks the tenant's v2 issuer and the API's application ID as the audience. An organizational-only registration can otherwise issue v1 tokens even when the browser uses a v2 authorization endpoint. Under **Expose an API**, set the Application ID URI (for example, `api://<api-application-id>`) and create a delegated scope named `api.access`. [Access-token formats](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens#token-formats) · [Expose a delegated API permission](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-configure-app-expose-web-apis).
3. Register the user-facing React app and the Admin frontend as public browser clients with compatible account types. For each registration, use the **Single-page application** platform. Under **API permissions → Add a permission → My APIs**, select the GAIA API and its delegated scope. Grant consent according to the tenant's policy. [Configure a single-page application](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-spa-app-registration).
4. Register the exact redirect URIs the browser will send. For a user frontend on `https://chat.example.org`, use `https://chat.example.org/auth/callback` and `https://chat.example.org/auth/logout`. For Admin on `https://admin.example.org`, use the same paths on that origin. If Admin is mounted under `/admin/`, include the prefix, for example `https://chat.example.org/admin/auth/callback` and `https://chat.example.org/admin/auth/logout`. Register your development URLs separately.
5. Set each frontend's `VITE_CLIENT_ID` to **that browser application's** ID. Set `VITE_SCOPES` to the comma-separated scopes including the full delegated scope URI. Leave `VITE_AUTHORITY` empty to discover the authority from GAIA. The following example is for the chat site. For Admin, replace the browser client ID and both browser callback URLs with the values registered for Admin. The API client ID and API scope stay the same. Only public values belong in these settings.

   ```dotenv
   VITE_GAIA_AUTH_ENTRA_ENABLED=true
   VITE_CLIENT_ID=<chat-browser-application-id>
   VITE_SCOPES=openid,profile,email,api://<api-application-id>/api.access
   VITE_API_BASE_URL=https://api.example.org
   VITE_API_BASE_PATH=/api/v1
   VITE_REDIRECT_URI=https://chat.example.org/auth/callback
   VITE_LOGOUT_REDIRECT_URI=https://chat.example.org/auth/logout
   ```

Android, iOS and Windows use the server-discovered hosted flow. Configure their GAIA callbacks for the app distribution separately; each app hands sign-in or account linking to the browser. See [native server discovery](../native-server-discovery.md). The Outlook/OneDrive integration has its own registration and permissions. [Configure Microsoft integrations](../microsoft-workspace.md).

## Configure GAIA

Set `MS_ENTRA_ID_APP_CLIENT_ID` to the **API** application's ID and `MS_ENTRA_APP_REGISTRATION_TENANT_ID` to its directory ID. Replace the two example IDs below. Keep `MS_ENTRA_REQUIRED_DELEGATED_SCOPES` in sync with the scope name you exposed.

Single tenant:

```env
GAIA_AUTH_AZURE_ENABLED=true
MS_ENTRA_ID_APP_CLIENT_ID=00000000-0000-0000-0000-000000000002
MS_ENTRA_APP_REGISTRATION_TENANT_ID=00000000-0000-0000-0000-000000000001
MS_ENTRA_ORGANIZATION_TENANT_MODE=single
MS_ENTRA_ALLOWED_TENANT_IDS=[]
MS_ENTRA_ENABLE_PERSONAL_ACCOUNTS=false
MS_ENTRA_REQUIRED_DELEGATED_SCOPES=api.access
```

Explicit organization allowlist:

```env
MS_ENTRA_ORGANIZATION_TENANT_MODE=allowlist
MS_ENTRA_ALLOWED_TENANT_IDS=["00000000-0000-4000-8000-000000000010","00000000-0000-4000-8000-000000000011"]
```

All organizations plus personal accounts:

```env
MS_ENTRA_ORGANIZATION_TENANT_MODE=any_organization
MS_ENTRA_ALLOWED_TENANT_IDS=[]
MS_ENTRA_ENABLE_PERSONAL_ACCOUNTS=true
```

Deprecated audience, issuer, metadata, and consumer-tenant settings are accepted only when they match GAIA's canonical values; remove them from new deployments.

The backend exposes a safe authority through `GET /auth/capabilities`:

- tenant-specific for `single` without personal accounts;
- `organizations` for multitenant organizational modes;
- `common` whenever personal accounts are enabled.

The hosted React and Admin clients use this authority. The list of accepted tenant IDs stays on the backend.

## Admit a user to this GAIA installation

Entra validates identity. GAIA separately decides whether that person can use this installation. With the default `GAIA_ACCESS_MODE=restricted`, sign in to Admin as the [initial owner](../owner-bootstrap.md) or another administrator, open **Allowed Users → Add User**, and add the address that the person will use to sign in. Send them the GAIA website address yourself. Adding the address creates an allowlist entry and does not send an invitation or grant an admin role.

`GAIA_ACCESS_MODE=open` removes the email allowlist requirement. The configured Entra tenant policy, sign-in requirements, account status and role checks still apply. Only owners and administrators can sign in to Admin. [Manage users and roles](../../using-gaia/clients/admin-dashboard.md#grant-access-and-manage-roles).

## Identity And Session Semantics

GAIA keys organizational Microsoft identities by tenant and object ID:

```text
entra-org:{tenantId} + oid
```

Consumer identities use `entra-consumer + sub`. The same `oid` in two organizations therefore represents two distinct identities. B2B guest identities are also tenant-specific and are never merged by email.

Microsoft identities are always persisted with a verified namespace: `entra-org:<tenant-id>` for organizational accounts and `entra-consumer` for personal Microsoft accounts. GAIA does not infer tenant ownership from an email address or accept unqualified Microsoft identities.

Microsoft sessions record whether they are organizational or personal and the tenant that authenticated them. Refresh, WebSocket validation, native OAuth exchange, and session restoration reapply the current policy. Removing a tenant blocks new authentication and active-session refresh; linked identities remain visible and may be unlinked.

## Prepare A Deployment For Multitenancy

Run the commands with the same backend image and database configuration used by the deployment:

```bash
yarn workspace @gaia-framework/backend auth:msentra status
yarn workspace @gaia-framework/backend auth:msentra prepare-multitenancy
yarn workspace @gaia-framework/backend auth:msentra revoke-disallowed
```

`status` returns counts only. `prepare-multitenancy` revokes active legacy Microsoft sessions that lack tenant provenance. It must report `ready: true` before changing from `single`. After any allowlist or personal-account policy change, run `revoke-disallowed` to revoke sessions that no longer satisfy policy.

Recommended rollout:

1. Deploy the new schema and backend while still configured as `single`.
2. Validate existing Microsoft login, linking, refresh, WebSockets, and native clients.
3. Update Entra registrations to compatible multitenant account types.
4. Obtain required administrator consent from intended organizations.
5. Run `status`, then `prepare-multitenancy`.
6. Change to an explicit allowlist and restart all API/worker processes.
7. Run `revoke-disallowed` and test sign-in with an account from each intended tenant and verify an excluded tenant is denied.
8. Enable `any_organization` only after a separate security and account-admission review.

Rollback to `single`, restart all processes, and run `revoke-disallowed`. This preserves linked identities and revokes sessions that the restored policy no longer accepts.

## Deployment Surfaces

- Local and Docker: set the environment variables on the backend process. Client authority comes from `/auth/capabilities`.
- Azure App Service: store tenant policy values as App Settings. Treat changes as security-sensitive deployment changes and restart every instance.
- Helm/Kubernetes: place non-secret policy values in controlled configuration and client IDs in the deployment's existing secret/config mechanism. Run the audit command as an operator job using the exact reviewed backend image before changing modes.

Tenant IDs and client IDs are identifiers, not secrets, but the allowlist is intentionally not exposed by GAIA APIs. Never log Microsoft credentials, token claims, callback URLs, or raw AADSTS responses.

## Troubleshooting

- **Administrator approval required**: the user's tenant requires an administrator to consent to GAIA. Consent must be granted in that organization; changing GAIA's allowlist cannot bypass it.
- **Organization not allowed**: the token is valid but its `tid` is outside the configured policy.
- **Personal accounts disabled**: enable the explicit personal-account switch and use a registration that supports consumer accounts.
- **Delegated scope required**: request the configured API scope. App-only `roles` tokens cannot establish human sessions.
- **Authority conflict**: remove stale frontend/native authority overrides. Backend capabilities are authoritative.
- **Tenant removed while signed in**: run `revoke-disallowed`; authoritative HTTP/WebSocket checks and refresh also deny the session under the current policy.

See Microsoft's guidance for [single- and multitenant account types](https://learn.microsoft.com/en-us/entra/identity-platform/single-and-multi-tenant-apps), [consent](https://learn.microsoft.com/en-us/entra/identity-platform/consent-types-developer), and [multitenant access-token validation](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens).
