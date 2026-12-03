import fs from 'node:fs';
import * as yaml from 'js-yaml';

const mediaImage = process.argv[2];
if (process.argv.length !== 3 || !/^localhost:5000\/[a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$/.test(mediaImage ?? ''))
    throw new Error('Supply one immutable local acceptance image; values are emitted to stdout');

// Only the tracked fixture is read; CLI arguments cannot select filesystem paths.
const parsed: unknown = yaml.load(fs.readFileSync(new URL('./values-distributed.yaml', import.meta.url), 'utf8'));

if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new TypeError('Expected Helm values object');

const values = parsed as Record<string, unknown>;

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new TypeError('Expected Helm values section');
    return value as Record<string, unknown>;
}

const [repository, digest] = mediaImage.split('@');

object(values.autoscaling).enabled = false;

object(values.image).pullPolicy = 'IfNotPresent';

values.voiceMedia = {
    enabled: true, replicas: 2, nodeEnv: 'test',
    image: { repository, digest },
    existingSecret: 'gaia-voice-runtime', existingConfigMap: '',
    auth: { existingSecret: 'gaia-voice-auth', key: 'VOICE_MEDIA_WORKER_SHARED_SECRET' },
    tlsSecret: 'gaia-voice-tls', spool: { size: '1Gi' },
    resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '1', memory: '1Gi' } }
};

if (!Array.isArray(values.extraEnv))
    throw new TypeError('Expected extraEnv array');

values.extraEnv.push({ name: 'NODE_EXTRA_CA_CERTS', value: '/etc/voice-ca/ca.crt' });

values.volumes = [{ name: 'voice-ca', configMap: { name: 'gaia-voice-ca' } }];

values.volumeMounts = [{ name: 'voice-ca', mountPath: '/etc/voice-ca', readOnly: true }];

process.stdout.write(JSON.stringify(values, null, 2) + '\n');
