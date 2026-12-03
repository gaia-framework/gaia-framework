import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
// Local-only package qualification. No packages are published to an external registry.
import { startVoiceCandidateRegistry } from './VoiceCandidateRegistry.js';

const argument = (name: string) => {
    const index = process.argv.indexOf(name);
    assert(index >= 0 && process.argv[index + 1], `Missing ${name}`);
    return resolve(process.argv[index + 1]);
};
const root = argument('--candidate');
const evidence = argument('--evidence');
const fixture = argument('--fixture');
const directory = await mkdtemp(join(tmpdir(), 'gaia-transitive-consumer-'));
const registry = await startVoiceCandidateRegistry(join(evidence, 'packages'));
const { packages, requests, port } = registry;
const core = packages.get('@gaia-framework/backend-core')!;

assert(core.manifest.optionalDependencies?.['@gaia-framework/voice-media-runtime']);

assert(!core.manifest.peerDependencies?.['@gaia-framework/voice-media-runtime']);

const results: Array<Record<string, unknown>> = [];
const yarn = '.yarn/releases/yarn-4.12.0.cjs';

async function run(label: string, args: string[], env: NodeJS.ProcessEnv = {}, expectedFailure?: RegExp) {
    const log: Buffer[] = [];
    const child = spawn(process.execPath, args, { cwd: directory, windowsHide: true,
        env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', PUPPETEER_SKIP_DOWNLOAD: 'true', ...env },
        stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => log.push(data));
    child.stderr.on('data', data => log.push(data));
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
    }, 600000);
    const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
    });
    clearTimeout(timer);
    const text = Buffer.concat(log).toString();
    await writeFile(join(evidence, label + '.private.log'), text);
    assert(!timedOut, label + ' exceeded its deadline');
    if (expectedFailure) {
        assert.notEqual(code, 0, label + ' must fail');
        assert.match(text, expectedFailure, label + ' actionable failure');
    }
    else
        assert.equal(code, 0, label + ' failed; see retained log');
    results.push({ label, exitCode: code, expectedFailure: Boolean(expectedFailure) });
    console.log(label + ' passed');
}

