import { combinedWorkerRoles } from "../packages/backend-core/src/infrastructure/workers/combinedWorkerRoles.ts";
import { execFileSync } from "node:child_process";
import { load } from "js-yaml";
import { resolveExecutable } from "./lib/resolve-executable.ts";
import process from "node:process";

const chart = "charts/gaia-backend";
const helmExecutable = resolveExecutable("HELM_EXECUTABLE", "helm");
const immutableDigest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const immutableImageArguments = [
    "--set-string",
    `image.digest=${immutableDigest}`,
];
const standalone = render([]);
const standaloneMigration = render([
    "--set",
    "migrations.job.enabled=true",
]);
const distributed = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    ...immutableImageArguments,
]);
assert(!standalone.includes("GAIA_CONFIG_delegation_"), "Delegation must preserve existing operator settings by default");
const delegationProfile = ["-f", chart + "/examples/values-delegation.yaml"];
const delegation = render(["-f", chart + "/values-distributed.yaml", ...immutableImageArguments, ...delegationProfile]);
for (const [setting, expected] of [["mode", "prepare"], ["suspendWrites", "true"], ["dailyChangeLimit", "0"], ["releases", "false"]]) {
    assert(countEnvironmentValue(delegation, "GAIA_CONFIG_delegation_" + setting, expected) === 2,
        "Delegation settings must agree on API and scheduler without changing the migration Job");
}
assert(countEnvironmentValue(render(delegationProfile), "GAIA_CONFIG_delegation_mode", "prepare") === 1,
    "Standalone should run the scheduler in the same pod");
assertRenderFails(["--set", "delegation.mode=execute,delegation.dailyChangeLimit=1001"], "delegation.dailyChangeLimit");
assertRenderFails(["--set", "delegation.mode=execute,delegation.releaseActions=unknown"], "delegation.releaseActions");
assertRenderFails(["--set", "delegation.mode=prepare,delegation.resolverImage=example:latest"], "delegation.resolverImage");
assertRenderFails(["--set", "delegation.mode=execute,extraEnv[0].name=DELEGATION_MODE"], "extraEnv must not duplicate delegation policy");
assertRenderFails(["--set", "delegation.mode=execute,delegation.release=true"], "Unknown delegation setting");
assertRenderFails(["--set-string", "delegation.mode=execute,delegation.suspendWrites=false"], "delegation.suspendWrites must be a boolean");
// Helm --reuse-values can retain a pre-0.6 chart's values without a maintenance block.
const oldWorkerValues = ["--set", "workers.maintenance=null,workers.groups=null"];
assert(render(oldWorkerValues) === standalone, "legacy standalone values must preserve the default manifests");
assert(render(["-f", "charts/gaia-backend/values-distributed.yaml", ...immutableImageArguments, ...oldWorkerValues]) === distributed,
    "legacy distributed values must preserve the combined worker");

for (const [key, template] of [
    ["workers.combined", "worker-deployment"],
    ["migrations.job", "migration-job"],
    ["objectStoragePreparation.job", "object-storage-preparation-job"],
]) {
    const workload = render([
        "-f", chart + "/values-distributed.yaml", ...immutableImageArguments,
        "--set", key + ".enabled=true",
        "--set-string", key + ".workingDir=/app",
        "--set-string", key + ".command[0]=/usr/bin/node",
        "--set-string", key + ".args[0]=custom script.js," + key + ".args[1]=--example",
        "--show-only", "templates/" + template + ".yaml",
    ]);
    assert(workload.includes('workingDir: "/app"'), key + " must honor the working directory");
    assert(workload.includes('command: ["/usr/bin/node"]'), key + " must honor the executable");
    assert(workload.includes('args: ["custom script.js","--example"]'), key + " must preserve argument boundaries");
}
for (const [template, args] of [["migration-job", "migrate"], ["object-storage-preparation-job", "prepare-local-object-storage"]]) {
    const job = render(["--set", "migrations.job.enabled=true,objectStoragePreparation.job.enabled=true", "--show-only", "templates/" + template + ".yaml"]);
    assert(job.includes('command: ["gaia-backend"]') && job.includes('args: ["' + args + '"]'), template + " must invoke the package executable");
    assert(!job.includes("workingDir:"), template + " must inherit the application image working directory");
}
const distributedCommitImage = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    "--set-string",
    "image.tag=0123456789abcdef0123456789abcdef01234567",
]);
const maintenanceExample = [
    "-f", "charts/gaia-backend/values-distributed.yaml", ...immutableImageArguments,
    "-f", "charts/gaia-backend/examples/values-hosted-computer-identity.yaml",
];
assert(render(["--set", "workspacePoolController=null"]) === standalone,
    "upgrading from a chart without workspace pools must preserve the single-VM installation");
