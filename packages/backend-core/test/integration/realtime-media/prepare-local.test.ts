import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';
import { parse as parseEnv } from 'dotenv';
import { it as test } from 'mocha';
interface PreparedMediaConfig {
    redis: {
        address: string;
    };
    ws_url?: string;
    api_key?: string;
    api_secret?: string;
    rtc?: {
        force_tcp?: unknown;
    };
    rtc_config?: {
        force_tcp?: unknown;
    };
    keys?: Record<string, string>;
}
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}
function assertMediaConfig(value: unknown): asserts value is PreparedMediaConfig {
    assert(isRecord(value) && isRecord(value.redis) && typeof value.redis.address === 'string');
    for (const field of ['ws_url', 'api_key', 'api_secret'] as const) {
        assert(value[field] === undefined || typeof value[field] === 'string');
    }
    for (const field of ['rtc', 'rtc_config'] as const) {
        assert(value[field] === undefined || isRecord(value[field]));
    }
    assert(value.keys === undefined || (isRecord(value.keys) && Object.values(value.keys).every(key => typeof key === 'string')));
}
function parseMediaConfig(text: string): PreparedMediaConfig {
    const value: unknown = yaml.parse(text);
    assertMediaConfig(value);
    return value;
}
const prepare = fileURLToPath(new URL('../../../../../scripts/realtime-media/prepare-local.ps1', import.meta.url));
const validator = fileURLToPath(new URL('../../../../../scripts/realtime-media/validate-compose.ts', import.meta.url));
const cases = [
    {
        name: 'host',
        switches: [],
        serviceHost: '127.0.0.1',
        redisHost: '127.0.0.1',
        ingressHost: '127.0.0.1',
        ingressRedis: '127.0.0.1'
    },
    {
        name: 'bridge',
        switches: ['-BridgeMode'],
        serviceHost: 'livekit',
        redisHost: 'realtime-media-redis',
        ingressHost: 'livekit',
        ingressRedis: 'realtime-media-redis'
    },
    {
        name: 'windows-host-udp',
        switches: ['-WindowsHostUdp'],
        serviceHost: 'livekit',
        redisHost: 'realtime-media-redis',
        ingressHost: '127.0.0.1',
        ingressRedis: '127.0.0.1'
    },
];
for (const topology of cases) {
    (process.platform === 'win32' ? test : test.skip)('prepares isolated ' + topology.name + ' endpoints in each container network', async function () {
        this.timeout(25000);
        const directory = await mkdtemp(path.join(tmpdir(), 'gaia-media-profile-test-'));
        try {
            execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', prepare,
                '-LanAddress', '127.0.0.1', '-BrowserWebsocketUrl', 'ws://127.0.0.1:7880', '-StagingProvider', 'Azure',
                '-OutputDirectory', directory, ...topology.switches], {
                env: {
                    ...process.env,
                    REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME: 'synthetic-account',
                    REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY: 'synthetic-key'
                },
                windowsHide: true,
                timeout: 20000,
                stdio: 'pipe',
            });
            const load = async (name: string): Promise<PreparedMediaConfig> => parseMediaConfig(await readFile(path.join(directory, 'config', name), 'utf8'));
            const [livekit, ingress, egress] = await Promise.all(['livekit.yaml', 'ingress.yaml', 'egress.yaml'].map(load));
            assert.equal(livekit.redis.address, topology.redisHost + ':6390');
            assert.equal(egress.redis.address, topology.redisHost + ':6390');
            assert.equal(egress.ws_url, 'ws://' + topology.serviceHost + ':7880');
            assert.equal(ingress.redis.address, topology.ingressRedis + ':6390');
            assert.equal(ingress.ws_url, 'ws://' + topology.ingressHost + ':7880');
            assert(livekit.rtc && ingress.rtc_config);
            assert.equal(Boolean(livekit.rtc.force_tcp), topology.name === 'bridge');
            assert.equal(Boolean(ingress.rtc_config.force_tcp), topology.name === 'bridge');
            const env = parseEnv(await readFile(path.join(directory, '.env'), 'utf8'));
            assert.equal(env.REALTIME_MEDIA_TEMP_STORAGE_PROVIDER, 'azure');
            assert.equal(env.REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME, 'synthetic-account');
            assert.equal(env.REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY, 'synthetic-key');
            assert.equal(env.REALTIME_MEDIA_CONFIG_DIR, path.join(directory, 'config').replaceAll('\\', '/'));
            assert.equal(env.REALTIME_MEDIA_API_URL, 'http://127.0.0.1:7880');
            assert.equal(env.REALTIME_MEDIA_WEBSOCKET_URL, 'ws://127.0.0.1:7880');
            assert(livekit.keys);
            const key = Object.keys(livekit.keys)[0];
            assert(ingress.api_key === key && egress.api_key === key && env.REALTIME_MEDIA_API_KEY === key, 'Prepared services share their new isolated key');
            assert(ingress.api_secret === livekit.keys[key] && egress.api_secret === livekit.keys[key] && env.REALTIME_MEDIA_API_SECRET === livekit.keys[key], 'Prepared services share their new isolated secret');

            // Render only: an Azure-prepared profile must also validate the S3 lane,
            // all three network topologies and digest-pinned media repositories.
            if (topology.name === 'host' && process.env.GAIA_TEST_MEDIA_COMPOSE === '1') {
                const result = execFileSync(process.execPath, [validator], {
                    env: { ...process.env, GAIA_REALTIME_MEDIA_ENV_FILE: path.join(directory, '.env') },
                    encoding: 'utf8',
                    windowsHide: true,
                    timeout: 20000,
                    stdio: 'pipe',
                });

                assert.match(result, /Compose topology validation passed/);
            }
        }
        finally {
            assert(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep + 'gaia-media-profile-test-'));
            await rm(directory, { recursive: true, force: true });
        }
    });
}
