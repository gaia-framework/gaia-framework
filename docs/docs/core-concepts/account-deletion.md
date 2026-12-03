---
sidebar_position: 2
---

# Account Deletion and Duplicate Account Resolution

GAIA provides two distinct flows for account deletion:

## 1. Duplicate Account Resolution (Destructive Cleanup)

This flow is for users who accidentally created a duplicate account (e.g., signed in with the wrong provider) and need to release a sign-in method for linking to their real account.

- **Explicit, destructive action**: This will permanently delete the duplicate account and all its data.
- **Deletion summary**: After the delete request succeeds, the client shows the returned summary of removed data (conversations, integrations, API keys, and workspaces).
- **Session revocation**: All sessions are revoked immediately.
- **Provider release**: All first-party sign-in methods are released for linking elsewhere.
- **No recovery**: This action cannot be undone.
- **UI/UX**: The settings modal has a dedicated "Account" section with a clear, destructive button and confirmation dialog.
- **No recovery**: There is no recovery token for this flow. It is intended only for removing the wrong extra account.

## 2. Normal Recoverable Deletion {#2-normal-recoverable-deletion-jarvis-style}

This flow is for users who want to delete their main account but may want to recover it within a grace period.

- **Lifecycle states**: Accounts move from `active` → `pending_deletion` → `purged` after a delay (e.g., 7–30 days).
- **Immediate lockout**: The account becomes inaccessible and all sessions are revoked immediately.
- **Recovery window**: The user can recover the account during the grace period.
- **Provider reservation**: First-party identities remain reserved during the recovery window.
- **Final purge**: After the window, all data is permanently deleted and identities are released.
- **Recovery email**: A signed recovery token is emailed to the user. The frontend recovery page consumes that token and restores the account to `active`.
- **Delivery requirement**: Recoverable deletion is unavailable when outbound email delivery is disabled. GAIA rejects the request before issuing a recovery token or changing account state; immediate duplicate-account cleanup remains a separate, non-recoverable flow.

## API Endpoints

- `POST /users/me/resolve-duplicate` — Destroys the current account and releases its sign-in methods (for duplicate cleanup only).
- `POST /users/me/deletion/request` — Schedules recoverable deletion for the authenticated account.
- `POST /users/recover` — Restores a `pending_deletion` account using a valid recovery token.
- `POST /users/recover/resend` — Public generic recovery-email resend endpoint that never reveals whether the email belongs to a pending-deletion account.
- `POST /users/recover-access/request` — Starts delayed locked-out account-access recovery for an active account without revealing whether the email is recoverable.
- `POST /users/recover-access/status` — Validates the emailed access-recovery token, marks email verification, and returns current request status.
- `POST /users/recover-access/complete` — Completes a ready access-recovery request and restores access by replacing active factors.
- `POST /users/recover-access/cancel` — Cancels an in-flight access-recovery request.
- `GET /admin/recovery/access-requests` — Lists pending privileged account-access recovery approvals.
- `POST /admin/recovery/access-requests/:id/approve` — Approves a privileged access-recovery request.
- `POST /admin/recovery/access-requests/:id/reject` — Rejects a privileged access-recovery request.
- `POST /auth/self-service-verification/start` — Starts a short-lived verification challenge for a federated sign-in method before a sensitive self-service action.
- `POST /auth/self-service-verification/msentra/complete` — Completes the Microsoft verification challenge and returns a one-time verification token.

## Frontend Routes

- `/recover-account?token=...` — Recovery landing page used from the emailed account recovery link.
- `/recover-account?mode=access&token=...` — Locked-out access recovery page used from the emailed delayed-recovery link.

## Configuration