assert(!distributed.includes("/var/run/gaia-kubernetes"), "the default distributed chart must omit workspace credentials");
const poolFlags = ["--set", "workspacePoolController.enabled=true", "--set-string", "serviceAccount.name=pool-api"];
const poolManifests = render([...maintenanceExample, ...poolFlags, "--set", "objectStoragePreparation.job.enabled=true"]);
const poolPods = poolManifests.split(/^---\s*$/m).filter(doc => /^kind: (Deployment|Job)$/m.test(doc));
const mounted = poolPods.filter(doc => doc.includes("mountPath: /var/run/gaia-kubernetes"));
assert(mounted.length === 3, "only the API, combined worker and dedicated maintenance worker need the pool credential");
for (const pod of poolPods) {
    const controller = /^kind: Deployment$/m.test(pod) && /app.kubernetes.io\/component: (api|worker|maintenance)\s/.test(pod);
    assert(pod.includes("mountPath: /var/run/gaia-kubernetes") === controller, "unexpected workspace token recipient");
    assert(pod.includes("serviceAccountToken:") === controller, "unexpected workspace token projection");
}
assertRenderFails(["--set", "workspacePoolController.enabled=true"], "requires a dedicated serviceAccount.name");
assertRenderFails([...poolFlags, "--set", "automountServiceAccountToken=true"], "automountServiceAccountToken=false");
const dedicatedWorkers = render([
    ...maintenanceExample,
    "--set", "objectStoragePreparation.job.enabled=true",
    "--set-string", "componentEnvSecretNames.maintenance=maintenance-settings",
    "--set-json", 'workers.maintenance.volumes=[{"name":"allocator-volume","secret":{"secretName":"allocator-certificate"}}]',
    "--set-json", 'workers.maintenance.volumeMounts=[{"name":"allocator-volume","mountPath":"/var/run/allocator","readOnly":true}]',
]).split(/^---\s*$/m);
const maintenancePod = dedicatedWorkers.find(document => document.includes("build/workers/maintenance.js"));
assert(maintenancePod && countEnvironmentValue(maintenancePod, "MAINTENANCE_ENABLED", "true") === 1, "dedicated maintenance must start");
assert(countEnvironmentValue(maintenancePod, "MAINTENANCE_HOST_MODE", "dedicated-worker") === 1, "dedicated maintenance host mode must be set once");
assert(dedicatedWorkers.filter(document => document.includes("build/workers/maintenance.js")).length === 1, "one maintenance Deployment");
const upgradedMaintenance = render([...maintenanceExample, "--set", "workers.maintenance.resources=null",
    "--set-string", "workers.combined.resources.limits.cpu=750m"]).split(/^---\s*$/m).find(document => document.includes("build/workers/maintenance.js"));
