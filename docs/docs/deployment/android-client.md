---
sidebar_position: 4
---

# Android Client Support

GAIA supports the first-party Android client as the public OAuth client `gaia-android`. Primary
sign-in always opens the hosted GAIA login portal, where the user chooses Google, Microsoft, email,
or another enabled provider. The Android app receives only a one-time authorization code at an exact
verified HTTPS callback and exchanges it with PKCE S256.

On first launch, choose **Connect to a server**, enter your GAIA chat website, confirm the discovered server, then sign in. The website you enter can differ from the verified callback host built into the APK. See [Native app server discovery](native-server-discovery.md) for setup and routing.

The standard Android package and client ID are shown below. The example callback host represents the verified App Link domain in your signed APK. Use the exact URLs from your build or the [Android distribution](https://github.com/gaia-framework/gaia-android) when configuring a server.

| Contract | Value or example |
| --- | --- |
| Package | `com.gaiaframework.gaia` |
| OAuth client | `gaia-android` |
| OAuth callback | `https://android.example.org/oauth/native/android/callback` |
| Account Access callback | `https://android.example.org/account-access/native/android/callback` |
| Integration callback | `https://android.example.org/integrations/native/android/callback` |

Development uses the `.debug` package and a separate exact HTTPS callback on the development web
origin. Do not configure HTTP, localhost, a custom scheme, a port, a query, or a fragment for an
Android external callback.

After the hosted portal completes sign-in, the Android callback page immediately attempts a
package-bound `intent://` handoff to the configured production or development application. Set
`VITE_ANDROID_PRODUCTION_HOST` to that public hostname. The container reads it at startup through
`env-config.js`. Set `VITE_ANDROID_DEVELOPMENT_HOST` for the development callback host. Registered self-hosted callback hosts open the self-hosted package unless designated as production or development. The page
retains an **Open GAIA** action because Android browsers may require a user gesture before launching an
external application. The handoff preserves the exact HTTPS callback payload; it does not introduce a
custom-scheme redirect or relax App Link, state, PKCE, or one-time-code validation.

## OAuth and association configuration

Include `android` in the server’s complete `AUTH_CLIENT_ENABLED_NATIVE_APPS` list. Configure the identity for the APK you distribute. For an APK built for the example callback host:

```text
AUTH_CLIENT_MOBILE_ANDROID_PACKAGE_NAMES=com.gaiaframework.gaia
AUTH_CLIENT_MOBILE_ANDROID_REDIRECT_URIS=https://android.example.org/oauth/native/android/callback
AUTH_CLIENT_MOBILE_ANDROID_CERTIFICATE_SHA256_FINGERPRINTS=<colon-delimited-release-SHA-256>
```

GAIA derives Digital Asset Links statements and Android WebAuthn origins from those values. It serves
`/.well-known/assetlinks.json` as non-redirecting `application/json`. The frontend proxy must forward
that exact path, OAuth discovery, JWKS, and the existing Apple association document to the API rather
than its HTML fallback.

The association document grants both verified App Link handling and website/app credential sharing.
Android WebAuthn origins use `android:apk-key-hash:<base64url-certificate-digest>` while retaining the
configured web RP ID and all normal challenge, session, and user-verification checks. Certificate
rotation is additive: retain every still-valid signing certificate until installed applications have
migrated.

## Account Access and integrations

For a discovered server, Android starts Account Access linking from the signed-in account. The server returns `hosted_provider` or `provider_redirect`; the app validates the browser destination and the registered return. Primary sign-in and identity linking remain separate operations. Integration OAuth and GitHub App
installation/discovery use the dedicated Android integration callback. These transactions remain
bound to the original user, authorization session, client, provider, return URI, purpose, and expiry;
they do not create or replace the primary GAIA session.

## Firebase Cloud Messaging

FCM is an optional push adapter behind GAIA's existing durable notification and push-delivery ports.
Enable it with public project identity plus one credential mode:

```text
NOTIFICATIONS_PUSH_FCM_ENABLED=true
NOTIFICATIONS_PUSH_FCM_PROJECT_ID=<google-cloud-project-id>
NOTIFICATIONS_PUSH_FCM_SERVICE_ACCOUNT_EMAIL=<dedicated-fcm-sender-service-account>
NOTIFICATIONS_PUSH_FCM_CREDENTIAL_MODE=application_default
```

For an Azure-hosted sender, use `azure_workload_identity` and configure the
exact Google workload-identity provider audience and Entra managed-identity audience. The Azure App
Service managed identity obtains a short-lived Entra subject token, exchanges it through Google STS,
and impersonates the dedicated FCM sender. Do not create or store a service-account private key.

For an Entra-to-Google federation resource configured with a v1 issuer, request v1 access tokens and use
the exact issuer `https://sts.windows.net/<tenant-id>/` on the Google OIDC provider. The v1 token keeps
its `aud` claim equal to the configured Application ID URI (`api://...`), which must also be the
provider's exact allowed audience and the App Service token request's resource. Do not combine a v2
issuer or client-ID audience with this v1 contract. Keep the provider condition bound to the exact
tenant ID, managed-identity object ID, application audience, and dedicated app role.

Use a dedicated, environment-specific Application ID URI for each sender workload, such as
`api://<application-id>/gaia-fcm-production`, rather than sharing an audience with another workload.
Azure caches managed-identity tokens per resource URI, so introducing a new audience also requires an
additive Entra identifier URI, the same exact App Service resource setting, the same exact Google
allowed audience and condition, and a fresh preflight before retiring the previous audience.

Before enabling production delivery, run the access-only preflight inside the production API App
Service container:

```bash
yarn workspace @gaia-framework/backend notifications:fcm-preflight
```

When the preflight must temporarily replace an Azure App Service container's startup command, add
`--serve-health`:

```bash
yarn workspace @gaia-framework/backend notifications:fcm-preflight --serve-health
```

This explicit mode starts a minimal probe listener and runs the credential request in a child process,
so backend module loading cannot block App Service probes. It returns 200 only for `/health` and
`/health/ready`, returns 503 for application routes, and stays alive after the sanitized result is
written so App Service does not terminate the command as an unhealthy container. Restore the normal
API startup command immediately after capturing the result. Do not use this mode as an API runtime or
leave it serving production traffic.

Because application routes deliberately return 503 in this mode, use it only in an authorized maintenance
window after draining active traffic, or on an isolated environment whose managed identity is separately
authorized by the exact WIF policy. Confirm the production access policy and active-session state before
using the production App Service. A successful child exits with status 0; a failed or interrupted child is
retained as a nonzero parent exit status after the listener is stopped.

The command requests a fresh short-lived FCM credential through the configured identity chain while
delivery remains disabled. Success output contains only the credential mode, project ID, and success
flag. Failure output contains only a bounded stage (`azure_subject_token`, `google_sts`,
`service_account_impersonation`, or `unknown`) and, when available, an HTTP status class such as
`http_4xx`. It never prints the Azure subject token, Google access token, request headers, provider
response body, or upstream error text. After the credential preflight, send a notification to a test device and verify receipt with the app in the foreground, in the background and terminated.

The sender identity needs only `cloudmessaging.messages.create`. GAIA sends bounded, versioned,
data-only payloads and never logs registration tokens, notification bodies, provider response bodies,
or callback parameters. Invalid or unregistered endpoints are permanent failures; throttling,
transport errors, and documented temporary FCM statuses use bounded retry with jitter.

Android delivery keeps ordinary background updates at FCM `NORMAL` priority. Domain `high`/`urgent`
notifications and completed conversation responses use `HIGH` because they are immediate,
user-visible events that must wake a terminated client to render the notification. Before delivery,
the backend suppresses a conversation response only when a fresh presence snapshot proves strong
engagement with that exact conversation. Android also defensively drops a received response for that
conversation only while the app and chat surface are visibly foregrounded; a retained navigation
ViewModel or background process is not sufficient evidence of active viewing.

## Deployment verification

Before releasing an Android APK, verify:

1. OAuth discovery, JWKS, Asset Links, and AASA return HTTP 200 with the intended content type and no
   redirect.
2. The package manager verifies every Android callback App Link against the installed certificate.
3. Authorization-code exchange, refresh rotation, session listing, revocation, and logout work for
   `gaia-android`.
4. Credential Manager accepts the configured RP ID and Android certificate origin.
5. FCM delivery succeeds while the app is foregrounded, backgrounded, and terminated, with exact
   notification routing.
6. Existing web, WinUI, and iOS authentication contracts remain green.
