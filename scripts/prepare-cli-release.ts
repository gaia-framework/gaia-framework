import { readFile, writeFile } from 'node:fs/promises';

const version = process.argv[2];

if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('Usage: node scripts/prepare-cli-release.ts <semver>');
}

const manifests = [
    'packages/cli-core/package.json',
    'packages/cli/package.json',
    'packages/admin-cli/package.json',
];

for (const path of manifests) {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    manifest.version = version;
    await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

process.stdout.write(`Prepared aligned GAIA CLI packages at ${version}.\n`);
