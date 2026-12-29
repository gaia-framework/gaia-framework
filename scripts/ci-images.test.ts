import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bakePlan, collectImages, imageReceipt, images, promoteImages, type ImageReceipt, type ImageRelease } from './ci-images.ts';

const release: ImageRelease = {
    registry: 'example.azurecr.io', revision: 'a'.repeat(40), version: '6.0.0-alpha.1', channel: 'latest',
    source: 'https://github.com/example/gaia', publish: true, run: '123', attempt: '1',
};
const digest = `sha256:${'b'.repeat(64)}`;
const groups = [...new Set(Object.values(images).map(image => image.group))];

function receipts(): ImageReceipt[] {
    return groups.map(group => imageReceipt(group, release, Object.fromEntries(
        Object.entries(images).filter(([, image]) => image.group === group)
            .map(([name]) => [name, { 'containerimage.digest': digest }]),
    )));
}

function metadata(revision = release.revision): string {
    return JSON.stringify({ config: { Labels: { 'org.opencontainers.image.revision': revision } } });
}

test('every image is built, with the backend base linked to this solve rather than a registry tag', () => {
    const plans = groups.map(group => bakePlan(group, release));
    assert.deepEqual(plans.flatMap(plan => plan.group.default.targets).sort(), Object.keys(images).sort());
    const backend = plans[0].target.backend;
    assert.deepEqual(backend.contexts, { 'gaia-ci-base': 'target:base' });
    assert.deepEqual(backend.args, { BASE_IMAGE: 'gaia-ci-base' });
    assert.equal(plans[0].target['voice-media'].target, 'voice-media');
    for (const plan of plans) {
        for (const target of Object.values(plan.target)) {
            assert.match(target.output[0], /push-by-digest=true,name-canonical=true,push=true$/);
            assert(!Object.hasOwn(target, 'tags'));
            assert(!Object.hasOwn(target, 'secret'));
        }
    }
});

test('Code ships with the web clients on both architectures', () => {
    const validation = readFileSync(new URL('../.github/workflows/main.yml', import.meta.url), 'utf8');
    const publish = readFileSync(new URL('../.github/workflows/container-release.yml', import.meta.url), 'utf8');
    assert.match(validation, /group: \[[^\]]*\bcode-frontend\b/);
    assert.match(publish, /^\s*- code-frontend\s*$/m);
    for (const architecture of ['amd64', 'arm64'] as const) {
        const plan = bakePlan('code-frontend', { ...release, architecture });
        const target = plan.target['code-frontend'];
        assert.equal(target.dockerfile, 'apps/code-frontend/Dockerfile');
        assert.deepEqual(target.platforms, ['linux/' + architecture]);
        assert(target.output[0].includes('/gaiaframework/code-frontend,'));
    }
});

test('build-only mode exports every target with no registry credentials or pushes', () => {
    assert.throws(() => bakePlan('backend', { ...release, registry: '' }));
    for (const group of groups) {
        for (const target of Object.values(bakePlan(group, { ...release, registry: '', publish: false }).target)) {
            assert.match(target.output[0], /^type=image,name=gaia-ci\/.+,push=false$/);
        }
    }
    const { backend, base, 'voice-media': voice } = bakePlan('backend', { ...release, publish: false }).target;
    const publish = bakePlan('backend', release).target;
    assert.deepEqual(backend.contexts, {
        'gaia-ci-base': 'target:base',
        'backend-build-output': './out/ci-backend-build',
    });
    assert.deepEqual(voice.contexts, { 'backend-build-output': './out/ci-backend-build' });
    assert.equal(base.contexts, undefined);
    assert.deepEqual(backend['cache-from'], publish.backend['cache-from']);
    assert.deepEqual(backend['cache-to'], []);
    assert.deepEqual(base['cache-to'], publish.base['cache-to']);
    assert.deepEqual(voice['cache-to'], publish['voice-media']['cache-to']);
    assert.equal(publish['voice-media'].contexts, undefined);
    assert.throws(() => promoteImages({ ...release, publish: false }, [], () => { throw new Error('must not invoke Docker'); }), /cannot promote/);
});

test('caches have distinct scopes, bounded best-effort exports, and one full backend builder cache', () => {
    const scopes: string[] = [];
    for (const group of groups) {
        for (const target of Object.values(bakePlan(group, release).target)) {
            scopes.push(target['cache-from'][0]);
            assert.match(target['cache-to'][0], /timeout=3m,ignore-error=true$/);
        }
    }
    assert.equal(new Set(scopes).size, 8);
    const backend = bakePlan('backend', release).target;
    assert.match(backend.backend['cache-to'][0], /mode=max/);
    assert.match(backend['voice-media']['cache-to'][0], /mode=min/);
});

test('receipts require all eight valid digests from the same run and revision', () => {
    assert.equal(Object.keys(collectImages(release, receipts())).length, 8);
    assert.throws(() => collectImages(release, receipts().slice(1)), /Incomplete/);
    assert.throws(() => collectImages(release, [...receipts(), receipts()[0]]), /Duplicate/);
    for (const changed of [{ revision: 'c'.repeat(40) }, { run: '124' }, { version: '6.0.1' }, { publish: false }]) {
        assert.throws(() => collectImages({ ...release, ...changed }, receipts()), /different run/);
    }
    assert.throws(() => imageReceipt('backend', release, {}), /Missing image digest/);
    assert.throws(() => imageReceipt('frontend', release, { frontend: { 'containerimage.digest': 'latest' } }), /Invalid image digest/);
    assert.throws(() => bakePlan('unknown', release), /Unknown image group/);
});

