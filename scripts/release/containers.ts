import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    collectImages, readImageReceipts, releaseFromEnvironment, releaseImages, repository, type Image, type ImageReceipt, type ImageRelease,
} from '../ci-images.ts';

const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const candidateVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-beta\.(0|[1-9]\d*)$/;
const canonicalRepository = 'gaia-framework/gaia-framework';

interface PublicationContext {
    repository: string;
    fork: boolean;
    private: boolean;
    enabled: string;
    event: string;
    ref: string;
    kind: string;
}

export function publicationEnabled(context: PublicationContext): boolean {
    if (context.repository !== canonicalRepository || context.fork || context.enabled !== 'true') return false;
    const stableOnMain = context.kind === 'stable' && context.ref === 'refs/heads/main';
    if (context.event === 'workflow_dispatch') return stableOnMain;
    if (context.private) return false;
    if (context.event === 'pull_request') return stableOnMain;
    return context.event === 'push' && context.kind === 'beta' && /^refs\/heads\/(release|hotfix)\//.test(context.ref);
}

interface ImageLabels {
    version: string | undefined;
    revision: string | undefined;
}

interface RuntimeEvidence {
    architecture: Architecture;
    runtime: string;
    reference: string;
    engine: string;
    base: string;
}

interface WorkspaceManifest {
    name: string;
    version: string;
    private?: boolean;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
}

export interface Registry {
    digest(reference: string): string | undefined;
    labels(reference: string, bothPlatforms?: boolean): ImageLabels;
    copy(source: string, target: string): void;
}

type Skopeo = (args: string[]) => Buffer;

export function skopeoRegistry(run: Skopeo): Registry {
    return {
        digest(reference) {
            try {
                const manifest = run(['inspect', '--raw', `docker://${reference}`]);
                return 'sha256:' + createHash('sha256').update(manifest).digest('hex');
            } catch (error) {
                const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
                if (/manifest unknown|name unknown|MANIFEST_UNKNOWN|NAME_UNKNOWN|reading manifest .*: 404\b/i.test(stderr)) {
                    return undefined;
                }
                throw error;
            }
        },
        labels(reference, bothPlatforms = false) {
            const configs = (bothPlatforms ? architectures : ['amd64']).map(arch => {
                const config = JSON.parse(run(['inspect', '--override-arch', arch, '--config', `docker://${reference}`]).toString());
                assert.equal(config.os, 'linux');
                assert.equal(config.architecture, arch);
                return {
                    version: config.config?.Labels?.['org.opencontainers.image.version'],
                    revision: config.config?.Labels?.['org.opencontainers.image.revision'],
                };
            });
            if (bothPlatforms) assert.deepEqual(configs[0], configs[1], `Platform labels differ on ${reference}`);
            return configs[0];
        },
        copy(source, target) {
            run(['copy', '--all', '--preserve-digests', `docker://${source}`, `docker://${target}`]);
        },
    };
}

function compareVersions(left: string, right: string): number {
    const parts = left.split('.').map(BigInt);
    const other = right.split('.').map(BigInt);
    for (const [index, part] of parts.entries()) {
        if (part > other[index]) return 1;
        if (part < other[index]) return -1;
    }
    return 0;
}

interface ReleaseImage {
    name: Image;
    digest: string;
    primary: string;
    mirror: string;
}

interface TagAssignment {
    source: string;
    target: string;
    digest: string;
}

function tagAssignments(images: ReleaseImage[], tags: string[]): TagAssignment[] {
    return images.flatMap(image => [image.primary, image.mirror].flatMap(repo => tags.map(tag => ({
        source: `${image.primary}@${image.digest}`,
        target: `${repo}:${tag}`,
        digest: image.digest,
    }))));
}

function verifySources(release: ImageRelease, images: ReleaseImage[], registry: Registry): void {
    for (const image of images) {
        const source = `${image.primary}@${image.digest}`;
        assert.equal(registry.digest(source), image.digest, `Missing or incorrect source digest for ${image.name}`);
        assert.deepEqual(registry.labels(source, true), { revision: release.revision, version: release.version }, source);
    }
}

function missingImmutableTags(assignments: TagAssignment[], registry: Registry): TagAssignment[] {
    return assignments.filter(({ target, digest }) => {
        const current = registry.digest(target);
        assert(current === undefined || current === digest, `Conflicting immutable tag ${target}`);
        return current === undefined;
    });
}

