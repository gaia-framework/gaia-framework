#!/usr/bin/env bash
# Install an isolated GAIA control plane for the physical Mac release check.
set -euo pipefail
umask 077
: "${QA:?scratch directory}" "${VM:?Lima instance}" "${HANDOFF_SHA:?reviewed control-plane SHA}" "${KUBECONFIG:?private kubeconfig}" "${OPENSSL:?OpenSSL 3 path}"
: "${DEFAULT_MODEL:?set an authorized tool-capable model ID}"
case "$DEFAULT_MODEL" in
  azure/?*)
    : "${AZURE_FOUNDRY_PROJECT_ENDPOINT:?supply the QA resource endpoint}" "${AZURE_FOUNDRY_PROJECT_API_KEY:?supply a QA credential privately}"
    ;;
  openai/?*) : "${OPENAI_API_KEY:?supply a QA model credential privately}";;
  *) echo 'Set DEFAULT_MODEL to azure/<catalog-template> or openai/<model>.' >&2; exit 2;;
esac
[[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]]
[[ "$(git -C "$QA/framework" rev-parse HEAD)" == "$HANDOFF_SHA" ]]
[[ "$KUBECONFIG" == "$QA/kubeconfig" ]]
[[ "$(kubectl config current-context)" == "$VM" ]]
[[ "$VM" =~ ^gaia-m8-[0-9]{12}$ ]]
k() { kubectl --context "$VM" "$@"; }
guest() { limactl shell --workdir /tmp "$VM" "$@"; }
[[ "$(guest uname -m)" == aarch64 ]]
k get node -o json | jq -e '(.items|length)==1 and .items[0].status.nodeInfo.architecture=="arm64"' >/dev/null
[[ -s "$QA/profile-fragment.yaml" ]]
SITE="$QA/site"
mkdir -m 700 "$SITE"
cd "$QA/framework"
# Git records executable bits separately from the checkout's private host modes.
# Build from those recorded files so the non-root container can read its runtime.
build_context=$(mktemp -d "$QA/build-context.XXXXXXXX")
git -c tar.umask=0022 -c core.autocrlf=false -c core.eol=lf archive --format=tar "$HANDOFF_SHA" \
  | tar -xpf - -C "$build_context"
base="gaia-m8-base:$HANDOFF_SHA"
backend="docker.io/gaia-m8-qa/backend:$HANDOFF_SHA"
web="docker.io/gaia-m8-qa/web:$HANDOFF_SHA"
# Use the local Docker driver so the backend build can resolve the build's base image.
docker buildx inspect default | grep -Eq '^Driver:[[:space:]]+docker$'
docker buildx build --builder default --platform linux/arm64 --load -t "$base" -f "$build_context/docker/Dockerfile.base" "$build_context"
docker buildx build --builder default --platform linux/arm64 --load \
  --build-arg "BASE_IMAGE=$base" -t "$backend" -f "$build_context/apps/backend/Dockerfile" "$build_context"
docker buildx build --builder default --platform linux/arm64 --load \
  -t "$web" -f "$build_context/apps/frontend/Dockerfile" "$build_context"
docker image inspect "$backend" "$web" --format '{{.Architecture}} {{.Id}}' > "$QA/evidence/application-images.txt"
docker save -o "$SITE/app.tar" "$backend" "$web"
limactl copy "$SITE/app.tar" "$VM:/tmp/m8-app.tar"
guest sudo k3s ctr images import --platform linux/arm64 /tmp/m8-app.tar
guest sudo k3s ctr images ls -q | grep -Fx "$backend"
guest sudo k3s ctr images ls -q | grep -Fx "$web"
mkdir -m 700 "$SITE/auth"
docker run --rm --network none --user "$(id -u):$(id -g)" -v "$SITE/auth:/auth" "$backend" \
  node build/commands/auth-keys.js generate --output-dir /auth

# One private QA CA and separate ingress and SMTP leaves.
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 3 -subj '/CN=GAIA Mac QA Root' \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign \
  -keyout "$SITE/ca.key" -out "$SITE/ca.crt" 2>/dev/null
for leaf in ingress mail; do
  if [[ "$leaf" == ingress ]]; then sans='DNS:localhost,DNS:traefik.kube-system.svc,IP:127.0.0.1'; else sans='DNS:mac-mail'; fi
  "$OPENSSL" req -new -newkey rsa:2048 -nodes -subj "/CN=$leaf" \
    -keyout "$SITE/$leaf.key" -out "$SITE/$leaf.csr" 2>/dev/null
  printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' \
    'keyUsage=critical,digitalSignature,keyEncipherment' "subjectAltName=$sans" > "$SITE/$leaf.ext"
  "$OPENSSL" x509 -req -days 3 -in "$SITE/$leaf.csr" -CA "$SITE/ca.crt" -CAkey "$SITE/ca.key" \
    -CAcreateserial -extfile "$SITE/$leaf.ext" -out "$SITE/$leaf.crt" 2>/dev/null