assert(upgradedMaintenance?.includes("cpu: 750m"), "new maintenance worker must inherit existing worker limits when retained values omit its resources");
for (const authority of ["serviceAccountName: gaia-computer-maintenance", "azure.workload.identity/use", "allocator-certificate", "/var/run/allocator", "maintenance-settings"]) {
    assert(maintenancePod.includes(authority), `maintenance missing ${authority}`);
    assert(dedicatedWorkers.every(document => document === maintenancePod || !document.includes(authority)), `maintenance setting leaked: ${authority}`);
}
const combinedPod = dedicatedWorkers.find(document => document.includes("build/workers/index.js"));
assert(combinedPod && countEnvironmentValue(combinedPod, "MAINTENANCE_ENABLED", "false") === 1, "combined worker must leave maintenance to dedicated worker");
const apiPod = dedicatedWorkers.find(document => document.includes("app.kubernetes.io/component: api") && document.includes("kind: Deployment"));
assert(apiPod && countEnvironmentValue(apiPod, "MAINTENANCE_ENABLED", "false") === 1, "API must leave maintenance to dedicated worker");
for (const pod of [apiPod, combinedPod]) {
    assert(countEnvironmentValue(pod, "GAIA_DRAIN_FILE_PATH", "/app/apps/backend/tmp/.gaia-draining") === 1, "the drain marker must use the application-owned container directory");
    assert(pod.includes('touch -- "$GAIA_DRAIN_FILE_PATH"'), "the shutdown hook must use the configured marker path as a single argument");
}
assertRenderFails([...maintenanceExample, "--set-string", "workers.maintenance.serviceAccountName=default"], "must name a non-default service account");
assertRenderFails([...maintenanceExample, "--set-string", "serviceAccount.name=gaia-computer-maintenance"], "differs from the shared service account");
const distributedSemanticImage = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    "--set-string",
    "image.tag=18.1.0-alpha.42",
]);
const immutable = render([
    "--set-string",
    "image.repository=registry.example.invalid/gaia/backend",
    "--set-string",
    `image.digest=${immutableDigest}`,
]);
const runtimeConfig = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    ...immutableImageArguments,
    "--set",
    "runtimeConfig.enabled=true",
    "--set",
    "runtimeConfig.existingConfigMap=gaia-runtime-config",
]);
const standaloneExample = render([
    "-f",
    "charts/gaia-backend/examples/values-standalone.yaml",
]);
const standaloneFilesystemExample = render([
    "-f",
    "charts/gaia-backend/examples/values-standalone.yaml",
    "-f",
    "charts/gaia-backend/examples/values-standalone-filesystem.yaml",
]);
const standaloneCombined = render([
    "-f",
    "packages/backend-core/test/acceptance/kubernetes/values-standalone-combined.yaml",
]);
const distributedExample = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    "-f",
    "charts/gaia-backend/examples/values-distributed.yaml",
]);
const distributedAzureRealtimeMedia = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    "-f",
    "charts/gaia-backend/examples/values-distributed.yaml",
    "-f",
    "charts/gaia-backend/examples/values-realtime-media-azure.yaml",
]);
const distributedSeaweedRealtimeMedia = render([
    "-f",
    "charts/gaia-backend/values-distributed.yaml",
    "-f",
    "charts/gaia-backend/examples/values-distributed.yaml",
    "-f",
    "charts/gaia-backend/examples/values-realtime-media-seaweedfs.yaml",
]);
const httpRoute = render([
    "--set",
    "httpRoute.enabled=true",
    "--set",
    "httpRoute.parentRefs[0].name=gaia-gateway",
    "--set",
    "httpRoute.rules[0].matches[0].path.type=PathPrefix",
    "--set-string",
    "httpRoute.rules[0].matches[0].path.value=/",
    "--set-string",
    "httpRoute.rules[1].timeouts.request=20m",
]);
const ingress = render([
    "--set",
    "ingress.enabled=true",
    "--set",
    "ingress.hosts[0].host=gaia.example.com",
    "--set-string",
    "ingress.hosts[0].paths[0].path=/",
    "--set",
    "ingress.hosts[0].paths[0].pathType=Prefix",
]);

const privateDns = render([
    ...maintenanceExample,
    "--set", "objectStoragePreparation.job.enabled=true",
    "--set-json", 'hostAliases=[{"ip":"192.0.2.10","hostnames":["gaia.test"]}]',
    "--set-json", 'dnsConfig={"searches":["workspace.test"]}',
]).split(/^---\s*$/m).filter(document => /^kind: (Deployment|Job)$/m.test(document));
assert(privateDns.length === 5, "private DNS example must exercise all three roles and both hook Jobs");
for (const workload of privateDns) {
    assert(workload.includes("hostAliases:") && workload.includes("gaia.test") && workload.includes("192.0.2.10"),
        "each workload must use the configured host aliases");
    assert(workload.includes("dnsConfig:") && workload.includes("workspace.test"),
        "each workload must use the configured pod DNS settings");
}
assert(!distributed.includes("hostAliases:") && !distributed.includes("dnsConfig:"), "default workloads must use cluster DNS");

assert(countKind(standalone, "Deployment") === 1, "standalone must render one Deployment");

assert(countKind(standalone, "Job") === 0, "standalone must not render a migration Job");

assert(standalone.includes('value: "combined"'), "standalone API must use the combined role");

assert(standalone.includes('image: "gaiaframework-backend:4.1.33"'), "standalone must default to Chart.appVersion instead of latest");

assert(countEnvironmentValue(standalone, "DATABASE_MIGRATIONS_MODE", "auto") === 1, "standalone startup migrations must remain automatic without a migration Job");

assert(standalone.includes("path: /health/ready"), "standalone must render readiness");

assert(!standalone.includes("gaia-backend-worker"), "standalone must not render a worker Deployment");

assert(countKind(standaloneMigration, "Job") === 1, "standalone must support an explicit migration Job");

assert(countEnvironmentValue(standaloneMigration, "DATABASE_MIGRATIONS_MODE", "validate") === 1, "standalone API must validate migrations when the migration Job is enabled");

assert(countEnvironmentValue(standaloneMigration, "DATABASE_MIGRATIONS_MODE", "auto") === 1, "the standalone migration Job must remain the sole automatic migrator");

assert(countKind(standaloneCombined, "Deployment") === 1, "combined standalone must render one Deployment");

assert(!standaloneCombined.includes('args: ["migrate"]'), "combined standalone must not render a dedicated migration Job");

