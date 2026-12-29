import { compile } from '../native/compile.ts';
import { build, transform } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Bundle the framework's actual desktop protocol. Only this developer step
// needs the repository and its installed workspace dependencies.
async function main() {
  const [folder, ...extra] = process.argv.slice(2);
  if (!folder?.trim() || extra.length) throw new Error('Specify one new output folder.');
  const { outputFiles } = await build({
    // Resolve the workspace's node_modules even inside an unrelated parent Yarn PnP project.
    absWorkingDir: parse(fileURLToPath(import.meta.url)).root,
    entryPoints: [fileURLToPath(new URL('demo.ts', import.meta.url))],
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    write: false,
  });
  // Strip build-machine path comments while preserving readable, inspectable source.
  const bundle = await transform(outputFiles[0].contents, { legalComments: 'inline', target: 'node24' });
  const source = (path: string) => readFile(new URL(path, import.meta.url));
  const backend = createRequire(new URL('../../../../packages/backend-core/package.json', import.meta.url));
  const zod = join(dirname(backend.resolve('zod/package.json')), 'LICENSE');
  const files = {
    'demo.mjs': bundle.code,
    'README.md': await source('../../docs/chrome-store/demo.md'),
    LICENSE: (await source('../../LICENSE')) + '\n\nZod\n\n' + (await readFile(zod, 'utf8')),
    'native/configuration.mjs': await compile(new URL('../native/configuration.mts', import.meta.url)),
    'native/extensions.mjs': await compile(new URL('../native/extensions.mts', import.meta.url)),
    'native/host.mjs': await compile(new URL('../native/host.mts', import.meta.url)),
    'native/register.mjs': await compile(new URL('../native/register.mts', import.meta.url)),
  };
  const root = resolve(folder);
  await mkdir(root, { mode: 0o700 });
  await mkdir(join(root, 'native'), { mode: 0o700 });
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(root, name), bytes, { flag: 'wx', mode: 0o600 });
  }
  console.log('Built the standalone reviewer demo. Open README.md in', root);
}

main().catch((error) => {
  console.error(error.code === 'EEXIST' ? 'Choose a new, empty output path.' : error.message);
  process.exitCode = 1;
});
