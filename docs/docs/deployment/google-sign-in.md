---
sidebar_position: 3
---

# Google Sign-In

GAIA supports Google as a first-party human sign-in method through Google Identity Services (GIS).
The hosted GAIA login portal renders Google's official button and exchanges the returned ID token
with the backend immediately. Ordinary browser sign-in and browser-based identity linking retain
Google's popup UX. A native client's hosted login uses Google's full-page redirect UX because
platform Custom Tabs may reject popup activity launches. Android, WinUI, iOS, and both CLIs still
receive only a GAIA Authorization Code with PKCE; no native client receives a Google token. Identity
linking remains a separate, provider-scoped flow that cannot create or replace a GAIA session.

```text
Browser or native GAIA authorization
  -> hosted GAIA login portal
  -> official Google button
  -> popup for web, or exact backend POST for native hosted login
  -> short-lived Google ID token plus GAIA nonce and one-time challenge
  -> GAIA verification and one-time challenge consumption
  -> ordinary GAIA authorization session
```

Google sign-in is authentication only. It does not authorize Gmail, Drive, Calendar, or any other
Google API. Optional Google integrations require a separate explicit OAuth grant.

## Fresh-Clone Quickstart

For a new deployment, complete these steps in order:

1. Create separate Google Cloud projects for development and production.
2. Configure Google Auth Platform branding, monitored support/developer contacts, homepage, privacy
   policy, and terms URLs.
3. Create one **Web application** OAuth client per environment.
4. Add every exact frontend JavaScript origin and the environment's exact backend GIS redirect URI.
5. Set `GAIA_AUTH_GOOGLE_ENABLED=true`, the public `GOOGLE_AUTH_CLIENT_ID`, the two exact redirect
   endpoints, and the shared state-cookie domain on the backend. GAIA never uses the generated
   Google client secret.
6. Apply the narrow GIS CSP and `Cross-Origin-Opener-Policy` headers to the frontend proxy.
7. Start GAIA and inspect `GET /auth/capabilities`; Google must be enabled with the expected public
   client ID before the UI renders the button.
8. Test new login, returning login, account chooser, explicit linking, collision handling, unlinking,
   and the session's **Authenticated with Google** provenance label.
9. Verify owned domains and publish the production Google Auth Platform application only after the
   production origin and policy pages are final.

## 1. Create Separate Cloud Projects

Use separate Google Cloud projects for development and production. This prevents local origins and
test users from becoming part of the production trust boundary.

Suggested names:

```text
GAIA Framework Development
GAIA Framework Production
```

In each project, open **Google Auth Platform** and configure:

- application name: the name your users will recognize;
- support and developer contact: an actively monitored deployment address;
- homepage: your deployment’s website, for example `https://example.org`;
- privacy policy: `https://example.org/privacy`;
- terms: `https://example.org/terms`;
- requested scopes: `openid`, `email`, and `profile` only.

Google's **User support email** is not a free-text field. It must be either an
address belonging to a project owner/editor or a Google Group managed by the
signed-in administrator. Create the monitored support Group before configuring
branding when the administrator's personal or business-admin address should not
be shown to users. The separate developer-contact field accepts the monitored
address that should receive Google compliance and verification notices.

Self-hosted operators should use policy pages and contact details they control. Do not claim the
GAIA Framework hosted policy governs an independently operated deployment.

## 2. Create A Web OAuth Client

Create one OAuth client of type **Web application** in each project. Ordinary web login uses the
GIS JavaScript popup callback. Native hosted login uses the same public Web client with an exact
GIS POST redirect URI owned by the GAIA backend.

Development authorized origins normally include:

```text
http://localhost:3000
http://localhost:3002
https://<current-development-tunnel-host>
```

Production initially includes:

```text
https://app.example.test
```