done
k create namespace gaia --dry-run=client -o yaml | k apply -f -
k -n gaia create secret tls mac-ingress --key="$SITE/ingress.key" --cert="$SITE/ingress.crt"
k -n gaia create secret tls mac-mail-tls --key="$SITE/mail.key" --cert="$SITE/mail.crt"
for ns in gaia gaia-workspaces; do k -n "$ns" create configmap callback-ca --from-file=ca.pem="$SITE/ca.crt"; done
export SITE
node --input-type=module - <<'JS'
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
const p=process.env.SITE;
const fresh=()=>randomBytes(32).toString('hex');
const smtp=fresh(), inbox=fresh();
const env={...JSON.parse(fs.readFileSync(p+'/auth/auth-runtime-secrets.json','utf8')),
  JWT_ISSUER:'https://localhost:39765',GAIA_ACCESS_MODE:'restricted',GAIA_AUTH_EMAIL_ENABLED:'true',GAIA_DURABLE_RUNS_ENABLED:'true',
  INITIAL_OWNER_EMAIL:'bootstrap@mac.example.invalid',INITIAL_OWNER_PASSWORD:'Qa!'+fresh(),
  WORKSPACE_EXECUTOR_ENABLED:'true',WORKSPACE_EXECUTOR_DURABLE_ENABLED:'true',
  WORKSPACE_EXECUTOR_CALLBACK_HTTP_URL:'https://traefik.kube-system.svc/api/v1',
  WORKSPACE_EXECUTOR_CALLBACK_WEBSOCKET_URL:'wss://traefik.kube-system.svc/runner',
  WORKSPACE_EXECUTOR_JWT_SECRET:fresh(),TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY:fresh(),
  BLOB_STORAGE_DELIVERY_SIGNING_KEY:fresh(),PASSWORD_RESET_TOKEN_HMAC_KEY:fresh(),
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY:fresh(),IDENTITY_LINK_TOKEN_HMAC_KEY:fresh(),
  EMAIL_ENABLED:'true',EMAIL_SECURE:'true',EMAIL_HOST:'mac-mail',EMAIL_PORT:'1025',
  EMAIL_USER:'delivery@mac.example.invalid',EMAIL_PASSWORD:smtp,NODE_EXTRA_CA_CERTS:'/qa-ca/ca.pem',
  HOST:'0.0.0.0',USE_HTTPS:'false',API_BASE_URL:'https://localhost:39765',
  FRONTEND_BASE_URL:'https://localhost:39765',PUBLIC_API_BASE_URL:'https://localhost:39765/api/v1',
  FRONTEND_ALLOWED_URLS:'https://localhost:39765',ALLOWED_ORIGINS:'https://localhost:39765',
  DEFAULT_MODEL:process.env.DEFAULT_MODEL};
if (env.DEFAULT_MODEL.startsWith('azure/')) {
  env.AZURE_LLM_PROVIDER_ENABLED='true';
  env.AZURE_FOUNDRY_PROJECT_ENDPOINT=process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT;
  env.AZURE_FOUNDRY_PROJECT_API_KEY=process.env.AZURE_FOUNDRY_PROJECT_API_KEY;
} else {
  env.OPENAI_LLM_PROVIDER_ENABLED='true';
  env.OPENAI_API_KEY=process.env.OPENAI_API_KEY;
}
function write(name, values) {
  for(const value of Object.values(values)) if(!value || /[\r\n]/.test(value)) throw Error('Expected a single-line setting');
  fs.writeFileSync(p+'/'+name,Object.entries(values).map(([k,v])=>k+'='+v).join('\n')+'\n',{flag:'wx',mode:0o600});
}
write('backend.env',env);
write('mail.env',{MP_UI_AUTH:'inbox:'+inbox,MP_SMTP_AUTH:env.EMAIL_USER+':'+smtp,
  MP_SMTP_TLS_CERT:'/tls/tls.crt',MP_SMTP_TLS_KEY:'/tls/tls.key',MP_SMTP_REQUIRE_TLS:'true'});
fs.writeFileSync(p+'/inbox.password',inbox,{flag:'wx',mode:0o600});
fs.writeFileSync(p+'/bootstrap.password',env.INITIAL_OWNER_PASSWORD,{flag:'wx',mode:0o600});
JS
k -n gaia create secret generic mac-auth --from-env-file="$SITE/backend.env"
k -n gaia create secret generic mac-mail-env --from-env-file="$SITE/mail.env"
k -n gaia create deployment mac-mail --image=axllent/mailpit:v1.34.0 --dry-run=client -o json |
  jq '.spec.template.spec |= (.automountServiceAccountToken=false |
     .volumes=[{name:"tls",secret:{secretName:"mac-mail-tls"}}] |
     .containers[0].volumeMounts=[{name:"tls",mountPath:"/tls",readOnly:true}] |
     .containers[0].envFrom=[{secretRef:{name:"mac-mail-env"}}])' | k apply -f -
