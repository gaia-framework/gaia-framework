import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractImageRevisions } from './extract-image-revisions.ts';

export const images = {
    base: { group: 'backend', repository: 'base', file: 'docker/Dockerfile.base' },
    backend: { group: 'backend', repository: 'backend', file: 'apps/backend/Dockerfile' },
    'voice-media': { group: 'backend', repository: 'voice-media', file: 'apps/backend/Dockerfile' },
    frontend: { group: 'frontend', repository: 'frontend', file: 'apps/frontend/Dockerfile' },
    'code-frontend': { group: 'code-frontend', repository: 'code-frontend', file: 'apps/code-frontend/Dockerfile' },
    'admin-frontend': { group: 'admin-frontend', repository: 'admin-frontend', file: 'apps/admin-frontend/Dockerfile' },
    workspace: { group: 'workspace', repository: 'gaia-workspace-executor', file: 'apps/workspace-executor/docker/Dockerfile' },
    'workspace-gui': { group: 'workspace-gui', repository: 'gaia-workspace-executor-gui', file: 'apps/workspace-executor/docker/gui/Dockerfile' },
} as const;

export const releaseImages = {
    ...images,
    'node-runtime': { group: 'node-runtime', repository: 'node-runtime', file: 'runtimes/node/Dockerfile', runtime: 'node' },
    'python-runtime': { group: 'python-runtime', repository: 'python-runtime', file: 'runtimes/python/Dockerfile', runtime: 'python' },
    'ubuntu-runtime': { group: 'ubuntu-runtime', repository: 'ubuntu-runtime', file: 'runtimes/ubuntu/Dockerfile', runtime: 'ubuntu' },
    'jupyter-runtime': { group: 'jupyter-runtime', repository: 'jupyter-runtime', file: 'runtimes/jupyter/Dockerfile', runtime: 'jupyter' },
    'dotnet-runtime': { group: 'dotnet-runtime', repository: 'dotnet-runtime', file: 'runtimes/dotnet/Dockerfile', runtime: 'dotnet' },
} as const;

export type Image = keyof typeof releaseImages;
export interface ImageRelease {
    registry: string;
    architecture?: string;
    namespace?: string;
    includeRuntimes?: boolean;
    revision: string;
    version: string;
    channel: string;
    source: string;
    publish: boolean;
    run: string;
    attempt: string;
}

export interface ImageReceipt {
    release: ImageRelease;
    digests: Partial<Record<Image, string>>;
}

function imageNames(release: ImageRelease, group?: string): Image[] {
    const names = (Object.keys(release.includeRuntimes ? releaseImages : images) as Image[])
        .filter(name => !group || releaseImages[name].group === group);
    assert(names.length > 0, `Unknown image group: ${group}`);
    return names;
}