Add these exact authorized redirect URIs (one to each environment's Web client). Replace the
production host with the deployment's public API host:

```text
https://<current-development-tunnel-host>/api/v1/auth/google/redirect
https://api.example.test/v1/auth/google/redirect
```

Do not authorize the frontend completion page as a Google redirect URI. Google posts only to the
backend endpoint. The backend verifies Google's double-submit CSRF token and the one-time GAIA
challenge, establishes the host-only GAIA session cookies, stores a five-minute encrypted one-use
result cookie, and returns `303` to the configured frontend completion page. Credentials, challenge
values, and error details are never placed in that URL.

Add an Admin origin only when an Admin frontend is actually deployed at a distinct origin. Origins
must match scheme, host, and port exactly and must not contain a path or trailing wildcard.

Google may display a generated client secret for a Web client. GAIA does not use it. Do not place
that secret in `.env`, Azure App Service, Kubernetes, a browser build, or source control. GAIA needs
only the public client ID ending in `.apps.googleusercontent.com`.

### Add The iOS Client For Native Account Linking

Primary iOS sign-in still opens GAIA's hosted login portal. To let an already authenticated iOS
user link a Google identity from Account Access, create an additional Google OAuth client of type
**iOS** with bundle ID:

```text
com.example.gaia
```

Configure the iOS app with three environment-specific build settings:

```text
GID_CLIENT_ID=<the iOS OAuth client ID>
GID_SERVER_CLIENT_ID=<the Web OAuth client ID used by the GAIA backend>
GID_REVERSED_CLIENT_ID=<the reversed iOS client ID URL scheme>
```

`GID_SERVER_CLIENT_ID` is deliberately the Web client ID from `GOOGLE_AUTH_CLIENT_ID`. Google signs
the native ID token for that server audience, and GAIA verifies that exact audience before it
consumes the one-time identity-link token. Never configure or ship a Google client secret. The app
requests only identity scopes and signs out the transient Google SDK session after completion so a
later linking attempt offers an explicit account choice.

## 3. Configure GAIA

Google remains disabled by default. For local development, add only these values to the ignored
`apps/backend/.env`:

```env
GAIA_AUTH_GOOGLE_ENABLED=true
GOOGLE_AUTH_CLIENT_ID=123456789-example.apps.googleusercontent.com
GOOGLE_AUTH_REDIRECT_URI=https://<current-development-tunnel-host>/api/v1/auth/google/redirect
GOOGLE_AUTH_REDIRECT_COMPLETION_URI=https://<current-development-tunnel-host>/auth/google/redirect-complete
GOOGLE_AUTH_STATE_COOKIE_DOMAIN=<current-development-tunnel-host>
GOOGLE_AUTH_ALLOWED_HOSTED_DOMAINS=[]
GOOGLE_AUTH_CHALLENGE_TTL_MINUTES=5
```

For a hosted production service, replace these placeholders with that deployment's API host,
frontend host, and parent cookie domain. The example below is internally valid: both redirect
hosts are under `example.test`, and `https://app.example.test` must also be present in
`frontendAllowedUrls`.

```env
GOOGLE_AUTH_REDIRECT_URI=https://api.example.test/v1/auth/google/redirect
GOOGLE_AUTH_REDIRECT_COMPLETION_URI=https://app.example.test/auth/google/redirect-complete
GOOGLE_AUTH_STATE_COOKIE_DOMAIN=example.test
```

The redirect and completion values accept HTTPS only, exact supported paths, and no credentials,
port, query, or fragment. Their hosts must be the configured cookie domain or its subdomains, and
the completion origin must be present in `frontendAllowedUrls`.

`GOOGLE_AUTH_ALLOWED_HOSTED_DOMAINS` is optional. Leave it empty to allow all verified Google
accounts. When populated, GAIA requires an exact match against Google's signed `hd` claim. It is an
organization restriction, not an email-suffix check.

The backend exposes enabled methods through `GET /auth/capabilities`. Main and Admin frontends use
that response as the rendering authority, so there is no Google enablement flag in frontend builds.
The response may include the public client ID and never includes credentials.

### Docker

Pass the same Google environment values to the backend container. The frontend needs only normal
API connectivity and the GIS Content Security Policy. Rebuild frontend images when Nginx templates
change, but do not inject the Google client ID into the image.

### Azure App Service

Set the Google values as backend App Service settings. The client ID and endpoint metadata are
public and may be ordinary settings. No Key Vault secret is required for Google authentication.
Ensure the externally visible frontend origin and exact backend redirect URI are authorized in
Google Cloud, then restart the backend after changing enablement.

### Kubernetes And Helm

Put the nested `auth.providers.google` block in GAIA's non-secret runtime ConfigMap. The chart example
shows the shape. Do not add a Google client secret to `gaia-backend-env` or an ExternalSecret.

### Local Nginx And Tunnels

When a local reverse proxy or tunnel serves the login page, add that exact HTTPS origin and backend
redirect URI to the development Web client. Configure the proxy with the GIS CSP sources and
`Cross-Origin-Opener-Policy: same-origin-allow-popups`, then reload the actual local Nginx process.
Do not authorize `/login`, `/auth/callback`, or the frontend completion path as Google redirect URIs.
If the tunnel hostname changes, update the Google client before testing again.

## 4. Browser Security Headers

The login frontend must permit only the GIS origins required by Google's button:

```text
script-src  https://accounts.google.com/gsi/client
style-src   https://accounts.google.com/gsi/style
frame-src   https://accounts.google.com/gsi/
connect-src https://accounts.google.com/gsi/
```

Keep the deployment's existing `self`, media, and WebSocket policies as needed. GAIA's Nginx
templates also send:

```text
Cross-Origin-Opener-Policy: same-origin-allow-popups
```

This allows the GIS popup to communicate with the opener without weakening cross-origin resource
access. Do not replace the policy with wildcard script, frame, or connection sources.

## 5. Account And Recovery Rules

GAIA identifies a Google identity by Google's stable `sub`, never by email. A returning user is
resolved by that provider identity. GAIA never auto-merges an existing account merely because the
Google email matches it.

If an email collision occurs:

1. Sign in with an existing GAIA method.
2. Open **Account Access**.
3. Explicitly link the Google identity.
4. Complete any required fresh-assurance check.

For Gmail addresses and Google Workspace identities with a signed hosted-domain claim, GAIA may
use the verified address as a recovery contact. A third-party email used to create a Google Account
is accepted for sign-in, but GAIA requires its own email-confirmation flow before that address gains
recovery authority.

Unlinking Google is blocked when it would remove the last usable first-party sign-in method.
Linking or unlinking Google never changes `users.email`. A user changes that canonical address only
through the separately verified **Account email** workflow, which confirms the new mailbox and
preserves linked Google subjects unchanged.

Google authentication does not require GAIA's SMTP adapter. A deployment with `EMAIL_ENABLED=false`
can still create and resume Google-authenticated sessions, but Google/passkey authorization cannot
replace mailbox confirmation: canonical email changes and email recovery remain unavailable. For an
SSO-first deployment that still supports verified contact and recovery workflows, use
`GAIA_AUTH_EMAIL_ENABLED=false` with `EMAIL_ENABLED=true`.

## 6. Testing And Publication

Keep the development project's audience in testing mode and add named test users. Test:

- new and returning accounts;
- explicit account linking and unlink protection;
- existing-email collision behavior;
- account chooser and popup cancellation;
- TOTP continuation;
- recent-auth self-service verification;
- web, Admin, WinUI, iOS, CLI, and Admin CLI hosted authorization.

Before publishing production, verify ownership of every authorized domain and complete Google's
brand review. The homepage, privacy policy, terms, application name, and authorized origins must be
public, stable, and consistent. Production publication and verification are Google Console actions;
they do not require broader Google API scopes.

## Troubleshooting

### Google button is absent

- Confirm `GAIA_AUTH_GOOGLE_ENABLED=true` on the backend.
- Check `GET /auth/capabilities` and backend startup validation.
- Confirm the client ID is a Web OAuth client ID.
- Inspect CSP errors for blocked GIS script, style, frame, or connection origins.

### Origin is not allowed

Add the exact browser origin to the correct Google Cloud project. Do not add paths, callback URLs,
wildcards, or the backend origin unless the browser itself is served there.

### Account must be linked

This is deliberate protection against email-based account takeover. Sign in through an existing
method and link Google from Account Access.

### Hosted domain is rejected

The allowlist matches Google's signed `hd` claim exactly. Consumer accounts and third-party Google
Accounts do not have an acceptable hosted-domain claim even when their email text appears similar.

### Native app does not show a Google SDK screen

For primary sign-in, this is expected: native clients open the centralized GAIA authorization
portal, and the native callback receives only a one-time GAIA authorization code. For **iOS Account
Access linking**, the app should show Google's native account chooser. For **WinUI Account Access
linking**, the system browser should open `/account-access/google/link`, which renders only the GIS
button and returns to an exact `127.0.0.1` loopback callback. Neither linking path visits `/login` or
creates a second GAIA session.

## References

- [Display the Sign in with Google button](https://developers.google.com/identity/gsi/web/guides/display-button)
- [GIS JavaScript API](https://developers.google.com/identity/gsi/web/reference/js-reference)
- [Verify Google ID tokens on a server](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
- [Google Sign-In for iOS](https://developers.google.com/identity/sign-in/ios/start-integrating)
- [Google authentication policy compliance](https://developers.google.com/identity/verification/authentication-policy-compliance)
- [Google brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