assert(standaloneCombined.includes('args: ["prepare-local-object-storage"]'), "combined standalone acceptance must prepare Azurite object storage");

assert(standaloneCombined.includes("name: DATABASE_MIGRATIONS_MODE")
    && standaloneCombined.includes('value: "auto"'), "combined standalone must retain automatic startup migrations");

assert(standaloneCombined.includes('value: "combined"'), "combined standalone must use the combined role");

assert(standaloneCombined.includes("name: DATABASE_TYPE")
    && standaloneCombined.includes('value: pg'), "combined standalone must use PostgreSQL");

assert(standaloneCombined.includes("name: REDIS_ENABLED")
    && standaloneCombined.includes('value: "true"'), "combined standalone must enable Redis");

assert(standaloneCombined.includes("name: QUEUE_PROVIDER")
    && standaloneCombined.includes('value: memory'), "combined standalone must preserve memory queues");

assert(standaloneCombined.includes("name: USER_EVENTS_DELIVERY_MODE")
    && standaloneCombined.includes('value: durable'), "combined standalone must host durable user events inline");

assert(!standaloneCombined.includes("gaia-backend-worker"), "combined standalone must not render a worker Deployment");

const sidecarProfile = ["-f", chart + "/examples/values-standalone-bullmq.yaml"];
const sidecarManifest = render(sidecarProfile);
assert(countKind(sidecarManifest, "Deployment") === 1, "standalone BullMQ shares one pod");
assert(countKind(sidecarManifest, "Job") === 1, "the standalone BullMQ profile must migrate before rollout");
const sidecarApi = load(render([...sidecarProfile, "--show-only", "templates/deployment.yaml"])) as {
    spec: { strategy: { type: string }; template: { spec: { containers: {
        name: string; command?: string[]; env: { name: string; value?: string }[];
    }[] } } };
};
const containers = sidecarApi.spec.template.spec.containers;
assert(sidecarApi.spec.strategy.type === "Recreate", "keep one standalone pod during upgrades");
assert(containers.length === 2 && containers[1].name === "worker", "the API and worker must share the standalone pod");
assert(containers[1].command?.includes("build/workers/index.js"), "use the configured combined worker entrypoint");
for (const container of containers) {
    const expectedRole = container.name === "worker" ? "worker" : "combined";
    assert(container.env.some(entry => entry.name === "GAIA_PROCESS_ROLE" && entry.value === expectedRole), "only the API requires token-issuing authority");
    assert(container.env.some(entry => entry.name === "QUEUE_PROVIDER" && entry.value === "bullmq"), "both containers must use the same queue");
    assert(container.env.some(entry => entry.name === "GAIA_ROUTING_PROVIDER" && entry.value === "redis"), "the worker must reach devices connected to the API");
}
assertRenderFails([...sidecarProfile, "--set", "workers.combined.replicaCount=2"], "shares the single API pod");
assertRenderFails([...sidecarProfile, "--set", "workers.combined.healthPort=3001"], "health port must differ");

assert(countKind(distributed, "Deployment") === 2, "distributed must render API and worker Deployments");

assert(countKind(distributed, "Job") === 1, "distributed must render one migration Job");

assert(countKind(distributed, "HorizontalPodAutoscaler") === 1, "distributed must render one API HPA");

const apiRender = ["-f", chart + "/values-distributed.yaml", ...immutableImageArguments, "--show-only", "templates/deployment.yaml"];
const autoscaledApi = load(render(apiRender)) as { spec: { replicas?: number } };
const fixedApi = load(render([...apiRender, "--set", "autoscaling.enabled=false,replicaCount=3"])) as typeof autoscaledApi;
assert(!Object.hasOwn(autoscaledApi.spec, "replicas"), "the autoscaled API must leave spec.replicas to the HPA");
assert(fixedApi.spec.replicas === 3, "fixed-size API deployments must honor replicaCount");

assert(countKind(distributed, "PodDisruptionBudget") === 1, "distributed must render one API PDB");

assert(distributed.includes("name: gaia-validation-gaia-backend-worker"), "worker Deployment is missing");

assert(distributed.includes('value: "api"'), "distributed API role is missing");

assert(distributed.includes('value: "worker"'), "distributed worker role is missing");

assert(distributed.includes("name: MAINTENANCE_LOCK_ENABLED")
    && distributed.includes('value: "true"'), "distributed maintenance locking must be explicit");

assert(distributed.includes("name: RUNTIME_EXECUTOR_ENABLED")
    && distributed.includes('value: "false"'), "distributed local runtime execution must be disabled");

assert(distributed.includes('command: ["node","build/workers/index.js"]'), "combined worker command is missing");

