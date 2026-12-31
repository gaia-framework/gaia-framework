import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bakePlan, imageReceipt, releaseImages, repository, type Image, type ImageRelease } from '../ci-images.ts';
import { assembleRelease, publicationEnabled, publishContainers, skopeoRegistry, stageIndex, workspaceInventory, type Registry } from './containers.ts';

const groups = [...new Set(Object.values(releaseImages).map(image => image.group))];
const names = Object.keys(releaseImages) as Image[];
const beta: ImageRelease = {
    registry: 'primary-registry:5000', namespace: 'gaia-framework', includeRuntimes: true, publish: true,
    revision: 'a'.repeat(40), version: '1.2.0-beta.3', channel: 'beta', run: '1', attempt: '1',
    source: 'https://github.com/gaia-framework/gaia-framework',
};
const stable = { ...beta, revision: 'b'.repeat(40), version: '1.2.0', channel: 'latest' };
const mirror = 'mirror-registry:5000/gaiaframework';
const digestFor = (character: string) => `sha256:${character.repeat(64)}`;
const receipts = (release: ImageRelease, digest: string) => groups.map(group => imageReceipt(group, release,
    Object.fromEntries(names.map(name => [name, { 'containerimage.digest': digest }]))));

function memoryRegistry() {
    const tags = new Map<string, string>();
    const labels = new Map<string, { version: string; revision: string }>();
    const writes: string[] = [];
    const registry: Registry = {
        digest: ref => tags.get(ref),
        labels(ref) {
            const config = labels.get(tags.get(ref)!);
            assert(config, ref);
            return config;
        },
        copy(source, target) {
            assert(tags.has(source), source);
            tags.set(target, tags.get(source)!);
            tags.set(target.split(':').slice(0, -1).join(':') + '@' + tags.get(source)!, tags.get(source)!);
            writes.push(target);
        },
    };
    const stage = (release: ImageRelease, digest: string) => {
        labels.set(digest, { version: release.version, revision: release.revision });
        for (const name of names) tags.set(`${repository(release, name)}@${digest}`, digest);
    };
    return { registry, stage, writes, tags };
}

test('only an explicit stable dispatch from canonical main can publish private repository images', () => {
    const manual = {
        repository: 'gaia-framework/gaia-framework', fork: false, private: true, enabled: 'true',
        event: 'workflow_dispatch', kind: 'stable', ref: 'refs/heads/main',
    };
    assert(publicationEnabled(manual));
    for (const invalid of [
        { repository: 'other/gaia-framework' }, { fork: true }, { enabled: '' }, { enabled: 'false' },
        { ref: 'refs/heads/develop' }, { ref: 'refs/tags/v1.0.0' }, { kind: 'beta' },
        { event: 'push' }, { event: 'pull_request' }, { event: 'pull_request_target' },
    ]) assert.equal(publicationEnabled({ ...manual, ...invalid }), false);

    const publicRelease = { ...manual, private: false };
    assert(publicationEnabled({ ...publicRelease, event: 'pull_request' }));
    assert(publicationEnabled({ ...publicRelease, event: 'push', kind: 'beta', ref: 'refs/heads/release/1.0.0' }));
    assert(publicationEnabled({ ...publicRelease, event: 'push', kind: 'beta', ref: 'refs/heads/hotfix/1.0.1' }));
    assert(!publicationEnabled({ ...publicRelease, event: 'push' }));
    assert(!publicationEnabled({ ...publicRelease, event: 'pull_request', ref: 'refs/pull/1/merge' }));
    assert(!publicationEnabled({ ...publicRelease, event: 'push', kind: 'beta', ref: 'refs/heads/develop' }));
});

