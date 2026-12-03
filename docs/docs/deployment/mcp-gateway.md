# GAIA MCP gateway

The gateway runs remote MCP clients in a separate Node process. GAIA authenticates the user, looks up the connection, applies tool policy, refreshes OAuth credentials and selects the requested tool. The gateway receives the credential needed for one operation and opens a short-lived provider session. It has no GAIA database connection. Providers that require persistent state across calls should use in-process mode for shared connections.

## Run the service

1. Follow [Issue certificates for the GAIA MCP gateway](mcp-gateway-certificates.md) to create separate server and client identities, install the three files each service needs, verify mutual TLS and rotate expiring credentials.
2. Build from the repository root with `docker build -f apps/mcp-gateway/Dockerfile -t gaia-mcp-gateway .`. Copy `apps/mcp-gateway/.env.example` to a deployment-specific env file. Set the gateway certificate, key, client CA and expected client DNS name. The container runs as the unprivileged Node user, which needs read access to its three mounted files.
3. On a network shared with the GAIA backend, start the gateway. The example assumes the network exists and the three files under `./gateway-tls` match the env file.

```sh
docker run -d --name mcp-gateway --network gaia-services \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --memory=256m --cpus=1 --pids-limit=64 \
  --env-file ./gateway.env --mount type=bind,src="$(pwd)/gateway-tls",dst=/run/tls,readonly \
  gaia-mcp-gateway
```

Mount only the gateway leaf key, its certificate and the client CA. The service needs outbound DNS and HTTPS to its providers. Use infrastructure egress policy to deny metadata and internal networks. Keep the port private. A dedicated subnet or host gives stronger isolation than sharing GAIA's container or network namespace.

4. Configure GAIA with `MCP_EXECUTION_MODE=gateway`, `MCP_GATEWAY_URL=https://mcp-gateway:8443` and backend-side `MCP_GATEWAY_CA_FILE`, `MCP_GATEWAY_CERT_FILE` and `MCP_GATEWAY_KEY_FILE`. These files contain the gateway CA and GAIA's own leaf identity. Restart each process after rotating its certificate. Set `MCP_ENABLED=true`, `MCP_ENABLE_REMOTE=true` and `MCP_TOOL_ENABLED=true` on the backend.
5. To permit user-added endpoints, enable `MCP_USER_SERVERS_ENABLED=true` on GAIA. The default `MCP_USER_SERVER_MODE=approved-origins` requires the same comma-separated `MCP_USER_SERVER_ORIGINS` on both services. To let each user choose any publicly reachable HTTPS service, set `MCP_USER_SERVER_MODE=any-public-https` on both services. The gateway independently checks each custom request, rejects private addresses and refuses redirects in either mode. For private **operator-configured** providers, explicitly list exact origins (including ports) in `MCP_GATEWAY_PRIVATE_ORIGINS`. GAIA also needs `MCP_PRIVATE_ORIGINS` for private OAuth issuers.

## Self-hosted Compose

Build the gateway from the same Framework revision as your backend. The self-hosted Compose add-on uses the existing host directory and database settings. Install the CA and leaf files from the [PKI guide](mcp-gateway-certificates.md) into two directories alongside `backend.env`.

| Host directory | Required files | Container reader |
| --- | --- | --- |
| `mcp-client-tls/` | `server-ca.pem`, `backend.pem`, `backend-key.pem` | Backend (stock UID 10001) |
| `mcp-gateway-tls/` | `client-ca.pem`, `gateway.pem`, `gateway-key.pem` | Gateway (UID 1000) |

Give only the designated reader access to each leaf key. Keep the issuer keys with your PKI. Export `GAIA_HOST_DIR` in your shell with the absolute path to the initialized host directory. Put each setting in the file that reads it.