k -n gaia expose deployment mac-mail --name=mac-mail --port=1025 --target-port=1025
k -n gaia create deployment mac-web --image="$web" --dry-run=client -o json |
  jq '.spec.template.spec |= (.automountServiceAccountToken=false | .containers[0].imagePullPolicy="Never" |
    .containers[0].env=[{name:"SERVER_NAME",value:"localhost"},{name:"API_URL",value:"http://mac-api:3001"},
    {name:"VITE_API_BASE_URL",value:"https://localhost:39765"},{name:"VITE_API_BASE_PATH",value:"/api/v1"},
    {name:"VITE_GAIA_AUTH_EMAIL_ENABLED",value:"true"}])' | k apply -f -
k -n gaia expose deployment mac-web --port=80 --target-port=80
"$QA/yaml-env/bin/python" - "$QA" <<'PY'
from pathlib import Path
import os,sys,yaml
p=Path(sys.argv[1]); site=p/'site'
cfg=yaml.safe_load((p/'profile-fragment.yaml').read_text())
provider, model = os.environ['DEFAULT_MODEL'].split('/', 1)
if provider == 'azure':
    deployment = os.environ.get('AZURE_QA_DEPLOYMENT_NAME') or model
    cfg['ai'] = {'llm': {'providers': {'azure': {'deployments': {model: {'deploymentName': deployment}}}}}}
cfg['workspace-execution']['defaultProfile']='mac-arm64-qa'
cfg.setdefault('auth',{})['clients']={'web':{'allowedOrigins':['https://localhost:39765']}}
cfg['auth']['webauthn']={'rpId':'localhost','origins':['https://localhost:39765']}
cfg['workspace-execution']['profiles']['mac-arm64-qa']['kubernetes']['callbackCaConfigMap']='callback-ca'
(site/'config.production.local.yaml').write_text(yaml.safe_dump(cfg))
route=lambda prefix,name,port:{'path':prefix,'pathType':'Prefix','backend':{'service':{'name':name,'port':{'number':port}}}}
api=[route(x,'mac-api',3001) for x in ['/api','/runner','/session','/health','/live','/realtime']]
rules=[{'host':h,'http':{'paths':api+[route('/','mac-web',80)]}} for h in ['localhost','traefik.kube-system.svc']]
(site/'ingress.yaml').write_text(yaml.safe_dump({'apiVersion':'networking.k8s.io/v1','kind':'Ingress',
    'metadata':{'name':'mac-gaia','namespace':'gaia'},'spec':{'ingressClassName':'traefik',
    'tls':[{'hosts':[r['host'] for r in rules],'secretName':'mac-ingress'}],'rules':rules}}))
PY
k -n gaia create configmap mac-runtime --from-file="$SITE/config.production.local.yaml"
k apply -f charts/gaia-backend/examples/filesystem-pvc.yaml
# The object-storage Job is a Helm pre-install hook and needs its identity immediately.
k -n gaia create serviceaccount gaia-workspace-controller
k -n gaia patch serviceaccount gaia-workspace-controller -p '{"automountServiceAccountToken":false}'
cat > "$SITE/values.yaml" <<EOF
fullnameOverride: mac-api
envSecretName: mac-auth
image: {repository: docker.io/gaia-m8-qa/backend, tag: "$HANDOFF_SHA", digest: "", pullPolicy: Never}
serviceAccount: {create: false, name: gaia-workspace-controller, automount: false}
workspacePoolController: {enabled: true}
runtimeConfig: {enabled: true, existingConfigMap: mac-runtime}
podSecurityContext: {fsGroup: 10001}
objectStoragePreparation: {job: {enabled: true}}
volumes:
  - {name: gaia-data, persistentVolumeClaim: {claimName: gaia-standalone-data}}
  - {name: qa-ca, configMap: {name: callback-ca}}
volumeMounts:
  - {name: gaia-data, mountPath: /app/data}
  - {name: qa-ca, mountPath: /qa-ca, readOnly: true}
EOF
# The QA install uses its private kubeconfig and Helm directories even when the
# operator normally exports a repository file, registry credentials or API server.
for setting in "${!HELM_@}"; do unset "$setting"; done
export HELM_CACHE_HOME="$QA/helm/cache" HELM_CONFIG_HOME="$QA/helm/config" HELM_DATA_HOME="$QA/helm/data"
helm repo add bitnami https://charts.bitnami.com/bitnami --force-update
helm dependency build charts/gaia-backend
helm upgrade --install mac-gaia charts/gaia-backend --kube-context "$VM" -n gaia \
  -f charts/gaia-backend/examples/values-standalone.yaml \
  -f charts/gaia-backend/examples/values-standalone-filesystem.yaml \
  -f "$SITE/values.yaml" --wait --timeout 10m
k apply -f "$SITE/ingress.yaml"
k -n gaia rollout status deploy/mac-web --timeout=2m
k -n gaia rollout status deploy/mac-mail --timeout=2m
[[ "$(k auth can-i create pods -n gaia-workspaces --as=system:serviceaccount:gaia:gaia-workspace-controller)" == yes ]]
answer=$(k auth can-i create pods -n gaia-workspaces --as=system:serviceaccount:gaia-workspaces:gaia-workspace || true)
[[ "$answer" == no ]]
printf '%s\n' 'Isolated Mac release installed. Continue with the loopback HTTPS and inbox steps in APPLE-SILICON-HANDOFF.md.'