assert(distributed.includes('args: ["migrate"]'), "migration command is missing");

assert(countEnvironmentValue(distributed, "DATABASE_MIGRATIONS_MODE", "validate") === 2, "distributed API and worker pods must validate migrations");

assert(countEnvironmentValue(distributed, "DATABASE_MIGRATIONS_MODE", "auto") === 1, "the distributed migration Job must remain the sole automatic migrator");

assert(distributed.includes("activeDeadlineSeconds: 900"), "migration Job must have a bounded active deadline");

assert((distributed.match(/workingDir: "\/app\/apps\/backend"/g) ?? []).length === 1, "only the stock worker needs the explicit backend working directory");

assert(distributed.includes("containerPort: 3001"), "API container port must be numeric");

assert(distributed.includes("containerPort: 3002"), "worker health port must be numeric");

assert(distributed.includes("app.kubernetes.io/component: api"), "API selectors are missing");

assert(distributed.includes("app.kubernetes.io/component: worker"), "worker selectors are missing");

assert(immutable.includes("image: \"registry.example.invalid/gaia/backend@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\""), "immutable image digest rendering is missing");

assert(distributedCommitImage.includes('image: "gaiaframework-backend:0123456789abcdef0123456789abcdef01234567"'), "distributed full-commit image tags must render");

assert(distributedSemanticImage.includes('image: "gaiaframework-backend:18.1.0-alpha.42"'), "distributed immutable semantic-version image tags must render");

assert((runtimeConfig.match(/mountPath: "\/app\/apps\/backend\/config\.production\.local\.yaml"/g) ?? []).length === 3, "API, worker, and migration containers must mount the runtime config");

assert((runtimeConfig.match(/name: "gaia-runtime-config"/g) ?? []).length === 3, "API, worker, and migration pods must reference the runtime ConfigMap");

assert((runtimeConfig.match(/name: NODE_ENV\n\s+value: "production"/g) ?? []).length === 3, "API, worker, and migration processes must load production configuration");

assert(standaloneExample.includes("name: gaia-runtime-config"), "standalone example must reference the runtime ConfigMap");

assert(countKind(standaloneFilesystemExample, "Deployment") === 1
    && countKind(standaloneFilesystemExample, "HorizontalPodAutoscaler") === 0, "filesystem storage example must remain single-instance standalone");

assert(countEnvironmentValue(standaloneFilesystemExample, "BLOB_STORAGE_ENABLED", "true") === 1
    && standaloneFilesystemExample.includes("value: filesystem"), "filesystem storage example must enable the filesystem provider");

assert(standaloneFilesystemExample.includes("claimName: gaia-standalone-data")
    && standaloneFilesystemExample.includes("mountPath: /app/data"), "filesystem storage example must mount the persistent data claim");

assert(countKind(distributedExample, "Deployment") === 2, "distributed example must preserve API and worker Deployments");

assert((distributedExample.match(/name: gaia-backend-common/g) ?? []).length === 3, "distributed API, worker, and migration workloads must receive the common Secret");

assert((distributedExample.match(/name: gaia-backend-auth-issuer/g) ?? []).length === 1, "only the distributed API workload may receive auth issuer authority");

assert((distributedExample.match(/name: gaia-backend-auth-verifier/g) ?? []).length === 2, "distributed worker and migration workloads must receive verifier authority");

const hostedSplitAuth = render(["-f", "charts/gaia-backend/values-distributed.yaml", "-f", "charts/gaia-backend/examples/values-distributed.yaml",
    "-f", "charts/gaia-backend/examples/values-hosted-computer-identity.yaml", "--set", "objectStoragePreparation.job.enabled=true"]).split(/^---\s*$/m);
const hostedAuthWorkloads = hostedSplitAuth.filter(doc => doc.includes("envFrom:") && doc.includes("name: gaia-backend-common"));
assert(hostedAuthWorkloads.length === 5, "hosted split auth must cover the API, two workers and two Jobs");
for (const workload of hostedAuthWorkloads) {
    const api = workload.includes("kind: Deployment") && workload.includes("app.kubernetes.io/component: api");
    assert(workload.includes("name: gaia-backend-auth-issuer") === api, "only the API may receive the issuer Secret");
    assert(workload.includes("name: gaia-backend-auth-verifier") === !api, "both workers and Jobs need the verifier Secret");
    assert(workload.includes("serviceAccountName: gaia-computer-maintenance") === workload.includes("build/workers/maintenance.js"),
        "only maintenance may receive the allocator service account");
}