test('failed-job reruns reuse only this run and SHA, selecting the newest successful digest per image', () => {
    const second = { ...release, attempt: '2' };
    const newDigest = `sha256:${'c'.repeat(64)}`;
    const retry = imageReceipt('frontend', second, { frontend: { 'containerimage.digest': newDigest } });
    const result = collectImages(second, [...receipts(), retry]);
    assert.equal(result.frontend, newDigest);
    assert.equal(result.backend, digest);
    assert.throws(() => collectImages(release, [...receipts(), retry]), /future attempt/);
});

test('publication preflights every digest and version before writing any of the original tags', () => {
    const calls: string[][] = [];
    promoteImages(release, receipts(), args => {
        calls.push(args);
        return metadata();
    });
    assert.equal(calls.length, 24);
    assert(calls.slice(0, 16).every(args => args[2] === 'inspect'));
    assert(calls.slice(16).every(args => args[2] === 'create'));
    for (const args of calls.slice(16)) {
        const repo = args.at(-1)!.split('@')[0];
        assert.deepEqual(args.slice(3), ['--prefer-index=false', '--tag', `${repo}:${release.version}`,
            '--tag', `${repo}:${release.revision}`, '--tag', `${repo}:${release.channel}`, `${repo}@${digest}`]);
    }
});

test('a late semantic-tag conflict prevents even earlier valid images from publishing', () => {
    let writes = 0;
    assert.throws(() => promoteImages(release, receipts(), args => {
        if (args[2] === 'create') writes++;
        return metadata(args[3].includes('gaia-workspace-executor-gui:') ? 'c'.repeat(40) : release.revision);
    }), /revision is missing or differs/);
    assert.equal(writes, 0);
});

test('missing revision, missing candidate and registry authorization/network errors fail closed', () => {
    for (const failure of ['missing-revision', 'candidate-missing', 'unauthorized', 'network']) {
        let writes = 0;
        assert.throws(() => promoteImages(release, receipts(), args => {
            if (args[2] === 'create') writes++;
            if (failure === 'missing-revision') return '{}';
            const candidate = args[3].includes('@sha256:');
            if (candidate && failure !== 'candidate-missing') return metadata();
            throw Object.assign(new Error(failure), { stderr: failure === 'candidate-missing' ? 'manifest unknown' : failure });
        }));
        assert.equal(writes, 0);
    }
});

test('a genuinely absent semantic tag allows first publication, and publish failures propagate', () => {
    let writes = 0;
    const docker = (args: string[]) => {
        if (args[2] === 'create') {
            writes++;
            return '';
        }
        if (args[3].includes('@sha256:')) return metadata();
        throw Object.assign(new Error('absent'), { stderr: 'manifest unknown' });
    };
    promoteImages(release, receipts(), docker);
    assert.equal(writes, 8);
    assert.throws(() => promoteImages(release, receipts(), args => {
        if (args[2] === 'create') throw new Error('registry write failed');
        return docker(args);
    }), /registry write failed/);
});

test('image builds exclude local registry credentials and install packages anonymously', () => {
    const ignore = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8').split(/\r?\n/);
    assert(ignore.includes('**/.npmrc'));
    assert(ignore.includes('**/.yarnrc.yml'));
    for (const file of new Set(Object.values(images).map(image => image.file))) {
        const dockerfile = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(dockerfile, /npm_token|node_auth_token/i, file);
    }
});

test('both production backend images require offline runtime checks instead of a duplicate builder test suite', () => {
    const dockerfile = readFileSync(new URL('../apps/backend/Dockerfile', import.meta.url), 'utf8');
    assert(!dockerfile.includes('workspace @gaia-framework/backend-core test'));
    assert(dockerfile.includes('workspaces focus --production @gaia-framework/backend'));
    assert.match(dockerfile, /FROM scratch AS runtime-check\r?\nCOPY --chmod=444 apps\/backend\/scripts\/check-runtime-image\.mjs \/check-runtime-image\.mjs/);
    for (const [stage, user, kind] of [['voice-media', 'node', 'voice-media'], ['final', '10001:10001', 'backend']]) {
        const body = dockerfile.split(/^FROM /m).find(section => section.split('\n')[0].trimEnd().endsWith(`AS ${stage}`));
        assert(body, `Missing production stage ${stage}`);
        const userIndex = body.indexOf(`USER ${user}`);
        const checkIndex = body.indexOf('RUN --network=none --mount=type=bind,from=runtime-check,source=/check-runtime-image.mjs,target=/app/check-runtime-image.mjs');
        assert(userIndex >= 0 && checkIndex > userIndex, 'Check the actual non-root runtime image');
        assert(body.includes('limit=60s; if [ "$BUILDARCH" != "$TARGETARCH" ]; then limit=300s; fi'));
        assert(body.includes(`timeout "$limit" node --expose-gc /app/check-runtime-image.mjs ${kind}`));
    }
    const workflow = readFileSync(new URL('../.github/workflows/main.yml', import.meta.url), 'utf8');
    assert(workflow.includes('yarn workspace @gaia-framework/backend-core coverage'));
    const imageJob = workflow.split('  image-build:')[1].split('  build-images:')[0];
    assert(imageJob.includes("runs-on: ${{ matrix.arch == 'arm64' && 'ubuntu-24.04-arm' || 'ubuntu-24.04' }}"));
    assert(imageJob.includes('needs: [build, build-sdks, browser-bridge, version]'));
    assert(imageJob.includes('arch: [amd64, arm64]'));
});
