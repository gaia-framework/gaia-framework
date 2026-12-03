import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const yarn = join(root, '.yarn/releases/yarn-4.12.0.cjs');
const packages = ['core-sdk', 'node-sdk', 'browser-sdk'];

test('packed SDKs support external ESM, CommonJS and bundler consumers', { timeout: 240_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-sdk-consumer-'));

  try {
    const dependencies: Record<string, string> = { typescript: '5.9.3', '@types/node': '24.19.2' };

    for (const name of packages) {
      const archive = join(directory, `${name}.tgz`);
      run(root, [yarn, 'workspace', `@gaia-framework/${name}`, 'pack', '--out', archive]);
      dependencies[`@gaia-framework/${name}`] = `file:./${name}.tgz`;
    }

    await writeFile(join(directory, 'package.json'), JSON.stringify({
      private: true, type: 'module', packageManager: 'yarn@4.12.0', dependencies,
      resolutions: { '@gaia-framework/core-sdk': 'file:./core-sdk.tgz' },
    }, null, 2));
    await writeFile(join(directory, 'yarn.lock'), '');
    await writeFile(join(directory, '.yarnrc.yml'), 'nodeLinker: node-modules\nenableGlobalCache: true\n');
    run(directory, [yarn, 'install', '--mode=skip-build']);

    for (const name of packages) {
      const manifest = JSON.parse(await readFile(join(directory, 'node_modules/@gaia-framework', name, 'package.json'), 'utf8'));
      assert(!JSON.stringify(manifest.dependencies ?? {}).includes('workspace:'));
      assert.equal(manifest.license, 'MIT');
      assert.equal(
        await readFile(join(directory, 'node_modules/@gaia-framework', name, 'LICENSE'), 'utf8'),
        await readFile(join(root, 'LICENSE'), 'utf8'),
      );
    }

    const source = `
import { ModelsClient, type Transport } from '@gaia-framework/core-sdk';
import { GaiaFrameworkClient as NodeClient } from '@gaia-framework/node-sdk';
import { GaiaFrameworkClient as BrowserClient } from '@gaia-framework/browser-sdk';
const transport: Transport = { request: async () => new Response('{"models":[]}') };
void new ModelsClient(transport).getModels('llm');
void new NodeClient({ endpoint: 'http://localhost/api/v1' }).models;
void new BrowserClient({ endpoint: 'http://localhost/api/v1' }).models;
`;
    const tsc = resolve(directory, 'node_modules/typescript/bin/tsc');

    for (const [extension, module, resolution] of [
      ['mts', 'NodeNext', 'NodeNext'],
      ['cts', 'NodeNext', 'NodeNext'],
      ['ts', 'ESNext', 'Bundler'],
    ]) {
      const file = `consumer.${extension}`;
      await writeFile(join(directory, file), source);
      run(directory, [tsc, '--noEmit', '--strict', '--skipLibCheck', 'false', '--target', 'ES2022',
        '--lib', 'ES2022,DOM,DOM.Iterable', '--module', module, '--moduleResolution', resolution, file]);
    }

    await writeFile(join(directory, 'node-consumer.mts'), source.split('\n')
      .filter(line => !line.includes('BrowserClient'))
      .join('\n'));
    run(directory, [tsc, '--noEmit', '--strict', '--skipLibCheck', 'false', '--target', 'ES2022',
      '--lib', 'ES2022', '--types', 'node', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'node-consumer.mts']);

    await mkdir(join(directory, 'checks'));

    for (const [extension, loader] of [['js', 'await import'], ['cjs', 'require']]) {
      const file = join(directory, 'checks', `runtime.${extension}`);
      const checks = packages.map(name => `if (typeof (${loader}('@gaia-framework/${name}')).ModelsClient !== 'function') throw Error('${name} exports');`);
      await writeFile(file, checks.join('\n'));
      run(directory, [file]);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function run(cwd: string, args: string[]): void {
  const env: NodeJS.ProcessEnv = { ...process.env, YARN_ENABLE_IMMUTABLE_INSTALLS: 'false', NODE_PATH: '' };

  // Candidate packages are local archives; public third-party installs need no token.
  for (const name of ['NODE_AUTH_TOKEN', 'NPM_AUTH_TOKEN', 'NPM_TOKEN', 'YARN_NPM_AUTH_TOKEN']) {
    delete env[name];
  }

  execFileSync(process.execPath, args, {
    cwd,
    env,
    stdio: 'inherit',
    timeout: 180_000,
  });
}
