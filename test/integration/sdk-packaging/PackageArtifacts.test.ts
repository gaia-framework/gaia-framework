import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { packWorkspace } from './packWorkspace.js';

import { assertDependencyRanges, assertEntryPoints, type PackageManifest } from '../../../scripts/release/archive.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const repositoryUrl = 'https://github.com/gaia-framework/gaia-framework';

function readArchive(archive: string, file: string): string {
  return execFileSync('tar', ['-xOf', archive, `package/${file}`], { encoding: 'utf8' });
}

async function listArchive(archive: string): Promise<Set<string>> {
  const listing = await open(`${archive}.files`, 'wx+');
  try {
    execFileSync('tar', ['-tzf', archive], { stdio: ['ignore', listing.fd, 'inherit'] });
    const entries = new Set<string>();
    for await (const entry of listing.readLines({ start: 0, autoClose: false })) {
      entries.add(entry.replace(/^package\//, ''));
    }
    return entries;
  } finally {
    await listing.close();
  }
}

test('publishable package archives contain entrypoints and assets without repository-only files', { timeout: 360_000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-package-artifacts-'));
  const license = await readFile(join(root, 'LICENSE'), 'utf8');

  try {
    for (const name of (await readdir(join(root, 'packages'))).sort()) {
      const source: PackageManifest = JSON.parse(await readFile(join(root, 'packages', name, 'package.json'), 'utf8'));
      if (source.private) continue;

      await context.test(source.name, async () => {
        const archive = join(directory, `${name}.tgz`);
        await packWorkspace(root, source.name, archive, 180_000);
        const files = await listArchive(archive);
        const manifest: PackageManifest = JSON.parse(readArchive(archive, 'package.json'));
        assert(manifest.description?.trim(), `${name}: description missing`);
        assert.equal(manifest.license, 'MIT');
        assert.equal(readArchive(archive, 'LICENSE'), license);
        assert(files.has('README.md'), `${name}: README missing`);
        const readme = readArchive(archive, 'README.md');
        assert.doesNotMatch(readme, /\]\(\.\.\//, `${name}: README link escapes the package`);
        assert.doesNotMatch(readme, /docs\/engineering\//, `${name}: README links to private engineering records`);
        assert.doesNotMatch(readme, /github\.com\/hjo12\/gaia-framework(?:[\/#.)]|$)/, `${name}: README links to the original personal repository`);
        assert.deepEqual(manifest.repository, { type: 'git', url: `git+${repositoryUrl}.git`, directory: `packages/${name}` });
        assert.equal(manifest.homepage, `${repositoryUrl}/tree/develop/packages/${name}#readme`);
        assert.deepEqual(manifest.bugs, { url: `${repositoryUrl}/issues` });
        assertEntryPoints(manifest, files);
        assertDependencyRanges(manifest);

        for (const file of files) {
          assert(!/(?:\.(?:test|spec)\.|\.tsbuildinfo$|(?:^|\/)(?:test|tests|journal|engineering|node_modules)\/|(?:^|\/)(?:JOURNAL|AGENTS)\.md$|(?:^|\/)\.env$)/i.test(file), `${name}: unwanted ${file}`);
        }

        if (name === 'backend-core') {
          assert.deepEqual(manifest.bin, {
            'gaia-backend': 'bin/gaia-backend.js',
            'gaia-recovery': './build/src/modules/workspaces/infrastructure/recovery/operator/RunRecoveryDeployment.js',
          });
          assert(files.has('build/knexfile.js'));
          assert(files.has('build/src/infrastructure/workers/voice/worker.js'));
          assert(files.has('resources/prompts/code-review-agent.md'));
          assert(![...files].some(file => file.startsWith('build/scripts/')));
        }
        if (name === 'device-runtime-cli') {
          assert([...files].some(file => file.startsWith('templates/')));
        }
        if (name === 'voice-media-runtime') assert(files.has('NOTICE.md'));
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
