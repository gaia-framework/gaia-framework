import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { it } from 'mocha';
import { ownedCrashDirectory } from './support/OwnedCrashDirectory.ts';

it('confines crash workers to existing owned temporary directories and refuses symlink escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gaia-upload-crash-'));
    const outside = await mkdtemp(join(tmpdir(), 'gaia-crash-policy-'));
    const link = join(tmpdir(), 'gaia-upload-crash-link-' + Date.now());

    try {
        assert.equal(await ownedCrashDirectory(root), root);
        await assert.rejects(ownedCrashDirectory(outside), /owned disposable prefix/);
        await assert.rejects(ownedCrashDirectory(join(root, '..', 'outside')), /owned disposable prefix/);
        await assert.rejects(ownedCrashDirectory(root + sep + '..' + sep + root.split(sep).at(-1)), /traversal-free/);

        const nested = join(root, 'gaia-upload-crash-nested');
        await mkdir(nested);
        await assert.rejects(ownedCrashDirectory(nested), /direct child/);

        await symlink(outside, link, 'junction');
        await assert.rejects(ownedCrashDirectory(link), /real direct child/);
    }
    finally {
        for (const directory of [root, outside, link]) {
            assert(resolve(directory).startsWith(resolve(tmpdir()) + sep));
            await rm(directory, { recursive: true, force: true });
        }
    }
});
