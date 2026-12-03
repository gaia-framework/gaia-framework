---
title: Self-host GAIA on a Mac with Cloudflare Tunnel and Zero Trust
sidebar_label: Mac hosting with Cloudflare
description: Serve the GAIA web app at your domain, publish its API, and protect the Admin site and its management API with Microsoft MFA or an owner recovery mailbox.
---

By the end of this tutorial, a phone on cellular can use GAIA, and an operator can reach the Admin dashboard through Cloudflare Access. Docker runs the application on the Mac. A host-level `cloudflared` connector makes outbound connections to Cloudflare. The router needs no inbound port forwarding.

| Browser address | Tunnel origin | Who can reach it |
| --- | --- | --- |
| `https://example.com` | `http://127.0.0.1:3000` | Public React frontend. GAIA authenticates users. |
| `https://api.example.com` | `http://127.0.0.1:3101` | Public GAIA API for chat, devices, discovery and WebSockets. Management paths are blocked. |
| `https://admin.example.com` | `http://127.0.0.1:3102` | Cloudflare checks the operator before serving the Admin frontend **or** its same-origin API. GAIA then checks the account and role. |

The tunnel connects to the **Mac port** in each origin URL. Compose maps `127.0.0.1:3101:3001` to the backend listening on port 3001 inside its container. It maps `127.0.0.1:3102:80` to the built Admin frontend served by Nginx. Port 3002 is the Admin Vite development server. The examples use 3101 and 3102 on every host that copies the override. To use another free Mac port, change the published port in Compose and the corresponding tunnel origin together. For example, `127.0.0.1:4101:3001` goes with `http://127.0.0.1:4101` in the API tunnel route. Update host-side health probes to use 4101. The backend and its in-container health check still use 3001. Public clients use HTTPS on port 443.

Replace the three example hostnames throughout. Publishing the apex (`example.com`) moves traffic for the root website to GAIA. If that address already hosts a website you want to keep, choose a separate web hostname and substitute it wherever this tutorial uses the **web origin**, including DNS, WAF, cache rules and acceptance checks. Choose the passkey relying-party ID separately. Keep control of the domain and its trusted origins.

## Prepare the Mac

You need an Apple Silicon Mac, Git, Node.js 24, Docker Desktop with a local Linux ARM64 engine, Docker Compose 2.24.4 or later, and a checkout of the GAIA revision you intend to deploy. You also need control of your domain and registrar, a Cloudflare account, a Microsoft Entra tenant where you can register an application, an MFA-enabled work account, and a recovery mailbox accessible during a Microsoft outage.

Run these from the checkout root. Check free disk space and that ports 3000, 3101 and 3102 are available. An existing GAIA installation can keep its checkout, private directory, volumes and keys.

```sh
git rev-parse HEAD
uname -m
node --version
docker info --format '{{.OSType}}/{{.Architecture}}'
docker compose version
df -h .
```

**Fresh installation only.** Supply your actual GAIA owner email. The initializer creates a private directory (default `~/.gaia/self-hosted`) with installation-specific credentials. Build and start the four core services:

```sh
node infra/compose/self-hosted/init.mts owner@example.net
. ./infra/compose/self-hosted/compose.sh
docker build -t gaia-self-hosted-base:local -f docker/Dockerfile.base .
dc config --quiet
dc build backend
dc build frontend
dc up -d --wait
dc ps
```

