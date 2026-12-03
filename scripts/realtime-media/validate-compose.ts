import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { resolveExecutable } from "../lib/resolve-executable.ts";

interface Topology {
    name: string;
    files: string[];
}

interface ComposeService {
    image?: string;
    ports?: Array<{
        target: number;
        published?: string | number;
        protocol?: string;
    }>;
    network_mode?: string;
    command?: string | string[];
    depends_on?: Record<string, unknown>;
    environment?: Record<string, string>;
    networks?: Record<string, unknown>;
    volumes?: Array<{
        target: string;
    }>;
}

interface ComposeConfiguration {
    services?: Record<string, ComposeService>;
    networks?: Record<string, {
        driver?: string;
    }>;
}

const dockerExecutable = resolveExecutable("DOCKER_EXECUTABLE", "docker");
const composeVersion = execFileSync(dockerExecutable, ["compose", "version", "--short"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
}).trim();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const envFile = process.env.GAIA_REALTIME_MEDIA_ENV_FILE ?? path.join(root, "out/realtime-media/.env");
const mediaRepositories = {
    livekit: "livekit/livekit-server",
    "livekit-ingress": "livekit/ingress",
    "livekit-egress": "livekit/egress",
    "realtime-media-seaweedfs": "chrislusf/seaweedfs",
};
const topologies = [
    { name: "default", files: ["docker-compose.yml"] },
    { name: "bridge", files: ["docker-compose.yml", "scripts/realtime-media/docker-compose.bridge.yml"] },
    { name: "windows-host-udp", files: ["docker-compose.yml", "scripts/realtime-media/docker-compose.windows-host-udp.yml"] },
];

for (const provider of ["s3", "azure"]) {
    for (const topology of topologies)
        validateTopology(provider, topology);
}

console.log(`Realtime-media Compose topology validation passed (Compose ${composeVersion}; bridge !reset support verified).`);

function validateTopology(provider: string, topology: Topology) {
    const environment = provider === "s3" ? {
        ...process.env,
        REALTIME_MEDIA_TEMP_STORAGE_PROVIDER: "s3",
        REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT: "https://host.docker.internal:8333",
        REALTIME_MEDIA_TEMP_STORAGE_ACCESS_KEY: "acceptance-access",
        REALTIME_MEDIA_TEMP_STORAGE_SECRET_KEY: "acceptance-secret",
        REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME: "",
        REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY: "",
        REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE: "true",
        REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH: "/etc/livekit/certs/ca.crt",
        REALTIME_MEDIA_CA_CONTAINER_PATH: "/etc/livekit/certs/ca.crt",
        REALTIME_MEDIA_EGRESS_CA_CONTAINER_PATH: "/etc/livekit-certs/ca.crt",
    } : {
        ...process.env,
        REALTIME_MEDIA_TEMP_STORAGE_PROVIDER: "azure",
        REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT: "",
        REALTIME_MEDIA_TEMP_STORAGE_ACCESS_KEY: "",
        REALTIME_MEDIA_TEMP_STORAGE_SECRET_KEY: "",
        REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME: "acceptance-account",
        REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY: "acceptance-key",
        REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE: "false",
        REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH: "",
        REALTIME_MEDIA_CA_CONTAINER_PATH: "",
        REALTIME_MEDIA_EGRESS_CA_CONTAINER_PATH: "",
    };
    const args = ["compose", "--env-file", envFile];
    for (const file of topology.files)
        args.push("-f", path.join(root, file));
    // Validate explicit topology settings without loading unrelated service env files.
    args.push("--profile", "realtime-media", "config", "--no-env-resolution", "--format", "json");
    const rendered = renderTopology(args, environment, topology);
    const services = rendered.services ?? {};
    const serviceNames = Object.keys(services);

    for (const [name, repository] of Object.entries(mediaRepositories)) {
        const image = requiredService(services, name, topology, provider).image;
        assert(image?.startsWith(`${repository}:`) && /:[^:@\s]+@sha256:[a-f0-9]{64}$/.test(image),
            `${topology.name}/${provider} ${name} must use a tagged, SHA-256-pinned ${repository} image`);
    }

    validateMediaNetwork(services, topology, provider);
    if (topology.name !== "default")
        assert(rendered.networks?.["realtime-media"]?.driver === "bridge", `${topology.name}/${provider} is missing its dedicated media bridge`);
    assert(!serviceNames.some(name => name.toLowerCase().includes("minio")), `${topology.name}/${provider} still renders MinIO`);
    const seaweed = requiredService(services, "realtime-media-seaweedfs", topology, provider);
    const ports = seaweed.ports ?? [];
    assert(seaweed.network_mode === "bridge", `${topology.name}/${provider} exposes auxiliary SeaweedFS listeners through host networking`);
    const expectedPorts = ports.length === 1 && ports[0].target === 8333 && String(ports[0].published) === "8333";
    assert(expectedPorts, `${topology.name}/${provider} exposes unexpected SeaweedFS ports`);
    const command = Array.isArray(seaweed.command) ? seaweed.command.join(" ") : String(seaweed.command ?? "");
    for (const expected of ["mini", "-master.telemetry=false", "-admin.ui=false", "-webdav=false", "-s3.port=0", "-s3.port.https=8333"]) {
        assert(command.includes(expected), `${topology.name}/${provider} is missing SeaweedFS option ${expected}`);
    }
    const egress = requiredService(services, "livekit-egress", topology, provider);
    const backend = requiredService(services, "backend", topology, provider);
    assert(!Object.keys(egress.depends_on ?? {}).includes("realtime-media-seaweedfs"), `${topology.name}/${provider} makes Egress depend on local storage`);
    if (provider === "s3") {
        assert(backend.environment?.REALTIME_MEDIA_TEMP_STORAGE_PROVIDER === "s3", `${topology.name} did not render S3 staging`);
        assert(backend.environment?.REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE === "true", `${topology.name} did not enable path-style S3`);
        assert(backend.environment?.REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH === "/etc/livekit/certs/ca.crt", `${topology.name} backend CA path does not match its mount`);
        assert(hasMount(backend, "/etc/livekit/certs"), `${topology.name} backend CA mount is missing`);
        assert(egress.environment?.SSL_CERT_FILE === "/etc/livekit-certs/ca.crt", `${topology.name} Egress CA path does not match its mount`);
        assert(hasMount(egress, "/etc/livekit-certs"), `${topology.name} Egress CA mount is missing`);
    }
    else {
        assert(backend.environment?.REALTIME_MEDIA_TEMP_STORAGE_PROVIDER === "azure", `${topology.name} did not render Azure staging`);
        assert(!backend.environment?.REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT, `${topology.name} rendered a custom Azure endpoint`);
        assert(!backend.environment?.REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH, `${topology.name} rendered an Azure custom CA`);
        assert(!egress.environment?.SSL_CERT_FILE, `${topology.name} rendered an Azure Egress custom CA`);
    }
}