assert((distributedAzureRealtimeMedia.match(/name: REALTIME_MEDIA_TEMP_STORAGE_PROVIDER\n\s+value: azure/g) ?? []).length === 3
    && !distributedAzureRealtimeMedia.includes("REALTIME_MEDIA_TEMP_STORAGE_ACCESS_KEY"), "Azure realtime-media staging must use the native Azure credential contract");

assert(countEnvironmentValue(distributedAzureRealtimeMedia, "REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT", "") === 3, "Azure realtime-media staging must not configure a custom endpoint");

assert((distributedSeaweedRealtimeMedia.match(/name: REALTIME_MEDIA_TEMP_STORAGE_PROVIDER\n\s+value: s3/g) ?? []).length === 3
    && countEnvironmentValue(distributedSeaweedRealtimeMedia, "REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE", "true") === 3, "SeaweedFS realtime-media staging must use path-style S3");

assert((distributedSeaweedRealtimeMedia.match(/mountPath: \/etc\/gaia\/realtime-media/g) ?? []).length === 3, "SeaweedFS realtime-media staging CA must mount in API, worker, and migration workloads");

assert(!standalone.includes("gaia-backend-auth-issuer")
    && (standalone.match(/name: gaia-backend-env/g) ?? []).length === 1, "legacy standalone rendering must retain its single Secret contract");

assert(countKind(httpRoute, "HTTPRoute") === 1 && httpRoute.includes("port: 3001"), "HTTPRoute must target the canonical service port");
const routeRules = httpRoute.split("\n    - backendRefs:");
assert(routeRules.length === 3 && routeRules[1].includes("\n      matches:") &&
    routeRules[2].includes("\n      timeouts:\n        request: 20m"),
    "A rule with a request timeout and the implicit root match must remain a separate backend rule");

assert(countKind(ingress, "Ingress") === 1 && ingress.includes("number: 3001"), "Ingress must target the canonical service port");

assertRenderFails(["--set", "replicaCount=2"], "standalone deployments require replicaCount=1");

assertRenderFails(["--set", "autoscaling.enabled=true"], "standalone deployments do not support autoscaling");

assertRenderFails(["-f", "charts/gaia-backend/values-distributed.yaml"], "distributed deployments require image.digest, a full 40-character Git commit image.tag, or an immutable semantic-version image.tag");

assertRenderFails([
    "-f", "charts/gaia-backend/values-distributed.yaml",
    "--set-string", "image.tag=latest",
], "distributed deployments require image.digest, a full 40-character Git commit image.tag, or an immutable semantic-version image.tag");

assertRenderFails([
    "-f", "charts/gaia-backend/values-distributed.yaml",
    "--set-string", "image.tag=release-candidate",
], "distributed deployments require image.digest, a full 40-character Git commit image.tag, or an immutable semantic-version image.tag");

assertRenderFails([
    "-f", "charts/gaia-backend/values-distributed.yaml",
    "--set-string", "image.tag=18.1",
], "distributed deployments require image.digest, a full 40-character Git commit image.tag, or an immutable semantic-version image.tag");

assertRenderFails([
    "-f", "charts/gaia-backend/values-distributed.yaml",
    "--set-string", "image.tag=18.1.0+build.4",
], "distributed deployments require image.digest, a full 40-character Git commit image.tag, or an immutable semantic-version image.tag");

assertRenderFails(["--set-string", "image.digest=sha256:invalid"], "image.digest must be a sha256 digest with 64 hexadecimal characters");

assertRenderFails(["--set", "runtimeConfig.enabled=true"], "runtimeConfig.enabled requires runtimeConfig.existingConfigMap");

assertRenderFails(["--set", "extraEnv[0].name=NODE_ENV", "--set-string", "extraEnv[0].value=development"], "extraEnv must not override chart-owned environment variable NODE_ENV");

assertRenderFails([
    "--set", "extraEnv[0].name=REDIS_URL",
    "--set-string", "extraEnv[0].value=redis://first:6379",
    "--set", "extraEnv[1].name=REDIS_URL",
    "--set-string", "extraEnv[1].value=redis://second:6379",
], "extraEnv contains duplicate environment variable REDIS_URL");

const groupProfile = ["-f", chart + "/values-distributed.yaml", ...immutableImageArguments];
const groupArgs = ["--set", "workers.groups.indexing.roles={embedding-indexing},workers.groups.general.roles={remaining}"];
const poolGroups = render([...groupProfile, ...groupArgs, ...poolFlags]).split(/^---\s*$/m);
const indexingGroup = poolGroups.find(doc => doc.includes('gaia-worker-group: "indexing"'));
const generalGroup = poolGroups.find(doc => doc.includes('gaia-worker-group: "general"'));
assert(indexingGroup && !indexingGroup.includes("serviceAccountToken:"), "indexing-only workers must omit the workspace credential");
assert(generalGroup?.includes("serviceAccountToken:"), "the worker resolving Runs must receive the workspace credential");