Open `http://localhost:3000` and sign in with the owner email and the generated `INITIAL_OWNER_PASSWORD` from the private `backend.env`. Save the password in a password manager. After the first successful login, remove both `INITIAL_OWNER_*` lines from that file, run `dc up -d --wait`, and verify a fresh password login. Enroll the production passkey later, on the production HTTPS site. [First start](./self-hosted.md#first-start) · [Owner bootstrap and recovery](./owner-bootstrap.md)

**Existing installation.** In each new shell, source `infra/compose/self-hosted/compose.sh` from the checkout root. For a custom private directory, set `gaia_dir` to its absolute path **before** sourcing. Verify owner login and service health. Back up the database, original files, keys and settings before a cutover. For a rehearsal, restore to a separate private directory, Compose project and volumes, and isolate workers from external receivers. [Backup and restore](./self-hosted-backup.md)

In Docker Desktop enable **Start Docker Desktop when you sign in**. In macOS Energy settings, enable **Prevent automatic sleeping when the display is off**. The display can sleep. With FileVault enabled, plan for someone to unlock the disk and sign in after a reboot.

## Configure separate origins

Add or update the following keys in the installation's private `.env`. Preserve the other generated values. This example uses the apex for both the web address and the passkey relying-party ID. Existing passkeys are bound to the ID used at enrollment.

```dotenv
GAIA_WEB_HOST=example.com
GAIA_WEB_ORIGIN=https://example.com
GAIA_API_ORIGIN=https://api.example.com
GAIA_WEB_PORT=3000
GAIA_WEBAUTHN_RP_ID=example.com
```

Merge the following into the private `config.production.local.yaml`. Use the exact HTTPS origins. The first setting is a comma-separated string and the other two are YAML lists.

```yaml
allowedOrigins: https://example.com,https://admin.example.com
frontendAllowedUrls:
  - https://example.com
  - https://admin.example.com
auth:
  webauthn:
    origins:
      - https://example.com
      - https://admin.example.com
```

Build the fifth service and prepare its Nginx template. These commands assume the Compose helper is already sourced. For an existing customized Admin template, merge the edits into your copy.

```sh
docker build -f apps/admin-frontend/Dockerfile -t gaia-self-hosted-admin:local .
cp -n apps/admin-frontend/docker/nginx/frontend.conf.template "$gaia_dir/admin-nginx.conf.template"
```

In the copied template, add these directives directly inside the `server` block. In its `location /api/` block, change `proxy_set_header X-Forwarded-Proto $scheme;` to `proxy_set_header X-Forwarded-Proto https;`. The public connection is HTTPS even though the final hop on loopback is HTTP. Keep the existing security headers and proxy directives.

```nginx
access_log off;
proxy_hide_header Cache-Control;
add_header Cache-Control "private, no-store" always;
```

Merge these services into the private `compose.override.yaml`. The Admin browser calls its own HTTPS origin, which keeps the Access cookie on requests to its management API. Its Nginx reaches the existing backend over the private Compose network. The relative upstream file resolves against the repository's base Compose file.

```yaml
services:
  backend:
    ports:
      - "127.0.0.1:3101:3001"
  admin-frontend:
    image: gaia-self-hosted-admin:local
    restart: unless-stopped
    ports:
      - "127.0.0.1:3102:80"
    environment:
      SERVER_NAME: admin.example.com
      API_URL: http://gaia_api
      VITE_API_BASE_URL: https://admin.example.com
      VITE_API_BASE_PATH: /api/v1
      VITE_GAIA_ENVIRONMENT: production
      VITE_GAIA_AUTH_EMAIL_ENABLED: "true"
    volumes:
      - ./backend-upstream.conf:/etc/nginx/conf.d/00-gaia-upstream.conf:ro
      - ${GAIA_HOST_DIR:?}/admin-nginx.conf.template:/etc/nginx/conf.d/frontend.conf.template:ro
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/health"]
      interval: 10s
      timeout: 3s
      retries: 5
```

For a live migration, prepare the Cloudflare controls below before switching the existing web and API origins. Apply the configuration during the cutover. Recreating the backend reloads its bind-mounted YAML and briefly interrupts requests.

```sh
dc config --quiet
dc up -d --no-deps --force-recreate --wait backend
dc up -d --wait
dc ps
dc exec -T admin-frontend nginx -t
curl -fsS http://127.0.0.1:3000/health
curl -fsS http://127.0.0.1:3101/health/ready
curl -fsS http://127.0.0.1:3102/health
```

Use `dc port backend 3001` and `dc port admin-frontend 80` to print the actual addresses for the host-level connector. All five services should be healthy. Only the three loopback ports should be published. PostgreSQL and Redis stay on the Compose network.

## Bring the domain onto Cloudflare

If Cloudflare is already authoritative for this domain, keep the existing delegation and verify zone status, DNS records and edge certificates. For a new full-zone setup, follow these steps.

1. Export the complete zone privately from the current authoritative provider. Record current delegation and parent DS, original apex and API targets, TTLs and fallback health. A public DNS lookup can verify individual records. It cannot enumerate a complete zone.
2. Add the domain as a full zone in the intended Cloudflare account. Import the records with **Proxy imported DNS records** cleared. Compare the old export and new record set by owner name, type, value, priority and TTL. Account for provider-managed apex NS and SOA. Include wildcard records, delegated subdomains, mail and DKIM selectors, DMARC, SPF, CAA, site verification and cloud ownership records. Check the registrar’s forwarding settings separately. Show the owner missing, extra and changed records before switching delegation. [Cloudflare zone setup](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/) · [Import and export](https://developers.cloudflare.com/dns/manage-dns-records/how-to/import-and-export/)
3. If there is an existing DS, follow the supported DNSSEC transition and wait for the old DS to expire before the nameserver change. At the registrar set the **exact pair assigned to this zone**. Keep the prior zone during propagation. Verify Cloudflare reports Active, then recheck the apex, mail, docs and other services using independent resolvers. For a previously signed zone, enable DNSSEC at Cloudflare after the old delegation has expired, publish the new DS at the registrar and verify the parent DS and a validating lookup. For a previously unsigned zone, record that baseline and schedule signing as a separate change. [DNSSEC migration](https://developers.cloudflare.com/dns/dnssec/)

### Verify delegation and edge readiness separately

For a `.com` domain, query a parent nameserver to see what the registry delegates. Query each assigned Cloudflare nameserver directly, then repeat through independent recursive resolvers. Compare entire record sets with the saved export. Recursive answers can show a lower TTL as they age.

```sh
dig @a.gtld-servers.net example.com NS +norecurse +noall +authority
dig @1.1.1.1 example.com MX +short
dig @8.8.8.8 example.com MX +short
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://www.example.com/
curl -fsS -o /dev/null -w '%{http_code}\n' https://example.com/
```

After confirming the nameserver change with the registrar, finish **I updated my nameservers** in Cloudflare. If the overview still shows **Pending**, use **Check nameservers now**. Record parity can pass while the edge proxy and TLS certificates are still pending. Wait for **Active**, check **SSL/TLS → Edge Certificates**, then verify HTTPS for the existing sites. The GAIA health checks come after you publish the tunnel routes. For mail, check the actual MX, SPF, DKIM, DMARC and service discovery records present in the old zone. An SMTP greeting and verified STARTTLS handshake test the receiving server. An inbox delivery test requires a message to a mailbox you can inspect. [Cloudflare zone status](https://developers.cloudflare.com/dns/zone-setups/reference/domain-status/) · [Universal SSL activation](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/enable-universal-ssl/)

## Optional owner-only Admin website

Complete this section **before** publishing an Admin route or DNS record. If you only need the public web app and API, omit the Admin service, Admin origin and Admin hostname. Keep the management-path blocks on the public hosts.

### Set up the two sign-in methods

1. In the Cloudflare dashboard open **Zero Trust** and activate the plan you intend to use. Zero Trust Free supports this setup. Review the terms shown for your account. Find the **team name** on the Zero Trust overview. Its login domain looks like `your-team.cloudflareaccess.com`. [Zero Trust setup](https://developers.cloudflare.com/cloudflare-one/setup/) · [Seat management](https://developers.cloudflare.com/cloudflare-one/team-and-resources/users/seat-management/)
2. In **Microsoft Entra ID → App registrations → New registration**, choose a device-neutral display name such as **GAIA Admin Access**. Select **Accounts in this organizational directory only**. Set the **Web** redirect URI to `https://your-team.cloudflareaccess.com/cdn-cgi/access/callback`, substituting your team name. This registration is for Cloudflare. A GAIA chat SSO registration has a different callback.
3. Copy the application (client) ID and directory (tenant) ID. Under **Certificates & secrets**, create a client secret, copy its **value** into your secret manager, and record its expiry. For this exact-email configuration with group lookup off, the tested delegated Microsoft Graph permissions were `openid`, `profile`, `email`, `offline_access` and `User.Read`. Obtain consent according to your tenant's policy. Group-based policies require additional permissions. [Cloudflare's Entra integration](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/entra-id/)
4. In **Zero Trust → Integrations → Identity providers**, add **Microsoft Entra ID / Azure AD**, enter the three values, and leave group support off for this setup. Give the button a recognizable name such as **Work Microsoft**. Save and test the connection. Confirm the work account can complete MFA in Entra.
5. From the same Identity providers screen, add **One-time PIN**. Use a recovery mailbox you control that remains available during an Entra outage. [One-time PIN setup](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)

### Create the Access application and policies

Open **Zero Trust → Access controls → Applications → Create application**. Select **Self-hosted**. Name the app **GAIA Admin**. Visitors see this name before login. Add the public hostname `admin.example.com` and leave its path empty so the application covers every path. Set a session duration, for example four hours. Under login methods, select only **Work Microsoft** and **One-time PIN**. Leave **Apply instant authentication** off so the recovery option appears.

Add both **Allow** policies below. Use an exact **Emails** selector in each. Put the login method and MFA under **Require**, where all requirements must match. Substitute addresses you control.

| Policy | Include | Require login method | Additional requirement |
| --- | --- | --- | --- |
| Operator | Emails = `operator@example.org` | Work Microsoft | Authentication method = `mfa` |
| Owner recovery | Emails = `owner@example.net` | One-time PIN | None at Cloudflare. GAIA still requires an owner/admin login. |

Save the application with just these two policies. Access denies identities that match neither. Record the application's **Audience (AUD) tag** from its details. The connector uses it to verify tokens issued for this specific app. [Self-hosted Access applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) · [Enforce IdP MFA](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/mfa-requirements/)

## Connect and cut over

### Create the connector

In **Networking → Tunnels**, create a **Cloudflared** tunnel dedicated to this deployment. Choose macOS and the architecture of your Mac. Install the current connector from the dashboard's instructions (or `brew install cloudflared` with Homebrew). The dashboard's install command contains the **tunnel token**. This credential lets a connector join the tunnel.

For the same startup behavior as Docker Desktop, install the connector as the signed-in macOS user's LaunchAgent. With a current macOS connector, `cloudflared service install --help` describes the user agent and its token-file storage. Run the following in Bash as that user, with shell tracing off. At the hidden prompt paste just the tunnel token. Use one service installation for this connector.

```bash
read -rsp 'Tunnel token: ' tunnel_token
printf '\n'
cloudflared service install "$tunnel_token"
unset tunnel_token
```

Wait for the dashboard to report **Healthy**. Record the account ID and tunnel UUID. The connector runs directly on the Mac so it can reach the three loopback listeners. [Create a remotely managed tunnel](https://developers.cloudflare.com/tunnel/get-started/) · [Run as a service on macOS](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/as-a-service/macos/)

### Set the ordered routes

The tunnel evaluates routes from top to bottom. Two denies come first because the public web frontend also proxies API requests, and the API may support both the canonical and short prefixes. The Admin route requires a valid Access token. The last route handles unmatched hosts.

For a **new, dedicated, remotely managed tunnel**, save the following as a private `tunnel-config.json`. Replace the example hostnames, team name and audience. The team name is the first label of your Access login domain. This is the configuration sent to the Cloudflare API, not a local connector configuration file.

```json
{
  "config": {
    "ingress": [
      {"hostname": "example.com", "path": "(?i)^/+(api/+)?v1/+(code-reviews/+)?admin(/|$)", "service": "http_status:403"},
      {"hostname": "api.example.com", "path": "(?i)^/+(api/+)?v1/+(code-reviews/+)?admin(/|$)", "service": "http_status:403"},
      {"hostname": "example.com", "service": "http://127.0.0.1:3000"},
      {"hostname": "api.example.com", "service": "http://127.0.0.1:3101"},
      {
        "hostname": "admin.example.com",
        "service": "http://127.0.0.1:3102",
        "originRequest": {
          "access": {"required": true, "teamName": "your-team", "audTag": ["YOUR_ADMIN_APP_AUD"]}
        }
      },
      {"service": "http_status:404"}
    ]
  }
}
```

In the dashboard, the equivalent Admin origin setting is **Protect with Access** with this team and application audience. If you have preview or legacy public hosts pointing at GAIA, add their deny rules before their general routes. On a shared tunnel, first retrieve the current configuration, merge these routes with the existing ingress and origin settings, and review the change. **A configuration PUT replaces the tunnel configuration.** [Tunnel configuration API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/tunnels/subresources/cloudflared/subresources/configurations/) · [Origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/)

To apply the example through the API, create a temporary account-scoped token with **Cloudflare Tunnel Write** restricted to the relevant account. Use a private working directory outside Git. Run these commands in **Bash** with `curl` and `jq` installed. Substitute your account ID and tunnel UUID. First inspect the current routes:

```bash
umask 077
account_id='YOUR_ACCOUNT_ID'
tunnel_id='YOUR_TUNNEL_UUID'
endpoint="https://api.cloudflare.com/client/v4/accounts/$account_id/cfd_tunnel/$tunnel_id/configurations"
read -rsp 'Temporary Cloudflare API token: ' cf_token
printf '\n'
cf_request() {
  printf 'Authorization: Bearer %s\n' "$cf_token" | curl -sS -H @- "$@"
}
cf_request "$endpoint" > tunnel-before.json
jq '{success, errors, routes: [.result.config.ingress[]? | {hostname, path, service}]}' tunnel-before.json
```

For a new tunnel the configuration may be absent or contain only a final catch-all. Resolve any authorization error first. If the output includes routes you use, merge them before continuing. When the file represents the **entire intended configuration**, apply it and read it back:

```bash
cf_request -X PUT -H 'Content-Type: application/json' --data-binary @tunnel-config.json "$endpoint" |
  jq -e '.success == true'
cf_request "$endpoint" |
  jq -e '.result.config.ingress[] | {hostname, path, service, access: .originRequest.access}'
unset cf_token
```

Verify the order, loopback ports and the Admin route's `required`, `teamName` and `audTag` fields against your file. Revoke the temporary API token. The running connector uses its own tunnel credential.

### Configure management, cache and rewrite rules

1. In the zone's **Security → Security rules**, create an active custom rule with action **Block**. Paste the expression below in the expression editor. Include every ordinary public GAIA hostname and alias. Leave the Admin host out of this block so authorized management requests can use it.
2. In **Caching → Cache Rules**, create a **Bypass cache** rule matching `http.host in {"example.com" "api.example.com" "admin.example.com"}`. Include any GAIA aliases. This keeps sessions, API responses, signed media and runtime configuration out of edge caches. [Cache rules](https://developers.cloudflare.com/cache/how-to/cache-rules/)
3. If a shipping client uses the short `/v1/` prefix, open **Rules → Transform Rules → URL Rewrite Rules**. Match `http.host eq "api.example.com" and starts_with(http.request.uri.path, "/v1/")`. Rewrite the path dynamically to `concat("/api", http.request.uri.path)` and preserve the query string. GAIA's canonical prefix is `/api/v1/`.

**Custom rule expression for blocking public management routes**

```text
(http.host in {"example.com" "api.example.com"} and (
  lower(http.request.uri.path) in {"/api/v1/admin" "/v1/admin" "/api/v1/code-reviews/admin" "/v1/code-reviews/admin"} or
  starts_with(lower(http.request.uri.path), "/api/v1/admin/") or
  starts_with(lower(http.request.uri.path), "/v1/admin/") or
  starts_with(lower(http.request.uri.path), "/api/v1/code-reviews/admin/") or
  starts_with(lower(http.request.uri.path), "/v1/code-reviews/admin/")
))
```

### Redirect HTTP on the two public GAIA hosts

In the zone dashboard, open **Rules → Redirect Rules → Create rule → Single Redirect**. Select **Custom filter expression**. In this example the apex serves the React app. If you keep a marketing site there, replace `example.com` with the actual chat hostname in both this rule and the login rules below. Leave all unrelated hostnames out.

```text
(not ssl and http.host in {"example.com" "api.example.com"})
```

Choose a **Dynamic** target URL, enter `concat("https://", http.host, http.request.uri.path)`, select status **308** and enable **Preserve query string**. Deploy the rule before any overlapping redirect. A 308 preserves the request method. Configure clients with HTTPS from the start so a password or bearer token is sent only over TLS. The HTTP connection from the tunnel connector to its loopback origin stays local. [Single Redirect settings](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/settings/)

Use a credential-free GET on each host. Each result should be 308 with the same host, path and query on HTTPS. Check the existing status and destination of any separate marketing site before and after the change.

```sh
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://example.com/login?check=1'
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://api.example.com/health/ready?check=1'
```

### Rate-limit password sign-in on Cloudflare Free

GAIA accepts an email and password at `POST /api/v1/auth/login`. Browsers can send an `OPTIONS` preflight to the same URL. Passkey, SSO, token refresh and password recovery use different routes. In this setup, the API also supports the optional `/v1/` rewrite above. The example counts password submissions through either public GAIA host and the short alias on the API host.

Cloudflare Free allows one rate-limiting rule and can match a path there. Use a WAF custom rule for host and method scoping. Check the zone's existing rules before allocating its rate-limit slot. If another application already uses that slot, coordinate the shared policy first. [Cloudflare plan capabilities](https://developers.cloudflare.com/waf/rate-limiting-rules/)

1. In **Security → Security rules → Custom rules**, create a rule named **Exclude other traffic from the login rate limit**. Use the expression below. Choose **Skip**, select **All rate limiting rules** as the only component to skip, and place it **after the management-path Block rule**. Keep managed rules and remaining custom rules enabled.

   ```text
   (lower(http.request.uri.path) in {"/api/v1/auth/login" "/api/v1/auth/login/" "/v1/auth/login" "/v1/auth/login/"}
     and not (
       http.host in {"example.com" "api.example.com"}
       and http.request.method eq "POST"
       and (starts_with(lower(http.request.uri.path), "/api/") or http.host eq "api.example.com")
     ))
   ```

2. In **Security → Security rules → Rate limiting rules**, create **GAIA password login bursts**. Match the following expression. Select **IP** for the counting characteristic, **5 requests in 10 seconds**, action **Block**, duration **10 seconds**. Deploy it. If your installation omits the short API alias, remove both short paths from both expressions.

   ```text
   (lower(http.request.uri.path) in {"/api/v1/auth/login" "/api/v1/auth/login/" "/v1/auth/login" "/v1/auth/login/"})
   ```

The limit counts successful and unsuccessful submissions from a client IP at a Cloudflare location. Several users behind one NAT may share a counter, and edge counters can take seconds to update. GAIA's own production login limiters still apply. If you add rate rules later, revisit the Skip action because it skips the entire rate-limiting phase on the excluded paths and requests. [Rate calculation](https://developers.cloudflare.com/waf/rate-limiting-rules/request-rate/) · [Skip options](https://developers.cloudflare.com/waf/custom-rules/skip/options/)

3. In a fresh browser open the HTTPS web app, sign in with an authorized test account, reload and confirm the session returns. For split origins, check that `OPTIONS` succeeds and the actual password `POST` returns 200. Check API readiness separately. When validating a block, look for the named rule in Cloudflare Security Events. GAIA can also return HTTP 429, so the status alone does not identify which limiter acted.

To undo just this rate limit, disable the rate rule first, then disable its companion Skip rule. The hostname redirect is independent.

### Publish DNS

In **DNS → Records**, create proxied CNAMEs named `@`, `api` and, if you configured Access and its tunnel route, `admin`, each targeting `YOUR_TUNNEL_UUID.cfargotunnel.com`. The apex uses Cloudflare CNAME flattening. If a name already serves traffic, coordinate the cutover and replace only its conflicting address records. Preserve MX, TXT, verification and unrelated subdomains. If the dashboard already created a tunnel DNS record, verify its target and proxy status. Wait for Active edge certificates for every published name. [Tunnel DNS routing](https://developers.cloudflare.com/tunnel/concepts/routing/)

## Verify, change or roll back

### Verify the edge before signing in

Run the following from outside the host, substituting your real names. The commands print status codes and hostnames only. Leave redirects disabled to see the Access challenge.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://example.com/login
curl -sS -o /dev/null -w '%{http_code}\n' https://api.example.com/health/ready
curl -sS -o /dev/null -w '%{http_code}\n' https://admin.example.com/
curl -sS -o /dev/null -w '%{http_code}\n' https://admin.example.com/api/v1/admin/allowed-users
for host in example.com api.example.com; do
  for prefix in /api/v1 /v1; do
    for route in /admin/allowed-users /code-reviews/admin/installations; do
      curl -sS -o /dev/null -w "$host $prefix$route %{http_code}\n" "https://$host$prefix$route"
    done
  done
done
```

Expect 200 on the first two requests, an Access redirect (normally 302) on the next two, and 403 on **every** public management route. In a fresh browser the redirect should land on your team's Cloudflare sign-in page and offer Microsoft and an email code. An anonymous visitor who sees the GAIA Admin HTML has reached the origin without the expected gate. Remove the Admin DNS/route while correcting that configuration.

### Verify both identities and the recovery path

1. Sign in as the GAIA owner at `https://example.com` with the saved password. In **Settings → Account Access**, enroll a passkey and prove a fresh passkey login using your password manager. The shared relying-party ID and two exact origins let the same GAIA credential work at the Admin host.
2. In a fresh browser session open `https://admin.example.com`. Choose Microsoft and complete MFA with the allowed work identity. You should now see **GAIA Admin sign-in**. Sign in with the GAIA owner passkey and open **Allowed Users**. The protected read should succeed. You can keep the Microsoft identity as an ordinary GAIA chat user.
3. In a separate browser profile or private window, choose the email-code method. Enter the allowed recovery mailbox and its code. At the GAIA sign-in page use the saved owner password. Confirm the dashboard loads. A sensitive write such as adding an allowed email can still require the owner's passkey. Keep a working credential and an independent recovery mailbox available.
4. As a signed-in ordinary chat user, visit `https://example.com/api/v1/admin/allowed-users` and check for denial. The GAIA **Allowed Users** list admits people to chat. Administrative privileges are managed separately; adding an email there does not add it to either Cloudflare policy.
5. Test normal sign-in on cellular. Verify a session survives reload and reconnects its WebSocket. With a configured model and embeddings, check a streamed reply, a processed upload with matching download bytes, and one scheduled reminder delivered once. Use the Library button for a signed-media download and verify origin logs redact its signed path. [Authentication setup](./authentication-setup.md) · [Devices, bots and live media](./self-hosted-integrations.md)

### Optional SSO for ordinary GAIA users

Cloudflare's Entra registration authenticates the outer Admin gate. For **Continue with Microsoft** inside the public React app, configure GAIA's own API and SPA registrations. Expose a delegated API scope, give the SPA permission to request it, and register the SPA's callback (for example `https://example.com/auth/callback`). Put the GAIA provider settings in the private `backend.env`. Supply browser-public settings such as `VITE_CLIENT_ID`, `VITE_REDIRECT_URI` and `VITE_SCOPES` to the `frontend` service through its private Compose override. The SPA client ID belongs in the browser; the Cloudflare client secret belongs only in the Cloudflare identity provider. [Microsoft sign-in configuration](./azure/azure-ms-entra.md)

For Apple or Google, register the exact production origins and callback URLs from the corresponding GAIA provider configuration. After adding providers, run `dc config --quiet` and `dc up -d --wait`. Check the advertised methods at `https://api.example.com/api/v1/auth/capabilities`. On a restricted installation, add the test user's email under **Allowed Users**, then test a fresh sign-in on cellular. [Authentication setup](./authentication-setup.md) · [Google sign-in](./google-sign-in.md)

For native apps, verify the API's `/.well-known/oauth-authorization-server` issuer and the release client's redirect URIs. Serve the correct Apple and Android association files on the relying-party host and verify their contents against the signed clients. Test native sign-in and refresh separately from a phone browser. [Android configuration](./android-client.md)

### Operate the installation

| Symptom | Where to check |
| --- | --- |
| Cloudflare reports an unhealthy tunnel or a 502 | Check the connector service, `dc ps`, and the corresponding loopback health URL. A connector running inside a container has a different loopback interface from the Mac. |
| Access denies the work login after Microsoft sign-in | Check the Access event, exact email, selected provider, tenant and MFA claim. Keep the MFA requirement enabled while diagnosing it. |
| The email-code option is missing | Check the app's two selected login methods and that instant authentication is off. For missing mail, check the exact included mailbox and its spam filtering. |
| Access succeeds and GAIA asks for credentials | This is the second sign-in. Use the GAIA owner password or passkey. An ordinary GAIA account lacks the required role. |
| GAIA sign-in loops or the passkey is unavailable | Check that the Admin frontend calls its own HTTPS origin, both exact origins are in the private backend config, and the relying-party ID matches enrollment. Check the chosen browser profile has access to the password manager. |
| The site is unavailable after reboot | After disk unlock and macOS sign-in, observe Docker startup, run `dc ps`, check connector health and open each public name **before** manually starting services. Record any manual step. Availability before sign-in needs independent observation. |

Rotate the Entra secret before expiry. Add a replacement, update the Cloudflare identity provider, verify Microsoft sign-in, then retire the old secret. When upgrading GAIA, rebuild the Admin image from the same revision as the core services. Recheck the two sign-in paths and the public blocks whenever adding a hostname, alias or privileged API route.

To take Admin offline, remove its published route and DNS record **before** removing its Access application. Keep the management blocks on ordinary hosts. For a full rollback, verify the fallback application is healthy, reconcile writes since cutover, and restore the saved DNS targets and origin configuration. Recheck unrelated websites, redirects and mail against the pre-cutover inventory.