try {
    await mkdir(join(directory, dirname(yarn)), { recursive: true });
    await copyFile(join(root, yarn), join(directory, yarn));
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'gaia-package-qualification', private: true, type: 'module',
        dependencies: { '@gaia-framework/backend-core': core.manifest.version, express: '^5.2.1' },
        devDependencies: { typescript: '^5.8.3', '@types/node': '^24.10.4', '@types/express': '^5.0.6' } }, null, 2));
    await writeFile(join(directory, '.yarnrc.yml'), `nodeLinker: node-modules\nyarnPath: ${yarn}\nenableGlobalCache: false\nglobalFolder: .yarn/global\nunsafeHttpWhitelist: [127.0.0.1]\nnpmScopes:\n  gaia-framework:\n    npmRegistryServer: http://127.0.0.1:${port}\n`);
    await writeFile(join(directory, 'yarn.lock'), '');
    await writeFile(join(evidence, 'transitive-consumer-location.json'), JSON.stringify({ directory, registryPort: port }));
    await run('transitive-install', [yarn, 'install']);
    assert(requests.some(path => path.startsWith('@gaia-framework/voice-media-runtime/-/')), 'Runtime must have been fetched transitively');
    const installedCore = JSON.parse(await readFile(join(directory, 'node_modules/@gaia-framework/backend-core/package.json'), 'utf8'));
    assert.deepEqual(installedCore.optionalDependencies, core.manifest.optionalDependencies);
    const installed = await readFile(join(directory, 'node_modules/@gaia-framework/voice-media-runtime/dist/index.js'));
    assert(installed.equals(await readFile(join(root, 'packages/voice-media-runtime/dist/index.js'))));
    await writeFile(join(directory, 'types.ts'), `import { createGaiaBackend, startGaiaBackend, startVoiceMediaWorker, type GaiaBackendOptions } from '@gaia-framework/backend-core';
const options: GaiaBackendOptions = { voiceMedia: { workerEntrypoint: new URL('./custom-worker.ts', import.meta.url) } };
const builder = createGaiaBackend(options);
const direct: typeof startGaiaBackend = startGaiaBackend;
const media: () => Promise<void> = startVoiceMediaWorker;
void builder; void direct; void media;
export type WorkerModule = typeof import('@gaia-framework/backend-core/workers/voice-media');\n`);
    await run('transitive-consumer-types', ['node_modules/typescript/bin/tsc', '--noEmit', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', '--strict', '--skipLibCheck', 'types.ts']);
    await run('transitive-native-import', ['--expose-gc', '--input-type=module', '-e', `const runtime=await import('@gaia-framework/voice-media-runtime');await runtime.disposeVoiceMediaRuntime();console.log('NATIVE_RUNTIME_LOADED');`]);
    await copyFile(join(fixture, 'config.yaml'), join(directory, 'config.yaml'));
    const sourceEnv = parseEnv(await readFile(join(fixture, '.env'), 'utf8'));
    for (const key of Object.keys(sourceEnv)) {
        if (/^GAIA_CONFIG_voiceMedia_(taskCoordinationV2|requestContextV1|requestIntakeV1|delegationLedIntake)$/.test(key))
            delete sourceEnv[key];
    }
    const startupEnv = { ...sourceEnv, GAIA_FRAMEWORK_CONFIG_DIR: directory, HOST: '127.0.0.1',
        GAIA_CONFIG_ai_speech_live_recordingSpoolDirectory: join(directory, 'spool'),
        GAIA_CONFIG_voiceMedia_worker_sharedSecret: 'qualification-'.repeat(4),
        GAIA_CONFIG_voiceMedia_worker_endpoints: '["ws://127.0.0.1:19999"]',
        GAIA_CONFIG_ai_speech_live_clientTransport: 'websocket' };
    await writeFile(join(directory, 'custom-worker.ts'), `import {writeFileSync} from 'node:fs';writeFileSync('custom-worker-observed.txt','started');await import('@gaia-framework/backend-core/workers/voice-media');\n`);
    await writeFile(join(directory, 'scenario-entry.ts'), `import assert from 'node:assert/strict';
import {createGaiaBackend,startGaiaBackend} from '@gaia-framework/backend-core';
const options=process.env.ACCEPTANCE_CUSTOM==='true'?{voiceMedia:{workerEntrypoint:new URL('./custom-worker.ts',import.meta.url)}}:{};
const builder=process.env.ACCEPTANCE_API==='builder'?createGaiaBackend(options):undefined;
const handle=builder?(await builder.start(),builder):await startGaiaBackend(options);
try { assert.equal((await fetch('http://127.0.0.1:'+process.env.PORT+'/health/ready')).status,200);console.log('HOSTING_PACKAGE_READY'); }
finally { await handle.shutdown(); }
console.log('HOSTING_PACKAGE_STOPPED');\n`);
    let caseIndex = 0;
    async function hosting(name: string, mode: string, api: string, options: {
        memory?: boolean;
        gc?: boolean;
        custom?: boolean;
        disabled?: boolean;
        failure?: RegExp;
    } = {}) {
        const port = String(19351 + caseIndex++);
        const database = options.memory ? ':memory:' : join(directory, name + '.sqlite');
        await run(name, [...(options.gc ? ['--expose-gc'] : []), 'scenario-entry.ts', '--config', 'config.yaml'], {
            ...startupEnv, PORT: port, API_BASE_URL: 'http://127.0.0.1:' + port,
            SQLITE_FILENAME: database, GAIA_CONFIG_database_type: 'sqlite', GAIA_CONFIG_database_sqlite_filename: database,
            GAIA_CONFIG_ai_speech_live_enabled: String(!options.disabled), GAIA_CONFIG_voiceMedia_worker_mode: mode,
            ACCEPTANCE_API: api, ACCEPTANCE_CUSTOM: String(Boolean(options.custom)),
        }, options.failure);
    }
    await hosting('package-inline-memory-builder', 'inline', 'builder', { memory: true, gc: true });
    await hosting('package-inline-file-start', 'inline', 'start', { gc: true });
    await hosting('package-supervised-builder', 'supervised', 'builder');
    await hosting('package-supervised-start', 'supervised', 'start');
    await hosting('package-custom-launcher', 'supervised', 'start', { custom: true });
    assert.equal(await readFile(join(directory, 'custom-worker-observed.txt'), 'utf8'), 'started');
    await hosting('package-missing-gc', 'inline', 'builder', { failure: /--expose-gc/ });
    const runtimePath = join(directory, 'node_modules/@gaia-framework/voice-media-runtime');
    await rename(runtimePath, runtimePath + '.absent');
    try {
        await run('package-absent-runtime-types', ['node_modules/typescript/bin/tsc', '--noEmit', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', '--strict', '--skipLibCheck', 'types.ts']);
        await hosting('package-absent-disabled', 'supervised', 'builder', { disabled: true });
        await hosting('package-absent-external', 'external', 'start');
        await hosting('package-absent-local', 'inline', 'builder', { gc: true, failure: /Native voice media unavailable|voice-media-runtime/ });
    }
    finally {
        await rename(runtimePath + '.absent', runtimePath);
    }
    await run('transitive-production-install', [yarn, 'workspaces', 'focus', '--production']);
    await hosting('package-production-supervised', 'supervised', 'start');
}
finally {
    await registry.close();
    await writeFile(join(evidence, 'transitive-package-results.json'), JSON.stringify({ directory, results, requests,
        packages: [...packages].map(([name, value]) => ({ name, version: value.manifest.version, integrity: value.integrity })) }, null, 2));
}
