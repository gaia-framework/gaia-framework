import { cp, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

if (process.argv.length !== 2)
  throw new Error('Qualification build output is generated; path arguments are not accepted');

const root = fileURLToPath(new URL('../../../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-build-'));

try {
  await copyFile(join(root, 'apps/workspace-machine-agent/test/authority.Dockerfile'), join(directory, 'Dockerfile'));
  await copyFile(join(root, '.yarn/releases/yarn-4.12.0.cjs'), join(directory, 'yarn.cjs'));
  await cp(join(root, 'apps/workspace-machine-agent/dist'), join(directory, 'dist'), { recursive: true });

  await writeFile(join(directory, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      packageManager: 'yarn@4.12.0',
      dependencies: {
        '@gaia-framework/workspace-machine-protocol': 'file:./protocol.tgz',
        dockerode: '5.0.1',
        ws: '8.22.0',
      },
    }),
  );

  await new Promise<void>((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      [
        '.yarn/releases/yarn-4.12.0.cjs',
        'workspace',
        '@gaia-framework/workspace-machine-protocol',
        'pack',
        '--out',
        join(directory, 'protocol.tgz'),
      ],
      { cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolveRun() : reject(new Error(`Protocol pack exited ${code}`))));
  });
} catch (error) {
  await rm(directory, { recursive: true, force: true });
  throw error;
}

console.log(JSON.stringify({ directory }));