- `auth.emailChanges.confirmationTtlMinutes` — Shared confirmation window for registration, email sign-in, and canonical account email reservations.
- `auth.accountDeletion.recoveryWindowHours` — Time a user remains recoverable before purge.
- `auth.assurance.recentAuthMaxAgeMinutes` — Maximum accepted bearer-token age for recent-auth based elevated assurance.
- `auth.accountDeletion.purgeBatchSize` — Maximum users purged per maintenance pass.
- `auth.assurance.actions.accountDeletion.requiredLevel` — Required assurance level for recoverable deletion.
- `auth.assurance.actions.duplicateResolution.requiredLevel` — Required assurance level for duplicate-account cleanup.
- `auth.selfServiceVerification.challengeTtlMinutes` — Lifetime of the temporary Microsoft, Apple, or Google verification challenge.
- `auth.selfServiceVerification.tokenTtlMinutes` — Lifetime of the short-lived step-up verification token used by destructive self-service actions.
- `auth.accountRecovery.recoverRateLimitWindowMinutes` / `auth.accountRecovery.recoverRateLimitMaxRequests` — IP-based throttle for `POST /users/recover`.
- `auth.accountRecovery.issueRateLimitWindowMinutes` / `auth.accountRecovery.issueRateLimitMaxRequests` — Authenticated throttle for repeated deletion / recovery-email issuance attempts.
- `auth.accountRecovery.resendCooldownMinutes` — Minimum time between recovery-email resends for the same pending-deletion account.
- `auth.accountRecovery.suspiciousFailuresWindowMinutes` / `auth.accountRecovery.suspiciousFailuresThreshold` — Threshold for suspicious repeated failed recovery attempts.
- `auth.accountRecovery.suspiciousAlertCooldownMinutes` — Minimum time between suspicious-recovery notification emails.
- `auth.accountAccessRecovery.requestRateLimitWindowMinutes` / `auth.accountAccessRecovery.requestRateLimitMaxRequests` — Public request throttle for delayed locked-out recovery.
- `auth.accountAccessRecovery.completeRateLimitWindowMinutes` / `auth.accountAccessRecovery.completeRateLimitMaxRequests` — Public completion throttle for delayed locked-out recovery.
- `auth.accountAccessRecovery.userRecoveryDelayMinutes` — Delay before a normal end-user locked-out recovery can complete.
- `auth.accountAccessRecovery.privilegedRecoveryDelayMinutes` — Delay before a privileged recovery can even become eligible for approval.
- `auth.accountAccessRecovery.tokenTtlHours` — Lifetime of the emailed locked-out recovery token.
- `auth.accountAccessRecovery.requirePrivilegedApprovalForAdminRoles` — Whether `admin` and `owner` recoveries require explicit privileged approval.
- `auth.accountAccessRecovery.temporaryLockThreshold` / `auth.accountAccessRecovery.temporaryLockWindowMinutes` / `auth.accountAccessRecovery.temporaryLockDurationMinutes` — Account-access recovery lock policy triggered by repeated failed or blocked attempts.
- `auth.assurance.actions.adminAccountAccessRecoveryApproval.requiredLevel` — Assurance level required to approve or reject privileged locked-out recoveries.
- `auth.turnstile.*` — Optional Cloudflare Turnstile enforcement for repeated public forgot-password and recovery-resend attempts.

### Self-Service Verification Configuration

The `auth.selfServiceVerification` block controls the short-lived step-up flow used by federated-only accounts.

- `challengeTtlMinutes` is the lifetime of the provider-verification challenge token. This token exists only to bridge the provider verification ceremony and the protected destructive action.
- `tokenTtlMinutes` is the lifetime of the one-time verification token returned after a successful provider verification. That token is consumed by the next destructive action.

This configuration does **not** change standard login, refresh-token rotation, or normal API authorization. It only affects destructive self-service actions that now require fresh proof that the user still controls the federated identity.

Example:

```yaml
auth:
	assurance:
		recentAuthMaxAgeMinutes: 15
		actions:
			accountDeletion:
				requiredLevel: elevated
			duplicateResolution:
				requiredLevel: elevated
	selfServiceVerification:
		challengeTtlMinutes: 10
		tokenTtlMinutes: 10
```