| File under `GAIA_HOST_DIR` | Settings |
| --- | --- |
| `.env` (Compose interpolation) | Set `GAIA_MCP_GATEWAY_IMAGE` to the matching local image or registry digest. Set `MCP_USER_SERVER_MODE` and `MCP_USER_SERVER_ORIGINS` here so the add-on passes the same policy to both services. Set `MCP_GATEWAY_PRIVATE_ORIGINS` here for private operator-managed providers. |
| `backend.env` (GAIA backend) | For personal connections, supply the persistent `INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY`. For user-added servers, also set `MCP_USER_SERVERS_ENABLED=true`. Set `MCP_PRIVATE_ORIGINS` if the backend needs a private OAuth issuer. |

**For shared or supported OAuth servers**, copy `.gaia/mcp.example.yaml` to `$GAIA_HOST_DIR/mcp.yaml` and edit the server definitions. To add a provider that users sign in to individually, follow the [personal OAuth example](../core-concepts/mcp.md#personal-oauth-connections). Set `GAIA_MCP_CONFIG_PATH=/run/gaia/mcp.yaml` in `backend.env`. Save this overlay as `$GAIA_HOST_DIR/mcp-servers.compose.yaml` to make that file readable by GAIA.

```yaml
services:
  backend:
    volumes:
      - type: bind
        source: ${GAIA_HOST_DIR}/mcp.yaml
        target: /run/gaia/mcp.yaml
        read_only: true
        bind: {create_host_path: false}
```

Start the services from the repository root. Deployments using only user-added servers can omit the catalog file, `GAIA_MCP_CONFIG_PATH` and the final `-f` argument.

```sh
docker compose --env-file "$GAIA_HOST_DIR/.env" \
  -f infra/compose/self-hosted/compose.yaml \
  -f infra/compose/self-hosted/addons/mcp-gateway.yaml \
  -f "$GAIA_HOST_DIR/mcp-servers.compose.yaml" up -d
```

The backend connects to `https://mcp-gateway:8443` on a dedicated Compose network. The gateway publishes no host port. The TCP health check verifies that the listener is up. Use an authenticated tool call to verify the certificates and provider path. Docker bridge networking permits outbound traffic by default. For destination-level egress restrictions, configure host firewall rules or an egress proxy.

## Kubernetes and Helm

Deploy the private gateway Service, its Deployment and its NetworkPolicy from the [infrastructure operator example](https://github.com/gaia-framework/gaia-infrastructure/tree/HEAD/gitops/examples/mcp-gateway). The same workload runs behind both Azure frontend ownership modes. The public frontend and OAuth callback continue to point to GAIA.

When gateway mode is enabled, the chart sets both the MCP environment variables and their GAIA per-key configuration overrides on each caller. Configure the gateway URL and client Secret through chart values. If you use a JSON object in `extraEnv` for other MCP settings, omit the keys owned by the chart. Use individual config keys for values supplied from Secrets or ConfigMaps.

For an existing Helm release, set the release namespace and your gateway image digest in the [gateway-only overlay](https://github.com/gaia-framework/gaia-infrastructure/tree/HEAD/gitops/examples/mcp-gateway/gateway-only). Deploy it, wait for the gateway to become ready, and add these settings to your existing backend chart values.

```yaml
mcpGateway:
  enabled: true
  url: https://mcp-gateway:8443
  existingClientSecret: mcp-backend-tls
podSecurityContext:
  fsGroup: 10001
```

The chart adds the client identity to the API and combined or runs workers. Migration and object-storage preparation Jobs have no client key. Personal server origin settings belong in the backend environment and the gateway policy. Keep both in sync. The infrastructure guide covers scoped egress, secret delivery, reconciliation, verification and rotation.

For shared or supported OAuth servers, create a ConfigMap named `gaia-mcp-servers` in the backend release namespace with your server definitions under the key `mcp.yaml`. Keep credential values in Secrets. For a shared token, reference its backend environment variable from the catalog with `${env:MCP_SHARED_SERVICE_TOKEN}`. Append these entries to your existing chart values and roll the callers when the catalog changes.

```yaml
extraEnv:
  - name: GAIA_MCP_CONFIG_PATH
    value: /run/gaia-mcp/mcp.yaml
volumes:
  - name: mcp-catalog
    configMap:
      name: gaia-mcp-servers
volumeMounts:
  - name: mcp-catalog
    mountPath: /run/gaia-mcp
    readOnly: true
```

## Service contract

`POST /v1/execute` requires TLS 1.3 and a trusted client certificate whose DNS SAN matches the configured backend identity. Its JSON body carries the authenticated owner, connection identifier, endpoint, credential headers, custom-connection flag, user-selected tool names and one typed operation (`list` or `call`). Remote connections negotiate MCP over Streamable HTTP, including revision `2026-07-28`. Only deployer-owned connections can specify custom headers. Admission is capped at 16 simultaneous requests, a 256 KiB request body and a 2 MiB response. There is no stdio transport, filesystem root, resource fetch, sampling or elicitation handler.

A provider credential in transit is visible to the gateway and the destination service. OAuth refresh tokens and the token encryption key stay with GAIA. Restrict access to the backend client key. Its holder is trusted to assert the actor and authorized operation. A gateway failure fails the call without switching to local execution.

## Verify

From a GAIA checkout with dependencies installed, run `node --test packages/mcp-runtime/test/egress.test.js` for the egress and request-schema checks. With OpenSSL installed, `node apps/mcp-gateway/test/withGateway.js` starts a real gateway with disposable certificates. It checks missing credentials, a different service identity, invalid requests and the user endpoint policy.

For an end-to-end check, build the GAIA backend and web client (`yarn build:backend` and `yarn build:frontend`). The following POSIX shell example uses a disposable [CenterAuth](https://github.com/CenterMCP/CenterAuth) provider with its public demo accounts and a separate SQLite database per GAIA test run. Run from the GAIA repository root.

```sh
docker build -t gaia-centerauth-test https://github.com/CenterMCP/CenterAuth.git#db6130e8355143494944d55404367aa841312067
export CENTERAUTH_PORT=43561
export MCP_GATEWAY_PRIVATE_ORIGINS="http://127.0.0.1:$CENTERAUTH_PORT"
docker run --rm -d --name gaia-centerauth-test -p "127.0.0.1:$CENTERAUTH_PORT:3002" \
  -e "BASE_URL=$MCP_GATEWAY_PRIVATE_ORIGINS" gaia-centerauth-test
```

The next command launches the gateway, supplies its TLS settings to a real GAIA backend, and signs in two users. It checks that each user can authorize, list tools and call only their own profile. It also verifies grant refresh, disconnect and caller isolation.

```sh
node apps/mcp-gateway/test/withGateway.js node --import tsx packages/backend-core/test/acceptance/mcp/PersonalMcpCenterAuth.ts
```

For separate test pods, set `CENTERAUTH_ORIGIN` to the CenterAuth Service origin advertised in its `BASE_URL`, such as `https://centerauth:3443`. CenterAuth requires HTTPS for service DNS names. Terminate TLS next to the fixture, issue a certificate with the Service DNS SAN and trust its CA in both the test backend and gateway. Allow the exact operator origin and permit its TLS port to the fixture pods. Use the gateway Service DNS name and mounted client identity on the test backend. The fixture binds the disposable GAIA API to loopback within its pod. Its two independent GAIA logins exercise consent, refresh and disconnect.

Set `MCP_USER_SERVER_ORIGINS=https://learn.microsoft.com` on the gateway and `MCP_TEST_LEARN=true` to include shared and personal Microsoft Learn searches. Set `MCP_TEST_BROWSER_PATH` to a Chromium or Edge executable for the React add, consent and disconnect flows. After testing, run `docker stop gaia-centerauth-test` to remove the disposable provider. The launcher uses `/usr/bin/openssl` and `/usr/bin/docker` on Unix and the standard Git for Windows and Docker Desktop locations on Windows. For other installations, set `OPENSSL` and `DOCKER_CLI` to their absolute executable paths. The child command accepts `node` or an absolute executable path. Set `MCP_TEST_GATEWAY_IMAGE` to a locally built gateway image and run `withGateway.js` without a child command to test the read-only container and its service identity.