function validateRelease(release: ImageRelease): void {
    if (release.architecture !== undefined) assert.match(release.architecture, /^(amd64|arm64)$/);
    if (release.publish) {
        assert.match(release.registry, /^[a-zA-Z0-9.-]+(?::\d+)?$/);
        if (release.namespace !== undefined) assert.match(release.namespace, /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
    }
    assert.match(release.revision, /^[a-f0-9]{40}$/);
    assert.match(release.version, /^\w[\w.-]{0,127}$/);
    assert.match(release.channel, /^\w[\w.-]{0,127}$/);
    assert.match(release.run, /^\d+$/);
    assert.match(release.attempt, /^\d+$/);
}

export function repository(release: ImageRelease, name: Image): string {
    return `${release.registry}/${release.namespace ?? 'gaiaframework'}/${releaseImages[name].repository}`;
}

export function bakePlan(group: string, release: ImageRelease, sourcemap = '') {
    validateRelease(release);
    const names = imageNames(release, group);
    const target = Object.fromEntries(names.map(name => {
        // Publish builds still compile from source and can refresh the shared builder cache.
        // Routine validation restores any existing cache without exporting it again.
        const mode = ['backend', 'frontend', 'code-frontend', 'admin-frontend'].includes(name) ? 'max' : 'min';
        const architecture = release.architecture ?? 'amd64';
        const cache = `type=gha,version=2,scope=gaia-image-v1-${name}-${architecture}`;
        const usesBackendBuild = !release.publish && (name === 'backend' || name === 'voice-media');
        const contexts = {
            ...(name === 'backend' ? { 'gaia-ci-base': 'target:base' } : {}),
            ...(usesBackendBuild ? { 'backend-build-output': './out/ci-backend-build' } : {}),
        };
        const image = releaseImages[name];
        return [name, {
            context: 'runtime' in image ? `runtimes/${image.runtime}` : '.',
            dockerfile: 'runtime' in image ? 'Dockerfile' : image.file,
            platforms: [`linux/${architecture}`],
            labels: {
                'org.opencontainers.image.version': release.version,
                'org.opencontainers.image.revision': release.revision,
                'org.opencontainers.image.source': release.source,
            },
            'cache-from': [cache],
            'cache-to': name === 'backend' && !release.publish ? [] : [`${cache},mode=${mode},timeout=3m,ignore-error=true`],
            ...(Object.keys(contexts).length ? { contexts } : {}),
            // No consumer-visible tag is published by a parallel build. Feature
            // branches export locally inside BuildKit and never push images.
            output: [release.publish
                ? `type=image,name=${repository(release, name)},push-by-digest=true,name-canonical=true,push=true`
                : `type=image,name=gaia-ci/${name},push=false`],
            ...(name === 'backend' ? {
                args: { BASE_IMAGE: 'gaia-ci-base' },
            } : {}),
            ...(name === 'voice-media' ? { target: 'voice-media' } : {}),
            ...(['frontend', 'admin-frontend'].includes(name) ? { args: { GENERATE_SOURCEMAP: sourcemap } } : {}),
        }];
    }));
    return { group: { default: { targets: names } }, target };
}

export function imageReceipt(group: string, release: ImageRelease, metadata: Record<string, Record<string, unknown>>): ImageReceipt {
    validateRelease(release);
    const digests: Partial<Record<Image, string>> = {};
    for (const name of imageNames(release, group)) {
        const digest = metadata[name]?.['containerimage.digest'];
        assert.equal(typeof digest, 'string', `Missing image digest: ${name}`);
        assert.match(digest as string, /^sha256:[a-f0-9]{64}$/, `Invalid image digest: ${name}`);
        digests[name] = digest as string;
    }
    return { release, digests };
}

export function collectImages(release: ImageRelease, receipts: ImageReceipt[]): Record<Image, string> {
    validateRelease(release);
    const expectedImages = new Set(imageNames(release));
    const collected: Partial<Record<Image, string>> = {};
    const attempts = new Map<string, number>();
    const seen = new Set<string>();
    for (const receipt of receipts) {
        validateRelease(receipt.release);
        assert.deepEqual({ ...receipt.release, attempt: release.attempt }, release, 'Receipt belongs to a different run or release');
        const attempt = Number(receipt.release.attempt);
        assert(attempt >= 1 && attempt <= Number(release.attempt), 'Receipt has an invalid or future attempt');
        for (const [name, digest] of Object.entries(receipt.digests)) {
            assert(expectedImages.has(name as Image), `Unexpected image: ${name}`);
            const identity = `${name}:${attempt}`;
            assert(!seen.has(identity), `Duplicate image: ${identity}`);
            seen.add(identity);
            assert.match(digest!, /^sha256:[a-f0-9]{64}$/);
            // GitHub's "rerun failed jobs" preserves successful jobs from an
            // earlier attempt of this exact run/SHA. Prefer a newer success.
            if (attempt > (attempts.get(name) ?? 0)) {
                collected[name as Image] = digest;
                attempts.set(name, attempt);
            }
        }
    }
    assert.deepEqual(new Set(Object.keys(collected)), expectedImages, 'Incomplete image set');
    return collected as Record<Image, string>;
}

export function readImageReceipts(directory: string): ImageReceipt[] {
    return readdirSync(directory).filter(name => name.endsWith('.json') && !name.endsWith('.runtime.json'))
        .map(name => JSON.parse(readFileSync(join(directory, name), 'utf8')) as ImageReceipt);
}

export type DockerCommand = (args: string[]) => string;

function verifyRevision(metadata: string, revision: string): void {
    assert.deepEqual(extractImageRevisions(JSON.parse(metadata)), [revision], 'Image revision is missing or differs');
}

export function promoteImages(release: ImageRelease, receipts: ImageReceipt[], docker: DockerCommand): void {
    assert(release.publish, 'Validation-only branches cannot promote images');
    const digests = collectImages(release, receipts);
    const names = Object.keys(images) as Image[];
    // Preflight EVERY candidate and semantic tag before writing ANY tags.
    for (const name of names) {
        const repo = repository(release, name);
        verifyRevision(docker(['buildx', 'imagetools', 'inspect', `${repo}@${digests[name]}`, '--format', '{{json .Image}}']), release.revision);
        let existing: string;
        try {
            existing = docker(['buildx', 'imagetools', 'inspect', `${repo}:${release.version}`, '--format', '{{json .Image}}']);
        } catch (error) {
            const stderr = (error as { stderr?: Buffer | string }).stderr?.toString() ?? '';
            if (/manifest unknown|not found|no such manifest/i.test(stderr)) continue;
            throw error;
        }
        verifyRevision(existing, release.revision);
    }

    for (const name of names) {
        const repo = repository(release, name);
        docker(['buildx', 'imagetools', 'create', '--prefer-index=false',
            '--tag', `${repo}:${release.version}`, '--tag', `${repo}:${release.revision}`,
            '--tag', `${repo}:${release.channel}`, `${repo}@${digests[name]}`]);
    }
}

export function releaseFromEnvironment(): ImageRelease {
    assert(['true', 'false'].includes(process.env.PUBLISH_IMAGES ?? ''), 'Missing publish policy');
    return {
        ...(process.env.IMAGE_ARCH ? { architecture: process.env.IMAGE_ARCH } : {}),
        registry: process.env.REGISTRY ?? '',
        ...(process.env.IMAGE_NAMESPACE ? { namespace: process.env.IMAGE_NAMESPACE } : {}),
        ...(process.env.INCLUDE_RUNTIME_IMAGES === 'true' ? { includeRuntimes: true } : {}),
        revision: process.env.IMAGE_REVISION ?? process.env.GITHUB_SHA!, version: process.env.IMAGE_VERSION!,
        channel: process.env.IMAGE_CHANNEL!, source: `https://github.com/${process.env.GITHUB_REPOSITORY}`,
        publish: process.env.PUBLISH_IMAGES === 'true', run: process.env.GITHUB_RUN_ID!, attempt: process.env.GITHUB_RUN_ATTEMPT!,
    };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const [command, groupOrDirectory, destination] = process.argv.slice(2);
    const release = releaseFromEnvironment();
    if (command === 'plan') {
        writeFileSync(destination, JSON.stringify(bakePlan(groupOrDirectory, release, process.env.GENERATE_SOURCEMAP), null, 2));
    } else if (command === 'record') {
        writeFileSync(destination, JSON.stringify(imageReceipt(groupOrDirectory, release, JSON.parse(process.env.BAKE_METADATA!)), null, 2));
    } else if (command === 'references') {
        const digests = collectImages(release, readImageReceipts(groupOrDirectory));
        const references = Object.fromEntries(imageNames(release).map(name => [name, `${repository(release, name)}@${digests[name]}`]));
        writeFileSync(destination, JSON.stringify(references));
    } else if (command === 'publish') {
        const receipts = readImageReceipts(groupOrDirectory).filter(item => item.release.architecture === release.architecture);
        collectImages(release, receipts);
        if (release.publish) {
            // Publication runs on GitHub's Ubuntu image. Do not search PATH for
            // the registry-writing executable after repository build steps.
            promoteImages(release, receipts, args => execFileSync('/usr/bin/docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
        }
        console.log(release.publish ? 'Published all platform images.' : 'Validated all platform images. Publication disabled by release policy.');
    } else {
        throw new Error('Expected plan <group> <file>, record <group> <file>, references <receipt-directory> <file>, or publish <receipt-directory>');
    }
}