### Account Recovery Hardening Configuration

The `auth.accountRecovery` block controls abuse resistance around account recovery and deletion issuance.

- `recoverRateLimitWindowMinutes` and `recoverRateLimitMaxRequests` throttle `POST /users/recover` by IP.
- `issueRateLimitWindowMinutes` and `issueRateLimitMaxRequests` throttle repeated authenticated deletion or recovery-email issuance attempts.
- `resendCooldownMinutes` adds a server-side cooldown for `POST /users/recover/resend` so a known pending-deletion account cannot be emailed repeatedly even if an attacker keeps hitting the public resend endpoint.
- `suspiciousFailuresWindowMinutes` and `suspiciousFailuresThreshold` define when repeated failed recovery attempts become suspicious.
- `suspiciousAlertCooldownMinutes` prevents repeated warning emails from being sent too frequently for the same account.

Example:

```yaml
auth:
	accountRecovery:
		recoverRateLimitWindowMinutes: 15
		recoverRateLimitMaxRequests: 10
		issueRateLimitWindowMinutes: 60
		issueRateLimitMaxRequests: 5
		suspiciousFailuresWindowMinutes: 30
		suspiciousFailuresThreshold: 3
		suspiciousAlertCooldownMinutes: 240
	accountAccessRecovery:
		requestRateLimitWindowMinutes: 60
		requestRateLimitMaxRequests: 5
		completeRateLimitWindowMinutes: 15
		completeRateLimitMaxRequests: 10
		userRecoveryDelayMinutes: 60
		privilegedRecoveryDelayMinutes: 240
		requirePrivilegedApprovalForAdminRoles: true
```

## UI/UX

- The settings modal has a dedicated "Account" section for deletion and duplicate resolution.
- Destructive actions require explicit confirmation dialogs with clear, irreversible warnings.
- The duplicate resolution flow is visually distinct from normal deletion.
- Recoverable deletion requires the user to type `DELETE MY ACCOUNT` and then satisfy the configured assurance policy.
- A fresh interactive GAIA session can satisfy `baseline` or `elevated` policy directly.
- Email-password users can still satisfy `elevated` assurance by re-entering the current password when the active session is no longer fresh enough.
- Federated-only accounts can satisfy `elevated` assurance with a fresh Microsoft, Apple, or Google verification token.
- `phishing_resistant` policy requires either a passkey-authenticated session or a fresh passkey step-up token.
- If a user has multiple linked Microsoft, Apple, or Google identities, any still-linked identity for that provider can satisfy the verification step.

## Security

GAIA rejects owner demotion, deletion, deactivation, purge, or removal of the final usable primary
sign-in method with `409 last_owner_required`. At least one other active, sign-in-capable human
owner must exist before the operation can proceed. This invariant is serialized through the
permanent [owner bootstrap authority](../deployment/owner-bootstrap.md).

- Local users can satisfy destructive-action policy with a fresh interactive session or by re-entering their password when step-up is still required.
- Federated-only users can satisfy destructive-action policy with a fresh interactive session or a fresh IdP-backed verification challenge, which issues a one-time step-up token consumed by the destructive action.
- Passkey-authenticated sessions satisfy phishing-resistant policy directly, and passkey step-up tokens remain available when a stronger proof is required mid-session.
- Bearer access and refresh tokens are revoked when deletion is requested.
- Users in `pending_deletion` or `purged` cannot authenticate until recovery succeeds.
- Recovery endpoints are rate limited and repeated failed recovery attempts are recorded for abuse detection.
- Public recovery-email resend stays generic, is rate limited, and is additionally cooled down server-side per pending-deletion account to reduce inbox spam risk.
- Locked-out factor-replacement recovery is also generic on request, delayed by policy, and auditable through dedicated security events and privileged approval actions for admin accounts.
- Access-recovery tokens are rotated after first verification, and privileged approval issues a fresh continuation link instead of relying on the original emailed token indefinitely.
- Repeated failed or blocked access-recovery activity can temporarily lock the recovery request and force the attacker to wait before trying again.
- When optional Turnstile is enabled, repeated public forgot-password or recovery-resend attempts from the same IP require a valid server-verified Turnstile token before another email is issued.
- Known suspicious repeated recovery failures trigger a notification email to the affected account, subject to cooldown.
- Auditable security events are persisted for challenge creation, step-up verification success/failure, deletion requests, duplicate cleanup, recovery success, recovery failure, suspicious alerts, and recovery-endpoint rate limiting.
- Final purge runs in the maintenance worker after the recovery deadline passes.

