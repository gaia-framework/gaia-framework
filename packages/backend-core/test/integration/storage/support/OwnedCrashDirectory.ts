import { lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

/** A worker may reuse only an existing disposable directory created by its test. */
export async function ownedCrashDirectory(argument: string): Promise<string> {
    if (!isAbsolute(argument) || argument.split(/[\\/]/).includes('..'))
        throw new Error('Crash directory must be an absolute, traversal-free path');

    const name = basename(argument);
    if (!/^gaia-upload-crash-[A-Za-z0-9_-]+$/.test(name))
        throw new Error('Crash directory must have the owned disposable prefix');

    const root = await realpath(tmpdir());
    const directory = await realpath(argument);
    const info = await lstat(argument);
    if (!info.isDirectory() || info.isSymbolicLink() || dirname(directory) !== root)
        throw new Error('Crash directory must be a real direct child of the temporary root');

    // Construct the filesystem sink from the canonical root and an allowlisted name.
    return join(root, name);
}
