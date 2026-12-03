# Issue certificates for the GAIA MCP gateway

GAIA and the gateway each need a private key, a leaf certificate identifying that service, and a public CA certificate to verify the peer. Only deployments using `MCP_EXECUTION_MODE=gateway` need these files. MCP users do not install certificates in their browsers.

| Service presenting the certificate | Identity in the certificate | Who verifies it |
| --- | --- | --- |
| Gateway | DNS subject alternative name (SAN) `mcp-gateway`, extended key usage (EKU) `serverAuth` | GAIA connects to `https://mcp-gateway:8443` and verifies the hostname and certificate chain. |
| GAIA backend | DNS SAN `gaia-backend`, EKU `clientAuth` | The gateway verifies the chain and checks the exact SAN against `MCP_GATEWAY_CLIENT_DNS`. Wildcards and common-name fallback are disabled for this check. |

Replace `mcp-gateway` everywhere with the name the backend actually resolves, for example `mcp-gateway.internal.example.com`. A Docker service name works on a shared private network. The backend client SAN identifies the calling service and can be independent of its network address.

If you already operate a private PKI, request these two profiles from it and continue at **Install the files**. For an intermediate CA, each service's certificate file should contain its leaf first, followed by any intermediate certificates. Put the trusted root in the peer's CA file.

## 1. Create two dedicated certificate authorities

These examples use a POSIX shell and OpenSSL 3. Run this block once in a **new, private directory on your signing machine**, outside the repository. Use an encrypted disk or secret store. Keep each CA's signing key and its passphrase under your PKI operator's control. The two trust roots let you replace the client CA independently of the server CA.

```sh
umask 077
for role in server client; do
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 \
    -aes-256-cbc -out "$role-ca-key.pem"
  openssl req -new -x509 -sha256 -days 1825 \
    -key "$role-ca-key.pem" -out "$role-ca.pem" \
    -subj "/CN=GAIA MCP $role CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "subjectKeyIdentifier=hash"
done
```

OpenSSL prompts for each CA passphrase when it creates and uses the key. Back up both encrypted CA keys and their public certificates. Only the public CA certificates are distributed.

## 2. Generate each service's key and signing request

Use new private working directories on the respective deployment hosts, or a trusted secret-provisioning machine. Create the **gateway** files together:

```sh
umask 077
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out gateway-key.pem
openssl req -new -sha256 -key gateway-key.pem -out gateway.csr -subj "/CN=mcp-gateway"
```

Create the **backend** files separately:

```sh
umask 077
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out backend-key.pem
openssl req -new -sha256 -key backend-key.pem -out backend.csr -subj "/CN=gaia-backend"
```

Transfer only `gateway.csr` and `backend.csr` to the signing machine over your authenticated administration channel. The service keys are unencrypted PEM because the processes load them at startup without a passphrase prompt. Restrict access to the service identity and your secret provisioner.

## 3. Sign and verify the requests

On the signing machine, confirm each request came from the expected service. Inspect its subject and verify its signature. The signer sets the SAN and EKU explicitly.

```sh
openssl req -in gateway.csr -verify -noout -subject
openssl req -in backend.csr -verify -noout -subject

cat > gateway.ext <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=DNS:mcp-gateway
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF

cat > backend.ext <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=clientAuth
subjectAltName=DNS:gaia-backend
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF

openssl x509 -req -sha256 -days 90 -in gateway.csr \
  -CA server-ca.pem -CAkey server-ca-key.pem -CAcreateserial \
  -extfile gateway.ext -out gateway.pem
openssl x509 -req -sha256 -days 90 -in backend.csr \
  -CA client-ca.pem -CAkey client-ca-key.pem -CAcreateserial \
  -extfile backend.ext -out backend.pem

openssl verify -CAfile server-ca.pem -purpose sslserver -verify_hostname mcp-gateway gateway.pem
openssl verify -CAfile client-ca.pem -purpose sslclient -verify_hostname gaia-backend backend.pem
openssl x509 -in gateway.pem -noout -dates -ext subjectAltName,extendedKeyUsage
openssl x509 -in backend.pem -noout -dates -ext subjectAltName,extendedKeyUsage
```

