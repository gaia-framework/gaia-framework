# Test GAIA over HTTPS with NGINX and ngrok

Use this setup when a phone, a remote Computer, or an identity provider needs to reach your development checkout over HTTPS. One ngrok endpoint forwards to NGINX on the same machine. The browser uses one origin for chat, Admin, the API and WebSockets. For a persistent installation using the packaged images, see [self-host GAIA](../deployment/self-hosted.md).

| Public path | Local destination |
| --- | --- |
| `/`, chat assets and browser callbacks | React on `127.0.0.1:3000` |
| `/admin`, `/admin/` and its assets and callbacks | Redirect to `/admin/`, then Admin React on `127.0.0.1:3003` |
| `/api/`, including image generation, edits, streamed events and desktop video | Backend on `127.0.0.1:3001` |
| `/health`, `/health/live`, `/health/ready` | Backend health and readiness |
| `/.well-known/oauth-authorization-server`, `/.well-known/jwks.json`, `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json` | Backend discovery, keys and app associations |
| `/workspace-machines/connect`, `/runner`, `/session`, `/realtime`, `/live`, `/local-agent`, `/bot` | Backend WebSocket upgrade; runner, session and realtime subpaths also go to the backend |
| Optional `/rtc` and `/rtc/`, `/private/`, `/devstoreaccount1/` | LiveKit signaling, signed S3 objects or signed Azurite blobs, respectively |

## 1. Choose the HTTPS origin and configure GAIA

