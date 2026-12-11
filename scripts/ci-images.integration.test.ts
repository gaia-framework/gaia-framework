import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bakePlan, imageReceipt, images, promoteImages, type ImageReceipt, type ImageRelease } from './ci-images.ts';

// A tiny local registry exercises actual BuildKit exports and tag promotion.
// Linux host networking is deliberate; no ACR credentials or application data.
test('BuildKit exports, gated promotion and manifest-only dependency caching', { skip: process.platform !== 'linux', timeout: 240_000 }, () => {
    const directory = mkdtempSync(join(tmpdir(), 'gaia-ci-images-'));
    const suffix = `${process.pid}-${Date.now()}`;
    const registryContainer = `gaia-ci-registry-${suffix}`;
    const builder = `gaia-ci-builder-${suffix}`;
    const docker = (args: string[]) => execFileSync('docker', args, {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, cwd: directory,
    });
    let registryCreated = false;
    let builderCreated = false;

    try {
        docker(['run', '--detach', '--name', registryContainer, '--publish', '127.0.0.1::5000', 'registry:3']);
        registryCreated = true;
        const port = docker(['port', registryContainer, '5000/tcp']).trim().split(':').at(-1);
        const registry = `127.0.0.1:${port}`;
        const config = join(directory, 'buildkit.toml');
        writeFileSync(config, `[registry."${registry}"]\n  http = true\n`);
        docker(['buildx', 'create', '--name', builder, '--driver', 'docker-container',
            '--driver-opt', 'network=host', '--buildkitd-config', config]);
        builderCreated = true;
        const release: ImageRelease = {
            registry, revision: 'a'.repeat(40), version: '0.0.0-ci-test', channel: 'ci-test',
            source: 'https://github.com/example/fixture', publish: true, run: '1', attempt: '1',
        };
        const targets: Record<string, unknown> = {};
        const groups = [...new Set(Object.values(images).map(image => image.group))];
        for (const group of groups) {
            const plan = bakePlan(group, release);
            for (const [name, target] of Object.entries(plan.target)) {
                writeFileSync(join(directory, `${name}.txt`), name);
                const dockerfile = name === 'backend'
                    ? 'ARG BASE_IMAGE\nFROM ${BASE_IMAGE}\nCOPY backend.txt /backend.txt\n'
                    : `FROM scratch${name === 'voice-media' ? ' AS voice-media' : ''}\nCOPY ${name}.txt /${name}.txt\n`;
                writeFileSync(join(directory, `${name}.Dockerfile`), dockerfile);
                targets[name] = { ...target, context: directory, dockerfile: `${name}.Dockerfile`,
                    secret: [], 'cache-from': [], 'cache-to': [] };
            }
        }
        const planPath = join(directory, 'images.json');
        const metadataPath = join(directory, 'metadata.json');
        writeFileSync(planPath, JSON.stringify({ group: { default: { targets: Object.keys(targets) } }, target: targets }));
        docker(['buildx', 'bake', '--builder', builder, '--file', planPath, '--metadata-file', metadataPath]);
        const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
        const receipts: ImageReceipt[] = groups.map(group => imageReceipt(group, release, metadata));

        // Digest-only upload must not expose the channel before the gate.
        for (const tag of [release.version, release.revision, release.channel, 'latest']) {
            assert.throws(() => docker(['buildx', 'imagetools', 'inspect', `${registry}/gaiaframework/backend:${tag}`]));
        }
        assert.throws(() => promoteImages(release, receipts.slice(1), docker), /Incomplete/);
        promoteImages(release, receipts, docker);
        for (const image of Object.values(images)) {
            for (const tag of [release.version, release.revision, release.channel]) {
                const raw = docker(['buildx', 'imagetools', 'inspect', `${registry}/gaiaframework/${image.repository}:${tag}`, '--raw']);
                assert(JSON.parse(raw).schemaVersion === 2);
            }
        }
        // Local Docker Desktop can use its trusted engine transport for Hub;
        // CI uses the isolated docker-container builder for both assertions.
        verifyManifestCache(directory, process.env.GAIA_CI_CACHE_TEST_BUILDER ?? builder, docker);
    } finally {
        // These names were created by this test; never prune shared Docker state.
        if (builderCreated) docker(['buildx', 'rm', builder]);
        if (registryCreated) docker(['rm', '--force', '--volumes', registryContainer]);
    }
});

function verifyManifestCache(directory: string, builder: string, docker: (args: string[]) => string): void {
    const sources = [...new Set(Object.values(images).map(image => image.file))].filter(file => file !== 'docker/Dockerfile.base');
    const stages = sources.map(file => {
        const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
        const header = /^FROM (\S+) AS workspace-manifests[ \t]*$/im.exec(text);
        assert(header, `${file} must define the workspace-manifests stage`);
        const next = /^FROM\s+/im.exec(text.slice(header.index + header[0].length));
        assert(next, `${file} must define a stage after workspace-manifests`);
        return {
            image: header[1],
            content: text.slice(header.index, header.index + header[0].length + next.index).trimEnd(),
        };
    });
    const [manifestStage] = stages;
    assert(manifestStage, 'At least one image must collect workspace manifests');
    assert(stages.every(stage => stage.content === manifestStage.content), 'All image families must collect manifests consistently');
    const context = join(directory, 'cache-fixture');
    for (const folder of ['packages/sdk', 'apps/app', 'examples/nested/example']) mkdirSync(join(context, folder), { recursive: true });
    for (const folder of ['packages/sdk', 'apps/app', 'examples/nested/example']) writeFileSync(join(context, folder, 'package.json'), '{"version":"1.0.0"}');
    writeFileSync(join(context, 'packages/sdk/source.ts'), 'first');
    const dockerfile = join(context, 'Dockerfile');
    writeFileSync(dockerfile, `${manifestStage.content}\n\nFROM ${manifestStage.image} AS dependencies\n` +
        'COPY --from=workspace-manifests /manifests/ /app/\n' +
        'RUN node -e "require(\'fs\').writeFileSync(\'/installed\', String(Date.now()))"\n' +
        'FROM scratch\nCOPY --from=dependencies /installed /installed\nCOPY --from=workspace-manifests /manifests/ /manifests/\n');
    const build = (label: string) => {
        const output = join(directory, label);
        docker(['buildx', 'build', '--builder', builder, '--file', dockerfile, '--output', `type=local,dest=${output}`, context]);
        return readFileSync(join(output, 'installed'), 'utf8');
    };
    const first = build('cold');
    writeFileSync(join(context, 'packages/sdk/source.ts'), 'source-only change');
    assert.equal(build('source-change'), first, 'Source changes must reuse dependency installation');
    writeFileSync(join(context, 'packages/sdk/package.json'), '{"version":"2.0.0"}');
    assert.notEqual(build('manifest-change'), first, 'SDK manifest changes must invalidate dependency installation');
    assert.equal(readFileSync(join(directory, 'cold/manifests/examples/nested/example/package.json'), 'utf8'), '{"version":"1.0.0"}');
}
