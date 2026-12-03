import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

const chart = "charts/gaia-backend";
const helm = process.env.HELM_EXECUTABLE || "helm";
const kubeconform = process.env.KUBECONFORM_EXECUTABLE || "kubeconform";
const kubernetesVersion = process.env.KUBERNETES_VERSION;
const immutableDigest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const profiles = [
    { name: "default", helmArgs: [] },
    { name: "standalone migration", helmArgs: ["--set", "migrations.job.enabled=true"] },
    {
        name: "standalone example",
        helmArgs: ["-f", "charts/gaia-backend/examples/values-standalone.yaml"],
    },
    {
        name: "standalone filesystem example",
        helmArgs: [
            "-f", "charts/gaia-backend/examples/values-standalone.yaml",
            "-f", "charts/gaia-backend/examples/values-standalone-filesystem.yaml",
        ],
    },
    {
        name: "distributed",
        helmArgs: [
            "-f", "charts/gaia-backend/values-distributed.yaml",
            "--set-string", `image.digest=${immutableDigest}`,
        ],
    },
    {
        name: "distributed example",
        helmArgs: [
            "-f", "charts/gaia-backend/values-distributed.yaml",
            "-f", "charts/gaia-backend/examples/values-distributed.yaml",
        ],
    },
    {
        name: "distributed Azure realtime media",
        helmArgs: [
            "-f", "charts/gaia-backend/values-distributed.yaml",
            "-f", "charts/gaia-backend/examples/values-distributed.yaml",
            "-f", "charts/gaia-backend/examples/values-realtime-media-azure.yaml",
        ],
    },
    {
        name: "distributed SeaweedFS realtime media",
        helmArgs: [
            "-f", "charts/gaia-backend/values-distributed.yaml",
            "-f", "charts/gaia-backend/examples/values-distributed.yaml",
            "-f", "charts/gaia-backend/examples/values-realtime-media-seaweedfs.yaml",
        ],
    },
    {
        name: "ingress",
        helmArgs: [
            "--set", "ingress.enabled=true",
            "--set", "ingress.hosts[0].host=gaia.example.com",
            "--set-string", "ingress.hosts[0].paths[0].path=/",
            "--set", "ingress.hosts[0].paths[0].pathType=Prefix",
        ],
    },
    {
        name: "Gateway API",
        allowMissingSchemas: true,
        helmArgs: [
            "--set", "httpRoute.enabled=true",
            "--set", "httpRoute.parentRefs[0].name=gaia-gateway",
            "--set", "httpRoute.rules[0].matches[0].path.type=PathPrefix",
            "--set-string", "httpRoute.rules[0].matches[0].path.value=/",
        ],
    },
];

for (const profile of profiles) {
    const manifest = run(helm, ["template", `gaia-${slug(profile.name)}`, chart, ...profile.helmArgs]);
    validate(profile.name, manifest, profile.allowMissingSchemas);
}

validateFile("filesystem PVC", "charts/gaia-backend/examples/filesystem-pvc.yaml");

validateFile("runtime ConfigMap", "charts/gaia-backend/examples/runtime-config.yaml");

validateFile("Argo CD Application", "charts/gaia-backend/examples/argocd-application.yaml", true);

validateFile("External Secrets auth split", "charts/gaia-backend/examples/external-secrets-auth.yaml", true);

console.log("Kubeconform validation passed for all GAIA Helm and deployment examples.");

function validateFile(name: string, file: string, allowMissingSchemas = false) {
    validate(name, readFileSync(file, "utf8"), allowMissingSchemas);
}

function validate(name: string, manifest: string, allowMissingSchemas = false) {
    const args = ["-strict", "-summary"];
    if (kubernetesVersion)
        args.push("-kubernetes-version", kubernetesVersion);
    if (allowMissingSchemas)
        args.push("-ignore-missing-schemas");
    const output = run(kubeconform, args, manifest).trim();
    console.log(`[kubeconform] ${name}: ${output}`);
}

function run(executable: string, args: string[], input?: string) {
    const result = spawnSync(executable, args, {
        cwd: process.cwd(),
        encoding: "utf8",
        input,
    });
    if (result.error)
        throw result.error;
    if (result.status !== 0) {
        throw new Error(`${executable} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
    }
    return result.stdout;
}

function slug(value: string) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