function renderTopology(args: string[], environment: NodeJS.ProcessEnv, topology: Topology): ComposeConfiguration {
    try {
        return JSON.parse(execFileSync(dockerExecutable, args, {
            cwd: root,
            encoding: "utf8",
            env: environment,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
            timeout: 10000,
        }));
    }
    catch (error) {
        if (topology.name !== "default") {
            throw new Error(`Cannot render the ${topology.name} media bridge with Compose ${composeVersion}. These overrides require !reset support. Upgrade Docker Compose if that tag is unsupported, then rerun scripts/realtime-media/validate-compose.ts before starting services.`, { cause: error });
        }
        throw error;
    }
}

function validateMediaNetwork(services: Record<string, ComposeService>, topology: Topology, provider: string) {
    const livekit = requiredService(services, "livekit", topology, provider);
    const ingress = requiredService(services, "livekit-ingress", topology, provider);
    const bridge = topology.name !== "default";
    for (const name of ["realtime-media-redis", "livekit", "livekit-egress"])
        validateServiceNetwork(requiredService(services, name, topology, provider), bridge, topology, provider, name);
    validateServiceNetwork(ingress, topology.name === "bridge", topology, provider, "livekit-ingress");
    if (!bridge)
        return;
    for (const [port, protocol] of [[7880, "tcp"], [7881, "tcp"], [7882, "udp"], [3478, "udp"]]) {
        assert((livekit.ports ?? []).some(value => value.target === port && String(value.published) === String(port) && value.protocol === protocol), `${topology.name}/${provider} is missing SFU ${port}/${protocol}`);
    }
    for (let port = 30000; port <= 30010; port++) {
        assert((livekit.ports ?? []).some(value => value.target === port && String(value.published) === String(port) && value.protocol === "udp"), `${topology.name}/${provider} is missing TURN relay ${port}/udp`);
    }
}

function validateServiceNetwork(service: ComposeService, bridge: boolean, topology: Topology, provider: string, name: string) {
    if (bridge) {
        assert(!service.network_mode && Object.hasOwn(service.networks ?? {}, "realtime-media"), `${topology.name}/${provider} ${name} is missing service DNS on the media bridge`);
    }
    else {
        assert(service.network_mode === "host", `${topology.name}/${provider} ${name} changed host networking`);
    }
}

function requiredService(services: Record<string, ComposeService>, name: string, topology: Topology, provider: string) {
    const service = services[name];
    assert(service, `${topology.name}/${provider} is missing ${name}`);
    return service;
}

function hasMount(service: ComposeService, target: string) {
    return (service.volumes ?? []).some(volume => volume.target === target);
}

function assert(condition: unknown, message: string): asserts condition {
    if (!condition)
        throw new Error(message);
}