### Account-Access Recovery Type Meanings

The public recovery page exposes five declared causes for locked-out recovery:

- lost all sign-in factors
- lost passkey device
- lost authenticator app
- federated provider unavailable
- replace password-based access

These are all accepted and validated by the backend as distinct recovery types, and each value is preserved in audit events, emails, and privileged approval review.

Current design note:

- they intentionally share one hardened delayed recovery state machine
- they are not separate “fast paths” with weaker proof requirements
- the main behavioral split today is normal user versus privileged account, not passkey-loss versus TOTP-loss versus federated-loss

This is deliberate because the security rule is that recovery must never be easier than the factor being replaced.

## Self-Service Verification Flow

This is a step-up verification flow for destructive self-service actions. It is not a replacement for sign-in.

1. A federated-only user opens account settings and chooses a destructive action.
2. The frontend calls `POST /auth/self-service-verification/start` with `provider: msentra`, `provider: apple`, or `provider: google`.
3. The backend creates a short-lived verification challenge token and records an audit event.
4. The user completes the selected provider ceremony. Microsoft and Apple use redirects; Google uses the official GIS button and a nonce-bound challenge.
5. On success, GAIA validates that the federated identity matches one of the currently linked identities on the signed-in GAIA account.
6. GAIA issues a short-lived one-time verification token tied to that specific linked provider account.
7. The frontend submits that verification token with the destructive action.
8. The backend consumes the verification token, re-checks that the linked provider account is still present, and records a success or failure security event.

This is why the flow still remains safe when a user has multiple linked Microsoft accounts. The destructive-action token is not a generic "Microsoft verified" flag. It is bound to one linked provider identity and becomes invalid if that identity is later removed.

This flow currently applies to:

- recoverable account deletion for federated-only accounts
- duplicate-account destructive cleanup for federated-only accounts

This flow does not currently apply to:

- normal Microsoft, Apple, or Google sign-in
- email/password login
- refresh-token exchange
- standard authenticated API usage outside these sensitive self-service actions

## Recovery Abuse Detection Flow

When account recovery fails, the backend records a failure security event before returning the error. For known recovery tokens tied to a user, GAIA also checks recent failure counts.

If the suspicious threshold is crossed:

- the user may receive a suspicious recovery activity email
- the alert is rate-limited by cooldown
- the alert itself is written as a security event

This gives operators an audit trail and gives users notice when recovery attempts look abusive.

## Recovery Email Resend Safety

GAIA allows users to request another recovery email without proving the account exists in the UI response.

- The resend endpoint always returns a generic success message.
- It does not reveal whether the email belongs to a pending-deletion account.
- It is rate limited.
- It is cooled down server-side per pending-deletion account.
- It can optionally require Cloudflare Turnstile after repeated requests from the same IP.
- A public resend does not invalidate earlier still-active recovery links; any active recovery link remains valid until recovery succeeds or the recovery window expires.
- A resend only sends a new recovery email; it does not authenticate the caller or grant access by itself.

This means a bad actor cannot use the resend endpoint to sign into another account. The main abuse risk is inbox spam, which is why the endpoint is intentionally generic and throttled.

---

For more details, see [Authentication](./auth.md) and [Linked Identities](./linked-identities.md).