function planLatestAssignments(assignments: TagAssignment[], releaseVersion: string, registry: Registry) {
    const updates: TagAssignment[] = [];
    let newerReleaseExists = false;
    for (const assignment of assignments) {
        const { target, digest } = assignment;
        const current = registry.digest(target);
        if (current === digest) continue;
        if (current !== undefined) {
            const repo = target.slice(0, -':latest'.length);
            const { version } = registry.labels(`${repo}@${current}`);
            assert(version && stableVersion.test(version), `Unverifiable stable version for ${target}`);
            const comparison = compareVersions(version, releaseVersion);
            assert(comparison !== 0, `Conflicting digest for ${target} at version ${version}`);
            if (comparison > 0) newerReleaseExists = true;
        }
        updates.push(assignment);
    }
    return { updates, newerReleaseExists };
}

function applyTags(assignments: TagAssignment[], updates: TagAssignment[], registry: Registry): void {
    for (const { source, target } of updates) registry.copy(source, target);
    for (const { target, digest } of assignments) {
        assert.equal(registry.digest(target), digest, `Digest verification failed for ${target}`);
    }
}

export function publishContainers(release: ImageRelease, receipts: ImageReceipt[], mirror: string, registry: Registry) {
    const stable = release.channel === 'latest' && stableVersion.test(release.version);
    assert(stable || (release.channel === 'beta' && candidateVersion.test(release.version)), 'Invalid container release version or channel');
    assert(release.publish && release.includeRuntimes, 'Expected a complete container release');
    assert.match(mirror, /^[a-zA-Z0-9.-]+(?::\d+)?\/[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
    const digests = collectImages(release, receipts);
    const images: ReleaseImage[] = (Object.keys(releaseImages) as Image[]).map(name => ({
        name,
        digest: digests[name],
        primary: repository(release, name),
        mirror: `${mirror}/${releaseImages[name].repository}`,
    }));

    // Plan all changes across both registries before assigning any tags.
    verifySources(release, images, registry);
    const immutable = tagAssignments(images, [release.version, release.revision]);
    const missing = missingImmutableTags(immutable, registry);
    const aliases = stable ? tagAssignments(images, ['latest']) : [];
    const { updates, newerReleaseExists } = planLatestAssignments(aliases, release.version, registry);

    applyTags(immutable, missing, registry);
    const latest = stable && !newerReleaseExists;
    if (latest) applyTags(aliases, updates, registry);
    return { version: release.version, revision: release.revision, channel: release.channel, source: release.source, latest, images };
}

export function workspaceInventory() {
    const manifests: WorkspaceManifest[] = ['apps', 'packages'].flatMap(root => readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && existsSync(`${root}/${entry.name}/package.json`))
        .map(entry => JSON.parse(readFileSync(`${root}/${entry.name}/package.json`, 'utf8')) as WorkspaceManifest));
    const byName = new Map(manifests.map(manifest => [manifest.name, manifest]));
    const roots: Partial<Record<Image, string>> = {
        backend: 'backend', 'voice-media': 'backend', frontend: 'frontend', 'admin-frontend': 'admin-frontend',
        'code-frontend': 'code-frontend',
        workspace: 'workspace-executor', 'workspace-gui': 'workspace-executor',
    };
    const versions = (items: WorkspaceManifest[]) => Object.fromEntries(items
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map(manifest => [manifest.name, manifest.version]));
    const collect = (root: string) => {
        const pending = [`@gaia-framework/${root}`];
        const seen = new Map<string, WorkspaceManifest>();
        assert(byName.has(pending[0]), `Missing workspace ${pending[0]}`);
        while (pending.length) {
            const name = pending.pop()!;
            const manifest = byName.get(name);
            if (!manifest || seen.has(name)) continue;
            seen.set(name, manifest);
            for (const dependencies of [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
                for (const [dependency, range] of Object.entries(dependencies ?? {})) {
                    if (range.startsWith('workspace:')) pending.push(dependency);
                }
            }
        }
        return versions([...seen.values()]);
    };
    return {
        yarnLockSha256: createHash('sha256').update(readFileSync('yarn.lock')).digest('hex'),
        publicWorkspaceVersions: versions(manifests.filter(manifest => !manifest.private)),
        imageWorkspaceInputs: Object.fromEntries(Object.entries(roots).map(([image, root]) => [image, collect(root)])),
    };
}

const architectures = ['amd64', 'arm64'] as const;
type Architecture = typeof architectures[number];

interface Descriptor {
    platform?: { os: string; architecture: string };
    annotations?: Record<string, string>;
}

export function stageIndex(repo: string, sources: string[], docker: (args: string[]) => Buffer): string {
    const create = ['buildx', 'imagetools', 'create'];
    // Buildx prints the exact index bytes followed by one newline. Address
    // the index by its content digest so staging never creates a public tag.
    const raw = docker([...create, '--dry-run', ...sources]).toString().replace(/\n$/, '');
    const { manifests }: { manifests: Descriptor[] } = JSON.parse(raw);
    const platforms = manifests
        .filter(item => item.annotations?.['vnd.docker.reference.type'] !== 'attestation-manifest')
        .map(item => `${item.platform?.os}/${item.platform?.architecture}`);
    assert.deepEqual(platforms, architectures.map(arch => `linux/${arch}`), `Invalid platform set for ${repo}`);

    const digest = 'sha256:' + createHash('sha256').update(raw).digest('hex');
    docker([...create, '--tag', `${repo}@${digest}`, ...sources]);
    return digest;
}

export function assembleRelease(
    release: ImageRelease, receipts: ImageReceipt[], evidence: RuntimeEvidence[],
    stage: (repo: string, sources: string[]) => string,
) {
    const builds = architectures.map(architecture => {
        const selected = receipts.filter(item => item.release.architecture === architecture);
        const digests = collectImages({ ...release, architecture }, selected);
        return { architecture, digests };
    });

    const tests = Object.entries(releaseImages).flatMap(([key, definition]) => {
        if (!('runtime' in definition)) return [];
        const name = key as Image;
        const results = builds.map(({ architecture, digests }) => {
            const reference = `${repository(release, name)}@${digests[name]}`;
            const tested = evidence.find(entry => entry.runtime === definition.runtime &&
                entry.architecture === architecture && entry.reference === reference);
            assert(tested?.engine && /@sha256:[a-f0-9]{64}$/.test(tested.base),
                `Missing ${architecture} runtime test evidence for ${reference}`);
            return tested;
        });
        return [{ name, results }];
    });

    const digests: ImageReceipt['digests'] = {};
    for (const name of Object.keys(releaseImages) as Image[]) {
        const repo = repository(release, name);
        const sources = builds.map(build => `${repo}@${build.digests[name]}`);
        digests[name] = stage(repo, sources);
    }

    // Keep the existing runtime inventory keyed by the published reference.
    const runtimes = tests.map(({ name, results }) => ({
        runtime: results[0].runtime, engine: results[0].engine, base: results[0].base,
        reference: `${repository(release, name)}@${digests[name]}`, platforms: results,
    }));
    return { receipt: { release, digests }, runtimes };
}

function main() {
    const [directory, output] = process.argv.slice(2);
    assert(directory && output, 'Expected receipt directory and release manifest output');
    assert(publicationEnabled({
        repository: process.env.GITHUB_REPOSITORY ?? '', fork: process.env.REPOSITORY_FORK !== 'false',
        private: process.env.REPOSITORY_PRIVATE !== 'false', enabled: process.env.PUBLISH_CONTAINERS ?? '',
        event: process.env.GITHUB_EVENT_NAME ?? '', ref: process.env.GITHUB_REF ?? '', kind: process.env.RELEASE_KIND ?? '',
    }), 'Container publication is disabled for this repository or event');
    const release = releaseFromEnvironment();
    assert(release.registry === 'ghcr.io' && release.namespace === 'gaia-framework');
    const filenames = readdirSync(directory);
    const receipts = readImageReceipts(directory);
    const evidence = filenames.filter(name => name.endsWith('.runtime.json'))
        .map(name => JSON.parse(readFileSync(resolve(directory, name), 'utf8')) as RuntimeEvidence);
    const { receipt, runtimes } = assembleRelease(release, receipts, evidence, (repo, sources) =>
        stageIndex(repo, sources, args => execFileSync('/usr/bin/docker', args, { stdio: ['ignore', 'pipe', 'pipe'] })));
    const inventory = workspaceInventory();
    const registry = skopeoRegistry(args => execFileSync('/usr/bin/skopeo', args, {
        stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
    }));
    const { latest, ...publication } = publishContainers(release, [receipt], 'docker.io/gaiaframework', registry);
    writeFileSync(output, JSON.stringify({ ...publication, inventory, runtimes }, null, 2) + '\n');
    console.log(latest ? 'Published and verified latest in both registries.' : 'Verified immutable release tags in both registries.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
