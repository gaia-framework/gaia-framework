import { createRequire } from 'node:module';
import { copyFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const sdkBoundary = 'src/core/infrastructure/ai/speech/ElevenLabsSdk';

export async function bundleElevenLabsSdk(
  outfile = resolve(packageRoot, `build/${sdkBoundary}.bundle.js`),
) {
  const require = createRequire(import.meta.url);
  const sdk = require('@elevenlabs/elevenlabs-js/package.json') as {
    dependencies: Record<string, string>;
  };
  const result = await build({
    entryPoints: [resolve(packageRoot, `${sdkBoundary}.ts`)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // Preserve SDK transport dependencies and their native/runtime behavior.
    external: Object.keys(sdk.dependencies),
    plugins: [{
      name: 'installed-elevenlabs-sdk',
      setup(context) {
        context.onResolve({ filter: /^@elevenlabs\/elevenlabs-js$/ }, () => ({
          path: require.resolve('@elevenlabs/elevenlabs-js'),
        }));
      },
    }],
    banner: {
      js: "import { createRequire as __gaiaCreateRequire } from 'node:module'; const require = __gaiaCreateRequire(import.meta.url);",
    },
    sourcemap: true,
    legalComments: 'linked',
    metafile: true,
  });

  await copyFile(
    resolve(dirname(require.resolve('@elevenlabs/elevenlabs-js/package.json')), 'LICENSE'),
    `${outfile}.LICENSE.txt`,
  );

  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await bundleElevenLabsSdk();
}