test('release entry points protect registry credentials and dispatch only the stable container path', () => {
    const workflows = (file: string) => readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');
    assert.match(workflows('package-versions.yml'), /!github\.event\.repository\.private && vars\.PUBLISH_CONTAINERS == 'true'/);
    for (const file of ['release.yml', 'container-release.yml']) {
        const workflow = workflows(file);
        assert.match(workflow, /github\.repository == 'gaia-framework\/gaia-framework' &&\s*!github\.event\.repository\.fork &&\s*vars\.PUBLISH_CONTAINERS == 'true'/);
        assert.match(workflow, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
    }
    const release = workflows('release.yml');
    assert.match(release, /  release:\s+if: >-\s+github\.event_name == 'pull_request'/);
    assert.match(release, /ref: refs\/tags\/\$\{\{ inputs\.container_tag \|\| needs\.release\.outputs\.tag \}\}/);
    assert.match(release, /revision: \$\{\{ github\.event\.pull_request\.merge_commit_sha \|\| github\.sha \}\}/);
    for (const file of ['main.yml', 'runtimes.yml']) {
        assert.doesNotMatch(workflows(file), /packages: write|docker\/login-action|PUBLISH_TO_AZURE_ACR/);
    }
});

test('one Bake plan covers exactly 13 release images and uses the local base build', () => {
    const entries = groups.flatMap(group => Object.entries(bakePlan(group, beta).target));
    assert.equal(entries.length, 13);
    assert.deepEqual(new Set(entries.map(([key]) => key)), new Set(names));
    assert.deepEqual(bakePlan('backend', beta).target.backend.contexts, { 'gaia-ci-base': 'target:base' });
    for (const [key, target] of entries) {
        assert(target.output[0].includes(repository(beta, key as Image) + ',push-by-digest=true'));
    }
    assert.equal(bakePlan('jupyter-runtime', beta).target['jupyter-runtime'].context, 'runtimes/jupyter');
});

test('platforms use separate caches, tested digests and run-bound receipts for all thirteen images', () => {
    const builds = [
        { architecture: 'amd64', digest: digestFor('1') },
        { architecture: 'arm64', digest: digestFor('2') },
    ] as const;
    const inputs = builds.flatMap(({ architecture, digest }) => receipts({ ...beta, architecture }, digest));
    const scopes = new Set<string>();
    for (const { release, digests } of inputs) {
        const name = Object.keys(digests)[0] as Image;
        const plan = bakePlan(releaseImages[name].group, release);
        for (const target of Object.values(plan.target)) {
            assert.deepEqual(target.platforms, [`linux/${release.architecture}`]);
            scopes.add(target['cache-from'][0]);
        }
    }
    assert.equal(scopes.size, 26);
    assert.throws(() => bakePlan('backend', { ...beta, architecture: 'unknown' }));

    const evidence = builds.flatMap(({ architecture, digest }) => names.flatMap(name => {
        const definition = releaseImages[name];
        if (!('runtime' in definition)) return [];
        return [{
            architecture, runtime: definition.runtime, reference: `${repository(beta, name)}@${digest}`,
            engine: 'runtime version', base: `base@${digestFor('3')}`,
        }];
    }));
    const staged: string[] = [];
    const stage = (repo: string, sources: string[]) => {
        staged.push(repo);
        assert.deepEqual(sources, builds.map(build => `${repo}@${build.digest}`));
        return digestFor('4');
    };
    assert.throws(() => assembleRelease(beta, inputs.slice(1), evidence, stage), /Incomplete/);
    assert.throws(() => assembleRelease(beta, inputs, evidence.slice(1), stage), /Missing amd64/);
    assert.throws(() => assembleRelease(beta, inputs, evidence.slice(0, -1), stage), /Missing arm64/);
    assert.deepEqual(staged, []);
    const { receipt, runtimes } = assembleRelease(beta, inputs, evidence, stage);
    assert.equal(staged.length, 13);
    assert.deepEqual(Object.keys(receipt.digests), names);
    assert.equal(runtimes.length, 5);
    for (const runtime of runtimes) {
        assert(runtime.reference.endsWith(digestFor('4')));
        assert.deepEqual(runtime.platforms.map(item => item.architecture), ['amd64', 'arm64']);
    }
});

test('index staging preserves provenance and refuses missing, duplicate and foreign platforms', () => {
    const repo = repository(beta, 'backend');
    const sources = [`${repo}@${digestFor('1')}`, `${repo}@${digestFor('2')}`];
    const amd = { platform: { os: 'linux', architecture: 'amd64' } };
    const arm = { platform: { os: 'linux', architecture: 'arm64' } };
    const attestation = { annotations: { 'vnd.docker.reference.type': 'attestation-manifest' } };
    let writes = 0;
    const stage = (manifests: unknown[]) => stageIndex(repo, sources, args => {
        if (args.includes('--tag')) {
            assert.match(args[4], /backend@sha256:[a-f0-9]{64}$/);
            writes++;
        }
        return Buffer.from(JSON.stringify({ manifests }) + '\n');
    });
    assert.throws(() => stage([amd, attestation]), /Invalid platform/);
    assert.throws(() => stage([amd, amd]), /Invalid platform/);
    assert.throws(() => stage([amd, arm, { platform: { os: 'windows', architecture: 'amd64' } }]), /Invalid platform/);
    assert.equal(writes, 0);
    stage([amd, attestation, arm, attestation]);
    assert.equal(writes, 1);
});

test('platform labels must agree while an older single-platform latest stays readable', () => {
    const registry = skopeoRegistry(args => {
        const architecture = args[args.indexOf('--override-arch') + 1];
        return Buffer.from(JSON.stringify({
            architecture, os: 'linux', config: { Labels: {
                'org.opencontainers.image.version': stable.version,
                'org.opencontainers.image.revision': architecture === 'amd64' ? stable.revision : beta.revision,
            } },
        }));
    });
    assert.equal(registry.labels('old').version, stable.version);
    assert.throws(() => registry.labels('candidate', true), /Platform labels differ/);
});

test('workspace inventory reports the exact source versions used as image inputs', () => {
    const inventory = workspaceInventory();
    for (const [image, input, path] of [
        ['backend', '@gaia-framework/backend-core', 'packages/backend-core/package.json'],
        ['code-frontend', '@gaia-framework/code-preview-client', 'packages/code-preview-client/package.json'],
        ['code-frontend', '@gaia-framework/core-sdk', 'packages/core-sdk/package.json'],
        ['frontend', '@gaia-framework/browser-sdk', 'packages/browser-sdk/package.json'],
        ['workspace', '@gaia-framework/action-executor-core', 'packages/action-executor-core/package.json'],
    ]) {
        const { version } = JSON.parse(readFileSync(path, 'utf8'));
        assert.equal(inventory.imageWorkspaceInputs[image][input], version);
    }
    assert.match(inventory.yarnLockSha256, /^[a-f0-9]{64}$/);
});

test('beta is immutable and stable advances latest only after both registries have all tags', () => {
    const { registry, stage, writes } = memoryRegistry();
    const candidate = digestFor('c');
    const final = digestFor('d');
    stage(beta, candidate);
    stage(stable, final);
    assert.equal(publishContainers(beta, receipts(beta, candidate), mirror, registry).images.length, 13);
    assert(!writes.some(ref => ref.endsWith(':latest')));
    writes.length = 0;
    publishContainers(stable, receipts(stable, final), mirror, registry);
    assert.equal(writes.length, 78);
    assert(writes.slice(0, 52).every(ref => !ref.endsWith(':latest')));
    assert(writes.slice(52).every(ref => ref.endsWith(':latest')));
    writes.length = 0;
    publishContainers(stable, receipts(stable, final), mirror, registry);
    assert.equal(writes.length, 0);
});

test('preflight rejects conflicts, missing runtime receipts, and mismatched revision before writes', () => {
    const { registry, stage, writes, tags } = memoryRegistry();
    const digest = digestFor('d');
    stage(stable, digest);
    tags.set(`${mirror}/dotnet-runtime:${stable.version}`, digestFor('e'));
    assert.throws(() => publishContainers(stable, receipts(stable, digest), mirror, registry), /Conflicting immutable tag/);
    tags.delete(`${mirror}/dotnet-runtime:${stable.version}`);
    assert.throws(() => publishContainers(stable, receipts(stable, digest).slice(0, -1), mirror, registry), /Incomplete image set/);
    assert.throws(() => publishContainers({ ...stable, channel: 'beta' }, receipts(stable, digest), mirror, registry), /Invalid container release/);
    const unrelated = { ...stable, revision: 'e'.repeat(40) };
    assert.throws(() => publishContainers(unrelated, receipts(unrelated, digest), mirror, registry), /revision/);
    assert.equal(writes.length, 0);
});

test('a partial mirror failure resumes by digest and historical releases cannot roll back latest', () => {
    const { registry, stage, writes } = memoryRegistry();
    const digest = digestFor('d');
    stage(stable, digest);
    const failMirror = { ...registry, copy(source: string, target: string) {
        if (target === `${mirror}/backend:${stable.version}`) throw new Error('mirror unavailable');
        registry.copy(source, target);
    } };
    assert.throws(() => publishContainers(stable, receipts(stable, digest), mirror, failMirror), /mirror unavailable/);
    assert(!writes.some(tag => tag.endsWith(':latest')));
    publishContainers(stable, receipts(stable, digest), mirror, registry);
    const older = { ...stable, version: '1.1.0', revision: 'f'.repeat(40) };
    const historical = digestFor('f');
    stage(older, historical);
    assert.equal(publishContainers(older, receipts(older, historical), mirror, registry).latest, false);
    assert.equal(registry.digest(`${mirror}/backend:latest`), digest);
});

test('rehearse candidate, stable and retries against two disposable registries', {
    skip: process.env.GAIA_CONTAINER_REGISTRY_REHEARSAL !== 'true',
    timeout: 360_000,
}, () => {
    const label = `gaia-container-rehearsal-${process.pid}-${Date.now()}`;
    const directory = mkdtempSync(join(tmpdir(), 'gaia-container-rehearsal-'));
    const docker = (args: string[]) => execFileSync('docker', args, {
        cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000,
    });
    const registries: string[] = [];
    let sidecar = '';
    let networkCreated = false;
    try {
        const subnet = process.env.GAIA_CONTAINER_REHEARSAL_SUBNET;
        docker(['network', 'create', ...(subnet ? ['--subnet', subnet] : []), label]);
        networkCreated = true;
        for (const alias of ['primary-registry', 'mirror-registry']) {
            const name = `${label}-${alias}`;
            docker(['run', '-d', '--name', name, '--network', label, '--network-alias', alias, 'registry:3']);
            registries.push(name);
        }
        const runContainer = `${label}-skopeo`;
        docker(['run', '-d', '--name', runContainer, '--network', label, '--entrypoint', 'sleep',
            'quay.io/skopeo/stable:latest', 'infinity']);
        sidecar = runContainer;
        const registry = skopeoRegistry(args => docker(['exec', sidecar, 'skopeo', args[0],
            ...(args[0] === 'inspect' ? ['--tls-verify=false'] : ['--src-tls-verify=false', '--dest-tls-verify=false']),
            ...args.slice(1)]));
        writeFileSync(join(directory, 'payload'), 'Synthetic fixture, no GAIA application files');
        writeFileSync(join(directory, 'Dockerfile'), 'FROM scratch\nCOPY payload /payload\n');
        const stage = (release: ImageRelease) => {
            const archive = join(directory, 'fixture.tar');
            docker(['buildx', 'build', '--platform', 'linux/amd64,linux/arm64', '--provenance=mode=min',
                '--label', `org.opencontainers.image.version=${release.version}`,
                '--label', `org.opencontainers.image.revision=${release.revision}`,
                '--output', `type=oci,dest=${archive}`, '.']);
            docker(['cp', archive, `${sidecar}:/tmp/fixture.tar`]);
            const primary = repository(release, 'base');
            const staged = `${primary}:fixture-${release.version}`;
            docker(['exec', sidecar, 'skopeo', 'copy', '--all', '--preserve-digests', '--dest-tls-verify=false',
                'oci-archive:/tmp/fixture.tar', `docker://${staged}`]);
            const digest = registry.digest(staged);
            assert(digest);
            for (const name of names) {
                if (name !== 'base') registry.copy(`${primary}@${digest}`, `${repository(release, name)}:fixture-${release.version}`);
            }
            return digest;
        };
        const betaDigest = stage(beta);
        publishContainers(beta, receipts(beta, betaDigest), mirror, registry);
        assert.equal(registry.digest(`${mirror}/jupyter-runtime:${beta.version}`), betaDigest);
        assert.equal(registry.digest(`${mirror}/jupyter-runtime:latest`), undefined);
        const stableDigest = stage(stable);
        const interrupted = { ...registry, copy(source: string, target: string) {
            if (target === `${mirror}/backend:${stable.version}`) throw new Error('simulated mirror interruption');
            registry.copy(source, target);
        } };
        assert.throws(() => publishContainers(stable, receipts(stable, stableDigest), mirror, interrupted), /simulated mirror interruption/);
        assert.equal(registry.digest(`${mirror}/base:latest`), undefined);
        publishContainers(stable, receipts(stable, stableDigest), mirror, registry);
        for (const name of names) {
            assert.equal(registry.digest(`${mirror}/${releaseImages[name].repository}:latest`), stableDigest);
        }
    } finally {
        if (sidecar) docker(['rm', '-f', '-v', sidecar]);
        for (const name of registries) docker(['rm', '-f', '-v', name]);
        if (networkCreated) docker(['network', 'rm', label]);
        rmSync(directory, { force: true, recursive: true });
    }
});
