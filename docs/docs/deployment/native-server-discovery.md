# Native app server discovery

## Connect a phone or PC

1. Open GAIA on Android, iOS or Windows and choose **Connect to a server**.
2. Enter the HTTPS website you use for GAIA chat, for example `https://chat.example.org`.
3. Review the website and account server, confirm the connection, then sign in. The app remembers your selection.

## Who serves the discovery document?

The GAIA backend generates the JSON for `GET /.well-known/oauth-authorization-server`. The shipped frontend nginx proxies that exact path to the backend before the React page fallback. The native app reads the advertised issuer and API base, then checks the document at the issuer before accepting the connection. A user who already knows the canonical issuer can start there too.

For example, set `FRONTEND_BASE_URL=https://chat.example.org`, `API_BASE_URL=https://api.example.org` and `API_BASE_PATH=/api/v1`. Users enter `https://chat.example.org` and the app learns `https://api.example.org/api/v1`. On a shared hostname, the website and issuer have the same origin. Use HTTPS addresses reachable from the device. A reverse proxy can terminate TLS and forward to a local HTTP backend.

With a custom ingress, request `/.well-known/oauth-authorization-server` on the website and issuer. Both should return the same JSON with HTTP 200. An HTML chat page at that path indicates a missing proxy rule. If the document is valid but lacks the platform capability, check the enabled apps and callback configuration. Web-only installations can still serve the metadata endpoint.

## Choose which apps can sign in

Set `auth.clients.enabledNativeApps` to a YAML list, or use `AUTH_CLIENT_ENABLED_NATIVE_APPS=ios,android,windows` with the shipped configuration. The default is empty for a web-only installation. Each selected platform may initiate native OAuth sign-in. Normal user authentication and exact callback checks still apply.

| Platform | Browser return |
| --- | --- |
| `windows` | Temporary Windows loopback listener |
| `android` | Exact HTTPS App Link registered under `mobile.android.redirectUris` |
| `ios` | App-scheme builds use a fixed return to the initiating authentication session. Builds using HTTPS need their exact login URLs registered under `mobile.ios.redirectUris`. |

Use `API_BASE_PATH=/` for a root API or `/api/v1` for the standard prefix. A root API advertises the bare issuer as its API base. Set `VITE_API_BASE_PATH=/` for the React site too. On a split-host installation, route requests on the issuer directly to the backend. A frontend proxy that forwards only `/api/` cannot serve a root-mounted API.

Android discovery requires an explicit callback allowlist. Replace the example callback with the exact HTTPS callback built into the app. The app checks the published `gaia_mobile.android_redirect_uris` at both discovery and confirmation. Update the backend before distributing the updated Android client.

The website and account server must agree on the issuer, API paths, platform capability and S256 support. Each client confirms the account server independently before accepting the profile.

The self-hosted Android flavor and the standard app can coexist when their verified callback hosts are distinct. Each APK must use the exact App Link domain registered in its signed build. Serve the fallback and Android Digital Asset Links document for each distribution domain. See the [Android distribution](https://github.com/gaia-framework/gaia-android) for the callback host and signing identity of the app you distribute.

For multiple self-hosted builds, set `VITE_ANDROID_SELF_HOSTED_REDIRECT_URIS` on the React and fallback sites to a comma-separated list such as `https://one.example.org/oauth/native/android/callback,https://two.example.org/oauth/native/android/callback`. Use the same entries in the backend's `AUTH_CLIENT_MOBILE_ANDROID_REDIRECT_URIS`. Set `VITE_ANDROID_PRODUCTION_HOST` on a standard-release fallback host and `VITE_ANDROID_DEVELOPMENT_HOST` on a separate development callback host. The host that serves chat can differ from these callback hosts.

Verify automatic browser return with an APK signed with the registered certificate, including coexistence if you distribute multiple flavors. Keep callback URLs and codes out of request logs. Validate the fallback page, cache and referrer policy, and query-string logging before rollout.

Sign out before changing servers. A confirmed selection gets a new credential namespace. Verify configured client upgrades, same-user passkeys, identity links and workspace consent on a QA registration before release.

### Migrate an existing backend

Apply the updated backend, its shipped `config.yaml`, and your overrides together. Check every active YAML layer, including mounted files and `GAIA_CONFIG` overrides. Replace retired keys even when their value is false or empty. Startup validation reports the retired YAML path and its replacement.

All paths below are relative to `auth.clients`.

| Retired setting | Current setting |
| --- | --- |
| `mobile.iosBundleIds`, `mobile.iosRedirectUris` | `mobile.ios.bundleIds`, `mobile.ios.redirectUris` |
| `mobile.androidPackageNames`, `mobile.androidRedirectUris` | `mobile.android.packageNames`, `mobile.android.redirectUris` |
| `mobile.androidCertificateSha256Fingerprints` | `mobile.android.certificateSha256Fingerprints` |
| `mobile.appleAppCallbacksEnabled` or `mobile.ios.selfHostedSignInEnabled` | Include `ios` in `enabledNativeApps` when enabled |
| `mobile.androidDiscoveryEnabled` or `mobile.android.selfHostedSignInEnabled` | Include `android` in `enabledNativeApps` when enabled |
| `mobile.winuiDiscoveryEnabled` or `desktop.winui.selfHostedSignInEnabled` | Include `windows` in `enabledNativeApps` when enabled |

The shipped YAML still maps the existing `AUTH_CLIENT_MOBILE_IOS_*` and `AUTH_CLIENT_MOBILE_ANDROID_*` identity, redirect and fingerprint variables to their nested settings. Keep their values and shared mobile/desktop authentication policies. Replace `AUTH_CLIENT_APPLE_APP_CALLBACKS_ENABLED`, `AUTH_CLIENT_ANDROID_DISCOVERY_ENABLED`, and `AUTH_CLIENT_WINUI_DISCOVERY_ENABLED` with one `AUTH_CLIENT_ENABLED_NATIVE_APPS` list. Unreferenced environment variables do not reach YAML validation. An omitted or empty list enables no native apps.

After updating the backend, fetch `/.well-known/oauth-authorization-server` from both the public website and issuer. Compare the `gaia_mobile` platform capabilities and exact callback URLs with your intended configuration. Existing installed apps use the same discovery document and credentials.

## iOS callback registration

For Apple builds using the app scheme, enable `ios` on each installation. Website and issuer discovery then advertise `gaia_mobile.apple_login: app_scheme_v1`, including when the iOS HTTPS registration list is empty. The `gaia-ios` public client uses `com.gaiaframework.gaia:/oauth/callback` with S256 for sign-in and `com.gaiaframework.gaia:/account-access/callback` with a fresh `client_state` for Account Access. The final browser return is local to the app. Each installation manages its own web provider registrations, browser sessions, authorization codes and token exchange. Keep provider console redirect URIs pointed at that installation's registered web callbacks.

For installed builds that use HTTPS, keep the signed build's exact HTTPS login URL in `AUTH_CLIENT_MOBILE_IOS_REDIRECT_URIS`. With iOS enabled, website and issuer discovery also advertise this list as `gaia_mobile.apple_https_redirect_uris`.

For those HTTPS builds, the Account Access callback uses the same host and `/account-access/native/ios/callback` plus a fresh app-generated `client_state`. The server binds the action to its initiating session. On the callback domain serve Apple's association document for the signed app with both paths and web credentials. For independently configured callback domains on a separate frontend, set `VITE_IOS_REDIRECT_URIS` to the matching comma-separated HTTPS login registrations. The frontend recognizes its own HTTPS origin and the configured registrations. The backend always checks its exact registration. Keep callback queries out of analytics and access logs.
