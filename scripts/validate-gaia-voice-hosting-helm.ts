import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as yaml from 'js-yaml';
import { resolveExecutable } from './lib/resolve-executable.ts';

interface EnvironmentEntry {
    name: string;
    value?: string;
    valueFrom?: unknown;
}

interface Container {
    env: EnvironmentEntry[];
    envFrom: Array<{
        secretRef?: {
            name: string;
        };
    }>;
}

interface HelmResource {
    kind: string;
    metadata: {
        name: string;
        labels?: Record<string, string>;
    };
    spec: {
        replicas: number;
        volumeClaimTemplates: Array<{
            metadata: {
                name: string;
            };
        }>;
        template: {
            spec: {
                containers: Container[];
            };
        };
    };
}

const helm = resolveExecutable('HELM_EXECUTABLE', 'helm');
const digest = 'sha256:' + '0'.repeat(64);
const media = [
    '--set', 'voiceMedia.enabled=true',
    '--set', 'voiceMedia.replicas=2',
    '--set-string', 'voiceMedia.image.digest=' + digest,
    '--set', 'voiceMedia.auth.existingSecret=media-auth',
    '--set', 'voiceMedia.existingSecret=media-credentials',
    '--set', 'voiceMedia.tlsSecret=media-tls',
];
const render = (args: string[] = [], chart = 'charts/gaia-backend') => yaml.loadAll(execFileSync(helm, ['template', 'hosting', chart, '--namespace', 'acceptance', ...args], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
})).filter(Boolean) as HelmResource[];
const workload = (resources: HelmResource[], kind: string, component?: string) => resources.find(resource => resource.kind === kind && (!component || resource.metadata.labels?.['app.kubernetes.io/component'] === component));
const apiEnvironment = (resources: HelmResource[]) => {
    const api = workload(resources, 'Deployment', 'api');
    assert(api, 'API Deployment missing');
    return api.spec.template.spec.containers[0].env;
};
const environmentValue = (environment: EnvironmentEntry[], name: string): string => {
    const value = environment.find(item => item.name === name)?.value;
    assert(value !== undefined, `Missing environment value: ${name}`);
    return value;
};
const disabled = render();

assert(!workload(disabled, 'StatefulSet'));

assert(!apiEnvironment(disabled).some(item => item.name.startsWith('GAIA_CONFIG_voiceMedia')));

for (const mode of ['inline', 'supervised']) {
    const resources = render(['--set', 'voice.enabled=true', '--set', 'voice.mode=' + mode]);
    assert(!workload(resources, 'StatefulSet'));
    assert.equal(environmentValue(apiEnvironment(resources), 'GAIA_CONFIG_voiceMedia_worker_mode'), mode);
}

const resources = render(media);
const stateful = workload(resources, 'StatefulSet');

assert(stateful, 'Voice StatefulSet missing');

assert.equal(stateful.metadata.name, 'hosting-voice-media');

assert.equal(stateful.spec.replicas, 2);

assert.equal(stateful.spec.volumeClaimTemplates[0].metadata.name, 'spool');

const endpoints = JSON.parse(environmentValue(apiEnvironment(resources), 'GAIA_CONFIG_voiceMedia_worker_endpoints'));

assert.deepEqual(endpoints, [0, 1].map(ordinal => 'wss://hosting-voice-media-' + ordinal + '.hosting-voice-media.acceptance.svc.cluster.local:9443'));

const apiAuth = apiEnvironment(resources).find(item => item.name === 'GAIA_CONFIG_voiceMedia_worker_sharedSecret');
const mediaAuth = stateful.spec.template.spec.containers[0].env.find(item => item.name === 'GAIA_CONFIG_voiceMedia_worker_sharedSecret');

assert(apiAuth && mediaAuth, 'Shared-secret environment entries missing');

assert.deepEqual(apiAuth.valueFrom, mediaAuth.valueFrom);

assert.deepEqual(stateful.spec.template.spec.containers[0].envFrom, [
    { secretRef: { name: 'media-credentials' } }
]);

assert(!stateful.spec.template.spec.containers[0].envFrom.some(item => item.secretRef?.name === 'gaia-backend-env'));

const preserved = render([...media, '--set', 'voiceMedia.fullnameOverride=existing-media']);

assert.equal(workload(preserved, 'StatefulSet')?.metadata.name, 'existing-media');

assert(JSON.parse(environmentValue(apiEnvironment(preserved), 'GAIA_CONFIG_voiceMedia_worker_endpoints'))
    .every((endpoint: string) => endpoint.includes('existing-media-')));

const independent = render([
    '--set-string', 'image.digest=' + digest,
    '--set', 'replicas=2',
    '--set', 'image.repository=gaiaframework/voice-media',
    '--set', 'existingConfigMap=',
    '--set', 'existingSecret=media-credentials',
    '--set', 'auth.existingSecret=media-auth',
    '--set', 'tlsSecret=media-tls'
], 'charts/gaia-voice-media');

assert.deepEqual(workload(independent, 'StatefulSet'), stateful);

const distributed = [
    '-f', 'charts/gaia-backend/values-distributed.yaml',
    '--set-string', 'image.digest=' + digest
];

const external = [
    '--set', 'voice.enabled=true',
    '--set', 'voice.mode=external',
    '--set', 'voice.endpoints[0]=wss://media.example.test:9443',
    '--set', 'voice.authSecretName=media-auth'
];

for (const hosting of [media, external]) {
    const rendered = render([...distributed, ...hosting]);
    const migration = workload(rendered, 'Job', 'migration');
    const worker = workload(rendered, 'Deployment', 'worker');

    assert(migration, 'Migration Job missing');
    assert(worker, 'Combined worker Deployment missing');

    const migrationEnvironment = migration.spec.template.spec.containers[0].env;
    const migrationImports = migration.spec.template.spec.containers[0].envFrom;

    assert(!migrationImports.some(item => item.secretRef?.name === 'media-auth'),
        'Database migrations must not import the media authentication Secret');
    assert(!migrationEnvironment.some(item => item.name.startsWith('GAIA_CONFIG_voiceMedia')),
        'Database migrations must not receive media-channel credentials or configuration');
    assert(!migrationEnvironment.some(item => item.name === 'GAIA_CONFIG_ai_speech_live_enabled'),
        'Database migrations must not enable live voice');

    for (const environment of [apiEnvironment(rendered), worker.spec.template.spec.containers[0].env]) {
        assert(environment.some(item => item.name === 'GAIA_CONFIG_voiceMedia_worker_sharedSecret'),
            'API and worker Deployments must retain media-channel authentication');
    }

    for (const importedSecret of ['envSecretName', 'componentEnvSecretNames.migration']) {
        assert.throws(() => render([...distributed, ...hosting, '--set', importedSecret + '=media-auth']),
            /Voice authentication Secret must not be imported by migration Jobs/);
    }
}

assert.throws(() => render([...distributed, '--set', 'voice.enabled=true', '--set', 'voice.mode=inline']), /Distributed voice requires external/);

assert.throws(() => render([...media, '--set', 'voiceMedia.auth.existingSecret=']), /auth.existingSecret is required/);

assert.throws(() => render([...media, '--set', 'componentEnvSecretNames.api=media-credentials']), /must not reuse API/);

assert.throws(() => render(['--set', 'voice.enabled=true', '--set', 'voice.mode=external']), /requires voice.endpoints/);

console.log('Voice Helm disabled, inline, supervised, external, identity and credentials checks passed.');
