---
title: Account DELETE request migration
---

Three account-management operations now use DELETE requests without JSON bodies.
Authentication, authorization, CSRF protection and operation-specific verification
requirements are unchanged.

## Request changes

Paths below are relative to the configured API prefix, normally `/api/v1`.

| Operation | Previous request | New request |
| --- | --- | --- |
| Remove an allowed email | `DELETE /admin/allowed-users` with `{ "email": "alex+test@example.com" }` | `DELETE /admin/allowed-users/alex%2Btest%40example.com` |
| Disable TOTP | `DELETE /auth/totp` with an optional `passkeyVerificationToken` property | Same URL; send optional proof in `X-Passkey-Verification-Token` |
| Unlink an identity | `DELETE /users/me/identities/{identityId}` with an optional `passkeyVerificationToken` property | Same URL; send optional proof in `X-Passkey-Verification-Token` |

Encode the email as one URL path segment. The backend validates the decoded email
using the same email schema as allowlist additions. Allowlist additions and listing
remain `POST /admin/allowed-users` and `GET /admin/allowed-users`.

```http
DELETE /api/v1/admin/allowed-users/alex%2Btest%40example.com
Authorization: Bearer <access-token>
X-Passkey-Verification-Token: <operation-verification-token>
```

The verification header is optional when the current session already satisfies the
operation's assurance policy. Otherwise, complete the existing verification flow
for that action and retry with the returned token. An invalid or missing proof does
not bypass that policy. Cookie-authenticated browser requests must still send their
CSRF header. Do not put verification tokens in URLs or logs.

## Clients and rollout

The TypeScript SDK's `removeAllowedUser`, `disableTotp` and `unlinkIdentity` methods
retain their signatures. Their transport implementation constructs the new requests.
The browser and Node SDKs inherit these changes; the admin frontend's direct
allowlist transport is updated separately. The admin CLI uses `AdminClient`, so its
command syntax stays unchanged. Native Android, iOS and Windows clients need the
corresponding transport updates.

This is a coordinated API migration. The former allowlist DELETE URL is removed,
and TOTP/identity deletion no longer reads verification tokens from request bodies.
Upgrade the backend and consuming clients together; do not deploy the backend
change while supported installed clients still depend on the old requests. If a
staggered rollout is required, retain and document a deprecated compatibility
endpoint until those clients have migrated.

Removal responses remain unchanged: allowlist removal returns `200` with text;
TOTP removal and identity unlinking return `204`. Existing assurance challenges,
ownership checks and final-owner protections still apply.