const gatewayArgs = ["--set", "mcpGateway.enabled=true,mcpGateway.existingClientSecret=mcp-proof-client,podSecurityContext.fsGroup=10001"];
for (const key of ["MCP_EXECUTION_MODE", "GAIA_CONFIG_mcp_executionMode", "GAIA_CONFIG_mcp_gateway_url",
    "GAIA_CONFIG_mcp_gateway_caFile", "GAIA_CONFIG_mcp_gateway_certFile", "GAIA_CONFIG_mcp_gateway_keyFile",
    "GAIA_CONFIG_mcp_enabled", "GAIA_CONFIG_mcp_transports_remote_enabled", "GAIA_CONFIG_tools_capabilities_mcp_enabled"]) {
    assertRenderFails([...gatewayArgs, "--set-string", `extraEnv[0].name=${key},extraEnv[0].value=in-process`],
        `extraEnv must not override chart-owned environment variable ${key}`);
}
const parentOverride = (settings: object) => ["--set-json", "extraEnv=" + JSON.stringify([
    { name: "GAIA_CONFIG_mcp", value: JSON.stringify(settings) },
])];
assertRenderFails([...gatewayArgs, ...parentOverride({ executionMode: "in-process" })], "through GAIA_CONFIG_mcp");
assertRenderFails([...gatewayArgs, "--set-string", "extraEnv[0].name=GAIA_CONFIG_mcp.executionMode,extraEnv[0].value=in-process"],
    "extraEnv must not override chart-owned environment variable");
render([...gatewayArgs, ...parentOverride({ userServers: { mode: "approved-origins" } })]);
for (const [profile, clients] of [
    [[], 1],
    [groupProfile, 2],
    [[...groupProfile, ...groupArgs], 2],
] as const) {
    const manifest = render([...profile, ...gatewayArgs, "--set", "migrations.job.enabled=true"]);
    const workloads = manifest.split(/^---$/m);
    const mounted = workloads.filter(document => document.includes("secretName: \"mcp-proof-client\""));
    assert(mounted.length === clients, "Unexpected number of MCP client mounts");
    for (const workload of mounted) {
        assert(workload.includes("kind: Deployment") && workload.includes('gaia-mcp-client: "true"') &&
            workload.includes("name: MCP_GATEWAY_KEY_FILE") && workload.includes("defaultMode: 0440"),
        "MCP caller must have a scoped identity, selector and file permissions");
        assert(workload.includes('name: GAIA_CONFIG_mcp_executionMode') && workload.includes('value: "$(MCP_EXECUTION_MODE)"'),
            "Gateway callers must pin the effective GAIA execution mode");
        assert(!workload.includes('gaia-worker-group: "indexing"'), "Embedding-only workers must not receive the MCP client key");
    }
}
assert(!standalone.includes("mcp-client-tls") && !distributed.includes("MCP_GATEWAY_URL"), "The gateway is opt-in");
assertRenderFails(["--set", "mcpGateway.enabled=true"], "mcpGateway");
const grouped = render([...groupProfile, "-f", chart + "/values-worker-groups.yaml", "--set", "workers.groups.indexing.replicaCount=3"]);
if (
    countKind(grouped, "Deployment") !== 3 ||
    !grouped.includes('value: "embedding-indexing"') ||
    !grouped.includes('gaia-worker-group: "general"') ||
    !grouped.includes('replicas: 3')
) {
    throw new Error("Expected separate indexing and general Deployments");
}
// Rendering one group per runtime role also checks the chart inventory for drift.
const perRole = combinedWorkerRoles.map(role => `workers.groups.${role}.roles[0]=${role}`).join(",");
const split = render([...groupProfile, "--set-string", perRole]);
if (countKind(split, "Deployment") !== 1 + combinedWorkerRoles.length) {
    throw new Error("Expected an API Deployment and one Deployment per combined-worker role");
}
assert(render(["--set", "workflows=null"]) === standalone, "Existing releases without workflow values must keep the native profile");
const workflowProfiles = [
    "--set", "workflows.defaultProfile=temporal-cloud,workflows.temporalCloud.enabled=true,workflows.temporalSelfHosted.enabled=true",
    "--set-string", "workflows.temporalCloud.address=cloud.example:7233,workflows.temporalCloud.namespace=gaia.test",
    "--set-string", "workflows.temporalCloud.apiKeySecret.name=cloud-key,workflows.temporalCloud.apiKeySecret.key=key",
    "--set-string", "workflows.temporalSelfHosted.address=temporal:7233,workflows.temporalSelfHosted.namespace=default",
    "--set", "workflows.temporalSelfHosted.tls=true",
    "--set-string", "workflows.temporalSelfHosted.apiKeySecret.name=self-hosted-key,workflows.temporalSelfHosted.apiKeySecret.key=key",
];
const workflowSidecar = load(render([
    ...sidecarProfile,
    ...workflowProfiles,
    "--set", "deploymentStrategy.type=RollingUpdate",
    "--show-only", "templates/deployment.yaml",
])) as typeof sidecarApi;
assert(workflowSidecar.spec.strategy.type === "Recreate", "a standalone worker must remain single-instance during rollout");
for (const container of workflowSidecar.spec.template.spec.containers) {
    const envNames = new Set(container.env.map(entry => entry.name));
    for (const prefix of ["WORKFLOWS_TEMPORAL", "WORKFLOWS_TEMPORAL_CLOUD"]) {
        assert(envNames.has(prefix + "_ADDRESS"), "standalone API and worker must agree on the Temporal endpoint");
        assert(envNames.has(prefix + "_API_KEY") === (container.name === "worker"), "only the scheduling sidecar needs Temporal credentials");
    }
}

