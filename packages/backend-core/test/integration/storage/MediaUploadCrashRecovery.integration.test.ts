import assert from 'node:assert/strict';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'mocha';
import createKnex from 'knex';
import { completedWorkerOutput } from './support/MediaUploadWorkerProtocol.ts';

type Worker = ChildProcessByStdio<null, Readable, Readable>;

interface RecoveryResult {
    status: string;
    uploadAttempts: number;
    bucket: string;
}

const workerPath = fileURLToPath(new URL('./support/MediaUploadCrashWorker.ts', import.meta.url));

function startWorker(mode: string, directory: string): Worker {
    return spawn(process.execPath, ['--import', 'tsx', workerPath, mode, directory], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) } });
}

function waitForOutput(child: Worker, prefix: string, timeoutMs: number): Promise<string> {
    return new Promise((resolveOutput, reject) => {
        let output = '';
        let errors = '';
        let completed = false;
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('Upload worker output deadline'));
        }, timeoutMs);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            output = (output + chunk).slice(-16384);
            const record = completedWorkerOutput(output, prefix);
            if (record !== undefined) {
                completed = true;
                clearTimeout(timer);
                resolveOutput(record);
            }
        });
        child.stderr.on('data', (chunk: string) => {
            errors = (errors + chunk).slice(-2000);
        });
        child.once('error', error => {
            clearTimeout(timer);
            reject(error);
        });
        child.once('exit', code => {
            clearTimeout(timer);
            if (!completed)
                reject(new Error(`Upload worker exited ${code}: ${errors}`));
        });
    });
}

async function stopWorker(child: Worker): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null)
        return;
    const exit = new Promise<void>(done => child.once('exit', () => done()));
    child.kill('SIGKILL');
    await exit;
}

function parseRecovery(text: string): RecoveryResult {
    const value: unknown = JSON.parse(text);
    assert(typeof value === 'object' && value !== null && 'status' in value && typeof value.status === 'string'
        && 'uploadAttempts' in value && typeof value.uploadAttempts === 'number' && 'bucket' in value && typeof value.bucket === 'string');
    return { status: value.status, uploadAttempts: value.uploadAttempts, bucket: value.bucket };
}

async function listFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = await Promise.all(entries.map(entry => entry.isDirectory() ? listFiles(join(directory, entry.name)) : [join(directory, entry.name)]));
    return files.flat();
}

describe('Filesystem upload intent crash recovery', function () {
    this.timeout(65000);
    for (const boundary of ['before-intent', 'after-intent', 'after-object', 'after-ready']) {
        it(`recovers ${boundary} without duplicate media or stored objects`, async () => {
            const directory = await mkdtemp(join(tmpdir(), 'gaia-upload-crash-'));
            let child: Worker | undefined;
            try {
                child = startWorker(boundary, directory);
                await waitForOutput(child, `GAIA_BOUNDARY:${boundary}`, 20000);
                await stopWorker(child);
                if (boundary !== 'before-intent')
                    await new Promise(done => setTimeout(done, 650));
                child = startWorker('recover', directory);
                const recovered = parseRecovery(await waitForOutput(child, 'GAIA_RESULT:', 30000));
                assert.equal(recovered.status, 'ready');
                assert.equal(recovered.uploadAttempts, boundary === 'before-intent' || boundary === 'after-ready' ? 1 : 2);
                const database = createKnex({ client: 'better-sqlite3', connection: { filename: join(directory, 'gaia.sqlite') }, useNullAsDefault: true });
                try {
                    const counts = await database('media').count<{
                        total: number;
                    }[]>({ total: '*' });
                    assert.equal(counts[0].total, 1);
                }
                finally {
                    await database.destroy();
                }
                assert.equal((await listFiles(join(directory, 'blobs', recovered.bucket))).length, 1);
            }
            finally {
                if (child)
                    await stopWorker(child);
                assert(resolve(directory).startsWith(resolve(tmpdir()) + sep + 'gaia-upload-crash-'));
                await rm(directory, { recursive: true, force: true });
            }
        });
    }
});