Complete the [checkout setup](../getting-started/setup.md), including database, signing keys and owner setup. Install the [ngrok agent](https://ngrok.com/docs/start) and use a domain assigned to your account. Replace **every** occurrence of `gaia-dev.example.org` below with that hostname. A stable hostname lets native clients, OAuth callbacks and passkeys reuse their configuration. Authenticate the ngrok agent locally with `ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN`. Keep the token in your user configuration.

In `apps/backend/.env`, set the following alongside your existing settings. Loopback HTTP is the last hop; public URLs use HTTPS.

```dotenv
PORT=3001
USE_HTTPS=false
API_BASE_URL=https://gaia-dev.example.org
API_BASE_PATH=/api/v1
JWT_ISSUER=https://gaia-dev.example.org
FRONTEND_BASE_URL=https://gaia-dev.example.org
FRONTEND_ALLOWED_URLS=https://gaia-dev.example.org
ALLOWED_ORIGINS=https://gaia-dev.example.org
AUTH_CLIENT_WEB_ALLOWED_ORIGIN_PRIMARY=https://gaia-dev.example.org
TRUST_PROXY=loopback
WEBAUTHN_RP_ID=gaia-dev.example.org
WEBAUTHN_ORIGIN_PRIMARY=https://gaia-dev.example.org
```

Check for overrides in your ignored `config.local.yaml`. If you explicitly set `PUBLIC_API_BASE_URL` for signed filesystem media, use `https://gaia-dev.example.org/api/v1`. Keep the backend bound to loopback when trusting the local proxy. For a non-local proxy or a separate API host, configure those trust and origin settings for the actual deployment. [Authentication setup](../deployment/authentication-setup.md) · [Storage](./storage.md)

Set these in **both** `apps/frontend/.env` and `apps/admin-frontend/.env`. Frontend variables are visible to the browser.

```dotenv
VITE_HOST=127.0.0.1
VITE_ALLOWED_HOSTS=gaia-dev.example.org
VITE_API_BASE_URL=https://gaia-dev.example.org
VITE_API_BASE_PATH=/api/v1
```

| Additional setting | Chat frontend | Admin frontend |
| --- | --- | --- |
| `VITE_PORT` | `3000` | `3003` (the app normally defaults to 3002) |
| `VITE_BASE` | `/` | `/admin/` |
| `VITE_REDIRECT_URI` for Microsoft sign-in | `https://gaia-dev.example.org/auth/callback` | `https://gaia-dev.example.org/admin/auth/callback` |

Register the exact callback URLs for each enabled provider. Replace any loopback logout or post-login URLs in your frontend configuration as well. Admin still requires a GAIA administrator account. For native clients, enable the intended app and configure its association or loopback callback as described in [native server discovery](../deployment/native-server-discovery.md). The website users enter on their device is the public HTTPS origin.

## 2. Start the three apps

From the repository root, run the build commands and then start each long-lived process in its own terminal:

```sh
yarn build:backend
yarn build:frontend
yarn build:admin-frontend
```

```sh
# Terminal 1
yarn start:backend:proxy
```
```sh
# Terminal 2
yarn workspace @gaia-framework/frontend preview
```
```sh
# Terminal 3
yarn workspace @gaia-framework/admin-frontend preview
```

The two previews serve compiled browser assets. For trusted developer devices that need hot reload, restrict access to the tunnel (for example to your test network's IPs) and use `yarn workspace @gaia-framework/frontend start:proxy` and `yarn start:admin-frontend:proxy` in terminals 2 and 3 instead. Vite development mode serves source files. Allowlist the exact tunnel hostname. Keep the public Host header for Vite, and use WSS on port 443 if overriding the chat client's HMR settings. [ngrok Traffic Policy](https://ngrok.com/docs/traffic-policy/)

## 3. Configure NGINX

Use the [GAIA NGINX configuration](/examples/gaia-ngrok.conf), also available in the checkout at `docs/static/examples/gaia-ngrok.conf`. It contains two HTTP-level maps and one server listening on `127.0.0.1:8081`. On a machine with an existing NGINX instance, copy it beside the active main configuration and add `include gaia-ngrok.conf;` **inside its existing `http {}` block**. If you already have a GAIA server on 8081, replace that server's definition or choose a free loopback port and use it in the ngrok command too. Leave other applications' servers in place.

For a **new** NGINX instance, save the following as `gaia-dev.conf` beside `gaia-ngrok.conf` in its configuration directory:

```nginx
worker_processes 1;
events { worker_connections 1024; }
http {
    include gaia-ngrok.conf;
}
```

For example, in a fresh Windows NGINX distribution, put both files in `C:\nginx\conf`, open PowerShell in `C:\nginx`, and run:

```powershell
.\nginx.exe -p C:/nginx/ -c conf/gaia-dev.conf -t
# After a successful syntax check, start this instance.
.\nginx.exe -p C:/nginx/ -c conf/gaia-dev.conf
```

On Linux or macOS with an existing service, run `nginx -t` with its normal permissions and reload that service after the test passes. On Windows with an existing instance, use its actual prefix and main config with `-t` and then `-s reload`. Start a second instance only with its own listening port, prefix and PID file.

The example sets the forwarded scheme to `https` because ngrok terminates TLS. Using NGINX's `$scheme` here would tell GAIA the request used HTTP. The `/admin` redirect is relative and preserves the query string. The proxy forwards WebSocket upgrade headers, preserves the incoming URI and disables response buffering for API streams. It allows 25 MiB JSON requests under `/api/` and a 210-second upstream timeout for image operations.

### AI Companion WebAssembly for custom proxies

If **Settings → AI Companion** shows “3D preview unavailable on this device” and the browser console reports that Content Security Policy (CSP) blocked WebAssembly, check the response for `renderer.worker` in the Network panel. The worker uses WebAssembly to decode the 3D model.

The supplied `gaia-ngrok.conf` applies its CSP only to HTML. The packaged frontend already allows WebAssembly on the renderer worker. Both work as shipped. Follow these steps if your own reverse proxy also sends a restrictive CSP on JavaScript responses.

1. Add this `map` once inside `http {}`, before the GAIA `server {}` block. The first rule matches compiled builds and the second covers Vite development. Checking the upstream content type keeps the HTML fallback on the normal policy even when a worker file is missing.

   ```nginx
   map "$uri:$upstream_http_content_type" $gaia_companion_worker_wasm {
       default "";
       "~^/assets/renderer\.worker-[A-Za-z0-9_-]+\.js:(?:application|text)/javascript(?:;.*)?$" " 'wasm-unsafe-eval'";
       "~^/src/components/Chat/Voice/rig/renderer\.worker\.ts:(?:application|text)/javascript(?:;.*)?$" " 'wasm-unsafe-eval'";
   }
   ```

2. Edit the chat frontend's **existing** `add_header Content-Security-Policy` value. Change `script-src 'self'` to `script-src 'self'$gaia_companion_worker_wasm` and keep all other sources and directives. This example shows the change for a minimal policy with only two directives.

   ```nginx
   add_header Content-Security-Policy "default-src 'self'; script-src 'self'$gaia_companion_worker_wasm" always;
   ```

   The variable supplies the leading space. Leave the document and Admin policies unchanged. Avoid global `'unsafe-eval'`. Browsers [enforce every CSP header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy#multiple_content_security_policies), so adding a second header cannot relax a restriction set by another proxy.

3. Run `nginx -t` and reload the same instance after the check passes. Refresh GAIA and open **Settings → AI Companion**. In the Network panel, confirm the worker returns JavaScript with `'wasm-unsafe-eval'` in `script-src` and the page at `/` keeps its original policy. The [companion preview](./live.md#ai-companion) works without starting a call.

## 4. Start the tunnel and verify the public routes

Run the agent on the NGINX host. Use your assigned domain and the port from the NGINX listener. Disabling local request inspection keeps login payloads, signed links and signaling credentials out of the agent's local request viewer.

```sh
ngrok http http://127.0.0.1:8081 --url https://gaia-dev.example.org --inspect=false
```

If an ngrok agent already manages several endpoints, configure GAIA's endpoint to use that upstream in your existing agent setup. Check its forwarding URL before opening GAIA. [ngrok HTTP command](https://ngrok.com/docs/gateway/agent/cli#ngrok-http)

Use `curl.exe` for these commands in Windows PowerShell:

```sh
curl -i http://127.0.0.1:3001/health/ready
curl -i http://127.0.0.1:8081/health/ready
curl -i https://gaia-dev.example.org/health/ready
curl -I "https://gaia-dev.example.org/admin?check=1"
curl -i https://gaia-dev.example.org/.well-known/oauth-authorization-server
```

Check the content type as well as the status. The backend responds to `/health` with `OK`. Its `/health/ready` probe returns JSON with HTTP 200 when ready and HTTP 503 when unready. If the direct probe returns JSON but the public URL serves the chat page, check that NGINX sends this exact path to the backend. The admin redirect should point to `/admin/?check=1`. Discovery should return JSON advertising the public issuer. Open `/` and `/admin/` in a browser, sign in, then exercise an enabled WebSocket feature. For example, start a Live call and look for a `101 Switching Protocols` response on `/live` in the browser's Network panel. An authenticated workspace agent should connect to `wss://gaia-dev.example.org/workspace-machines/connect`.

| Symptom | What to check |
| --- | --- |
| A WebSocket or discovery request returns HTTP 200 with React HTML | The path hit the frontend fallback. Verify the active NGINX include and route. An authentication rejection from the backend is different from a successful upgrade. |
| HTTP 502 | Check the matching upstream directly on its IPv4 loopback port. A connection failure to an IPv6-only or stopped upstream produces a gateway error. |
| Admin HTML loads but its JS or callback opens chat | Restart or rebuild Admin with `VITE_BASE=/admin/`; preserve that prefix in `proxy_pass`. |
| Vite rejects the hostname, sign-in returns to localhost, or passkeys fail | Check the Vite host allowlist, public origins, exact provider callbacks and WebAuthn RP ID. Rebuild static previews after changing frontend settings. |
| Desktop frames arrive in bursts or an upload returns an HTML 413 | Check buffering, compression and request size at each proxy hop, especially the desktop video path and `/api/`. |
| A native client receives an ngrok HTML interstitial | Inspect the response content type. Use an endpoint suitable for unattended clients and app association checks. A browser click-through only affects that browser. |

Stop a foreground test tunnel with Ctrl+C. With a shared agent, stop only the test endpoint. [NGINX WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)

## Optional LiveKit and object storage

The sample has three commented locations. Enable only the ones used by your test and validate NGINX again.

- **LiveKit.** Enable the `/rtc` location if you run local signaling on `127.0.0.1:7880`. Advertise `wss://gaia-dev.example.org` to browsers. If you already use `scripts/realtime-media/nginx-livekit-signaling.conf`, use just one definition of those routes and supply the map required by that snippet. Remote media still needs reachable ICE candidates or TURN. An HTTP tunnel carries signaling; it does not forward UDP media, TURN or WHIP. [Realtime media](../using-gaia/realtime-media.mdx)
- **S3-compatible media.** When your media configuration produces signed path-style URLs for a private bucket named `private`, enable `/private/` to the object API on port 39001. The object service must receive the signed public Host, path and query string. Use a private test bucket and keep its management console private. GAIA's filesystem storage serves signed downloads through `/api/` and needs no extra location. [Storage](./storage.md)
- **Azurite.** GAIA's `azurite` mode signs with the emulator's published development key. For an internet-accessible tunnel, leave the blob location disabled and use filesystem storage or a private S3 bucket. To reproduce an Azurite test, first restrict the tunnel at the ngrok edge to your trusted test network. Verify a device outside that network is denied. Binding the emulator to loopback alone does not restrict requests arriving through the tunnel. On that restricted endpoint, set `AZURITE_BLOB_ENDPOINT=http://127.0.0.1:10010/devstoreaccount1` and `AZURITE_PUBLIC_BLOB_ENDPOINT=https://gaia-dev.example.org/devstoreaccount1`, then enable the read-only `/devstoreaccount1/` location. Check that a signed download works from an allowed device and an unsigned request to the private blob is rejected. [Azurite development account](https://learn.microsoft.com/en-us/azure/storage/common/storage-connect-azurite#well-known-storage-account-and-key)

## Production web container user

The frontend, admin frontend and docs images run as NGINX UID/GID `101:101`,
including their startup process. They retain container port `80`, so existing
Docker mappings, probes and reverse proxies do not need a port migration.
Docker normally permits non-root processes to bind port 80 inside its network
namespace. For runtimes that restrict ports below 1024, set `NGINX_HTTP_PORT=8080`
and target container port `8080` in the port mapping, service and probes. The
public service can still use port 80. For example, Docker can use
`-e NGINX_HTTP_PORT=8080 -p 3000:8080`. No Linux capabilities or root escalation
are needed. The frontend Kubernetes example uses this mode with all capabilities
dropped, `runAsNonRoot` and `allowPrivilegeEscalation: false`.

Static build files, the NGINX binary and main configuration remain root-owned.
The packaged frontend and admin sites store their generated browser and NGINX
configuration in `/var/cache/nginx`, alongside the NGINX PID and temporary files.
For a read-only root filesystem, mount that directory writable by UID 101.
With Docker, add `--read-only --tmpfs /var/cache/nginx:uid=101,gid=101,mode=0700`.
A mounted web root can provide its own browser template. If the generated
`env-config.js` is missing or still owned by root on a writable volume, the
packaged site can serve fresh settings from the cache using the current
environment. The image provides a fallback template for mounted builds.

To supply your own browser settings, mount a read-only `env-config.js` at
`/usr/share/nginx/html/env-config.js`, or use a pre-rendered site without a
browser template. An existing config on a read-only web volume also takes
precedence. To supply your own NGINX routing, mount a read-only
`/etc/nginx/conf.d/default.conf` or a complete directory of `.conf` sites.
A custom site controls how it serves its browser settings.

A read-write mount of a single generated file follows the current environment.
If UID 101 cannot overwrite it, both images can serve updated browser settings
from the cache. An unchanged proxy configuration can be reused. If the proxy
configuration differs, startup stops and identifies the file. Grant UID 101
write access to that file to apply the new routing.
When reusing both an old web root and an old NGINX template, use
`root ${GAIA_BROWSER_CONFIG_ROOT};` in the template's `/env-config.js` location
so the site can serve fresh settings from the cache. Alternatively, grant UID
101 write access to the generated `/usr/share/nginx/html/env-config.js`.

A site mounted at `/etc/nginx/conf.d/default.conf` in the docs image owns its
listeners and survives restarts, including writable bind mounts.
The packaged docs site uses the configured port with IPv4 and, where available,
IPv6. The stock web images do not include an SSH server;
use container tooling for diagnostics. Workspace executor and CLI privilege
policies are separate and unchanged.
