import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

type MediaDownloadModule = Pick<typeof import('../src/services/MediaDownloadService.js'), 'downloadMediaToFile'>;

function assertMediaDownloadModule(value: unknown): asserts value is MediaDownloadModule {
    assert(typeof value === 'object' && value !== null && 'downloadMediaToFile' in value
        && typeof value.downloadMediaToFile === 'function', 'Built media download service must export its typed function');
}

const builtMediaModule: unknown = await import(new URL('../build/services/MediaDownloadService.js', import.meta.url).href);

assertMediaDownloadModule(builtMediaModule);

const { downloadMediaToFile } = builtMediaModule;

test('media downloads are written to an exclusively created protected file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gaia-cli-media-'));
    const path = join(root, 'media.bin');
    try {
        await downloadMediaToFile('https://media.gaia.example/item', path, async () => new Response('media-bytes'));
        assert.equal(await readFile(path, 'utf8'), 'media-bytes');
        if (process.platform !== 'win32')
            assert.equal((await stat(path)).mode & 0o777, 0o600);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('media downloads never overwrite an existing destination', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gaia-cli-media-'));
    const path = join(root, 'media.bin');
    try {
        await writeFile(path, 'existing');
        await assert.rejects(downloadMediaToFile('https://media.gaia.example/item', path, async () => new Response('replacement')));
        assert.equal(await readFile(path, 'utf8'), 'existing');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('interrupted media downloads remove their partial destination', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gaia-cli-media-'));
    const path = join(root, 'media.bin');
    try {
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('partial'));
                controller.error(new Error('connection lost'));
            },
        });
        await assert.rejects(downloadMediaToFile('https://media.gaia.example/item', path, async () => new Response(body)), /connection lost/);
        await assert.rejects(readFile(path));
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
