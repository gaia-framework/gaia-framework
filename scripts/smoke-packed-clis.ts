import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const repositoryRoot = resolve(import.meta.dirname, '..');
const archives = {
    core: resolve(repositoryRoot, 'gaia-cli-core.tgz'),
    user: resolve(repositoryRoot, 'gaia-cli.tgz'),
    admin: resolve(repositoryRoot, 'gaia-admin-cli.tgz'),
};
const directory = await mkdtemp(join(tmpdir(), 'gaia-packed-clis-'));

try {
    await Promise.all([
        copyFile(archives.core, join(directory, 'gaia-cli-core.tgz')),
        copyFile(archives.user, join(directory, 'gaia-cli.tgz')),
        copyFile(archives.admin, join(directory, 'gaia-admin-cli.tgz')),
    ]);
    const coreLocator = 'file:./gaia-cli-core.tgz';
    await writeFile(join(directory, 'package.json'), `${JSON.stringify({
        private: true,
        packageManager: 'yarn@4.12.0',
        dependencies: {
            '@gaia-framework/cli-core': coreLocator,
            '@gaia-framework/cli': 'file:./gaia-cli.tgz',
            '@gaia-framework/admin-cli': 'file:./gaia-admin-cli.tgz',
        },
        resolutions: {
            '@gaia-framework/cli-core': coreLocator,
        },
    }, null, 2)}\n`);
    await writeFile(join(directory, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
    await writeFile(join(directory, 'yarn.lock'), '');
    await runYarn(['install'], directory);
    await runYarn(['gaia', '--version'], directory);
    await runYarn(['gaia', '--help'], directory);
    await runYarn(['gaia-admin', '--version'], directory);
    await runYarn(['gaia-admin', '--help'], directory);
    process.stdout.write('Packed CLI clean-install smoke passed.\n');
}
finally {
    await rm(directory, { recursive: true, force: true });
}

async function runYarn(args: string[], cwd: string) {
    const corepackEntrypoint = join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'corepack.js');
    const hasBundledCorepack = existsSync(corepackEntrypoint);
    const command = hasBundledCorepack ? process.execPath : 'corepack';
    const commandArguments = hasBundledCorepack
        ? [corepackEntrypoint, 'yarn', ...args]
        : ['yarn', ...args];
    await new Promise<void>((resolvePromise, reject) => {
        const child = spawn(command, commandArguments, {
            cwd,
            stdio: 'inherit',
            windowsHide: true,
        });
        child.once('error', reject);
        child.once('exit', code => code === 0
            ? resolvePromise()
            : reject(new Error(`Yarn ${args.join(' ')} exited with ${code}`)));
    });
}