Both verification commands should report `OK`. Check that each inspection prints the intended DNS SAN, usage and validity dates. Keep the CA serial files with the signing records.

## 4. Install the files

Return the signed certificates and public trust roots through your administration channel. Each service mounts its **own** three-file directory read-only at `/run/tls`. The identical environment variable names below are scoped to two different processes.

| Environment variable | Gateway container | GAIA backend container |
| --- | --- | --- |
| `MCP_GATEWAY_CA_FILE` | `/run/tls/client-ca.pem` | `/run/tls/server-ca.pem` |
| `MCP_GATEWAY_CERT_FILE` | `/run/tls/gateway.pem` | `/run/tls/backend.pem` |
| `MCP_GATEWAY_KEY_FILE` | `/run/tls/gateway-key.pem` | `/run/tls/backend-key.pem` |
| `MCP_GATEWAY_CLIENT_DNS` | `gaia-backend` | — |
| `MCP_GATEWAY_URL` | — | `https://mcp-gateway:8443` |
| `MCP_EXECUTION_MODE` | — | `gateway` |

On Linux, the following example installs the gateway files. Run it from the gateway provisioning directory after receiving `gateway.pem` and `client-ca.pem`. Choose the numeric group your container process uses on the host, accounting for user namespace mappings. For an ordinary Docker deployment, obtain the gateway image's group with `docker run --rm --entrypoint id gaia-mcp-gateway -g`.

```sh
gateway_gid=$(docker run --rm --entrypoint id gaia-mcp-gateway -g)
sudo install -d -o root -g "$gateway_gid" -m 0750 /srv/gaia/gateway-tls
sudo install -o root -g "$gateway_gid" -m 0440 \
  gateway-key.pem gateway.pem client-ca.pem /srv/gaia/gateway-tls/
```

Repeat on the backend host with its service group, a separate `/srv/gaia/backend-tls` directory, and the three backend files in the table. Use the corresponding host directory for each container's read-only bind mount or provision equivalent secret mounts. The example in the gateway README uses `./gateway-tls` as its source. Point it at your installed directory. Keep the signing directory and both CA private keys outside every container.

## 5. Prove both directions of trust

From the backend network, with access to its mounted files, run the following probe using curl with TLS 1.3 support. It sends an empty JSON object to the gateway and invokes no provider. The expected HTTP status is **400**. That response means the gateway accepted the backend identity and reached request validation. Curl also verified the gateway hostname and CA.

```sh
curl --tlsv1.3 --cacert /run/tls/server-ca.pem \
  --cert /run/tls/backend.pem --key /run/tls/backend-key.pem \
  --header 'Content-Type: application/json' --data '{}' \
  --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  https://mcp-gateway:8443/v1/execute
```

Repeat without `--cert` and `--key`. The handshake should fail and curl should receive no HTTP response. An HTTP **403** for the empty probe with a certificate means the trusted client certificate reached the service but its DNS SAN did not match `MCP_GATEWAY_CLIENT_DNS`. A curl hostname error points to the gateway SAN or URL. An unknown-CA or purpose error points to the trust root, intermediate chain or EKU. A startup file-read error points to the mount path or OS permissions.

## Renewal and key replacement

The example leaves last 90 days. Check each leaf before it enters your renewal window, for example with `openssl x509 -checkend 1209600 -noout -in gateway.pem` for a two-week window. Generate a fresh service key and CSR, sign it with the appropriate CA, verify it, replace the mounted files together and restart that service. Repeat the probe after rollout. For CA rotation, install a PEM bundle containing the old and new public roots on the verifying service and restart it first. Roll out the new leaf, test, then remove the old root and restart the verifier.

Replacing a leaf alone leaves the old certificate trusted until expiration. If a service key is compromised, isolate the affected identity, issue a replacement from a fresh trusted CA, and remove the old CA from the peer's trust bundle. The gateway exposes no certificate revocation list setting.