for (const args of [[], groupProfile, maintenanceExample, [...groupProfile, "--set-string", perRole]]) {
    const manifest = render([...args, ...workflowProfiles]);
    const workloads = manifest.split(/^---\s*$/m).filter(doc => /^kind: Deployment$/m.test(doc));
    for (const workload of workloads) {
        assert(countEnvironmentValue(workload, "WORKFLOWS_DEFAULT_PROFILE", "temporal-cloud") === 1, "Every GAIA pod needs the same default workflow profile");
        const connects = countEnvironmentValue(workload, "GAIA_PROCESS_ROLE", "combined") === 1 ||
            countEnvironmentValue(workload, "GAIA_WORKER_ROLES", "scheduler") === 1 ||
            (workload.includes("app.kubernetes.io/component: worker\n") && !workload.includes("name: GAIA_WORKER_ROLES"));
        for (const prefix of ["WORKFLOWS_TEMPORAL", "WORKFLOWS_TEMPORAL_CLOUD"]) {
            assert(workload.includes("name: " + prefix + "_NAMESPACE"), "Every GAIA pod needs the Temporal deployment identity");
            assert(workload.includes("name: " + prefix + "_API_KEY") === connects, "Only workflow scheduling hosts should receive Temporal credentials");
        }
    }
}
assertRenderFails([...groupProfile, "--set", "workers.groups.one.roles={runs}"], "Unassigned worker roles");
assertRenderFails([...groupProfile, "--set", "workers.groups.one.roles={runs,runs}"], "assigned multiple times");
assertRenderFails([...groupProfile, "--set", "workers.groups.one.roles={typo}"], "Unknown worker role");
assertRenderFails([...groupProfile, ...groupArgs, "--set", "workers.groups.plus.roles={remaining}"], "Use remaining alone");
assertRenderFails([...groupProfile, ...groupArgs, "--set", "workers.groups.indexing.replicaCount=0"], "positive replicaCount");
assertRenderFails(groupArgs, "workers.groups requires");

process.stdout.write("GAIA Helm profiles, examples, and exposure assertions passed.\n");

function render(extraArgs: string[]) {
    return execFileSync(helmExecutable, ["template", "gaia-validation", chart, ...extraArgs], { encoding: "utf8" }).replaceAll("\r\n", "\n");
}

function countKind(manifest: string, kind: string) {
    return manifest.match(new RegExp(`^kind: ${kind}$`, "gm"))?.length ?? 0;
}

function countEnvironmentValue(manifest: string, name: string, value: string) {
    const pattern = new RegExp(String.raw `name: ${name}\n\s+value: "${value}"`, "g");
    return manifest.match(pattern)?.length ?? 0;
}

function assertRenderFails(extraArgs: string[], expectedMessage: string) {
    try {
        render(extraArgs);
    }
    catch (error) {
        const detail = error && typeof error === "object" ? error as {
            stdout?: string | Buffer;
            stderr?: string | Buffer;
        } : {};
        const output = `${detail.stdout ?? ""}\n${detail.stderr ?? ""}`;
        assert(output.includes(expectedMessage), `missing Helm validation error: ${expectedMessage}`);
        return;
    }
    throw new Error(`Helm rendering unexpectedly succeeded: ${expectedMessage}`);
}

function assert(condition: unknown, message: string): asserts condition {
    if (!condition)
        throw new Error(message);
}

await import('./validate-gaia-voice-hosting-helm.ts');
