import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { builtinModules, createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';

interface PackageManifest {
    name: string;
    version: string;
    license?: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    __path?: string;
}

const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);

if (nodeMajor < 24) {
    throw new Error('GAIA CLI release archives require Node.js 24 or newer.');
}

const version = value('--version') ?? 'dev';
const platform = value('--platform') ?? `${process.platform}-${process.arch}`;
const artifactRoot = resolve(value('--output') ?? 'artifacts/clis');
const stagingRoot = join(artifactRoot, `gaia-clis-${version}-${platform}`);
const nodeModules = join(stagingRoot, 'node_modules', '@napi-rs');

await rm(stagingRoot, { recursive: true, force: true });

await mkdir(nodeModules, { recursive: true });

await Promise.all([
    bundle('packages/cli/build/cli.js', join(stagingRoot, 'gaia.mjs')),
    bundle('packages/admin-cli/build/cli.js', join(stagingRoot, 'gaia-admin.mjs')),
]);

const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';

await cp(process.execPath, join(stagingRoot, nodeName));

if (process.platform !== 'win32')
    await chmod(join(stagingRoot, nodeName), 0o755);

await copyKeyringPackages(nodeModules);

await writeLaunchers(stagingRoot, nodeName);

await writeSbom(stagingRoot, version, platform);

const archiveName = process.platform === 'win32'
    ? `${basename(stagingRoot)}.zip`
    : `${basename(stagingRoot)}.tar.gz`;
const archivePath = join(artifactRoot, archiveName);

await mkdir(artifactRoot, { recursive: true });

await rm(archivePath, { force: true });

await runArchive(dirname(stagingRoot), basename(stagingRoot), archivePath);

const digest = createHash('sha256').update(await readFile(archivePath)).digest('hex');

await writeFile(`${archivePath}.sha256`, `${digest}  ${archiveName}\n`);

process.stdout.write(`${archivePath}\n`);

async function bundle(entryPoint: string, outfile: string) {
    await build({
        entryPoints: [entryPoint],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node24',
        define: {
            'process.env.GAIA_CLI_BUNDLED_VERSION': JSON.stringify(version),
        },
        sourcemap: false,
        minify: false,
        external: ['@napi-rs/keyring'],
        banner: {
            js: "import { createRequire as __gaiaCreateRequire } from 'node:module'; const require = __gaiaCreateRequire(import.meta.url);",
        },
        plugins: [{
                name: 'workspace-node-modules',
                setup(buildContext) {
                    buildContext.onResolve({ filter: /^(?:@|#|[^./])/ }, args => {
                        if (args.kind === 'entry-point' || isAbsolute(args.path))
                            return undefined;
                        if (args.path === 'react-devtools-core')
                            return undefined;
                        if (args.path === '@napi-rs/keyring' || args.path.startsWith('@napi-rs/keyring-')) {
                            return { path: args.path, external: true };
                        }
                        if (args.path.startsWith('node:') || builtinModules.includes(args.path)) {
                            return { path: args.path, external: true };
                        }
                        try {
                            const importer = args.importer || resolve(entryPoint);
                            try {
                                return { path: createRequire(importer).resolve(args.path) };
                            }
                            catch {
                                const resolvedPath = resolveImportOnlyPackage(args.path, importer);
                                return resolvedPath ? { path: resolvedPath } : undefined;
                            }
                        }
                        catch {
                            return undefined;
                        }
                    });
                },
            }, {
                name: 'disable-optional-react-devtools',
                setup(buildContext) {
                    buildContext.onResolve({ filter: /^react-devtools-core$/ }, () => ({
                        path: 'react-devtools-core',
                        namespace: 'gaia-optional',
                    }));
                    buildContext.onLoad({ filter: /.*/, namespace: 'gaia-optional' }, () => ({
                        contents: 'export default { initialize() {}, connectToDevTools() {} };',
                        loader: 'js',
                    }));
                },
            }],
    });
    await chmod(outfile, 0o755).catch(() => undefined);
}

async function copyKeyringPackages(destination: string) {
    const sourceRoot = resolve('node_modules/@napi-rs');
    for (const name of await readdir(sourceRoot)) {
        if (name !== 'keyring' && !name.startsWith('keyring-'))
            continue;
        const source = join(sourceRoot, name);
        if (!(await stat(source)).isDirectory())
            continue;
        await cp(source, join(destination, name), { recursive: true });
    }
}

async function writeLaunchers(root: string, nodeName: string) {
    if (process.platform === 'win32') {
        await writeFile(join(root, 'gaia.cmd'), '@echo off\r\n"%~dp0node.exe" "%~dp0gaia.mjs" %*\r\n');
        await writeFile(join(root, 'gaia-admin.cmd'), '@echo off\r\n"%~dp0node.exe" "%~dp0gaia-admin.mjs" %*\r\n');
        return;
    }
    for (const command of ['gaia', 'gaia-admin']) {
        const path = join(root, command);
        await writeFile(path, `#!/bin/sh\nexec "$(dirname "$0")/${nodeName}" "$(dirname "$0")/${command}.mjs" "$@"\n`);
        await chmod(path, 0o755);
    }
}

async function writeSbom(root: string, releaseVersion: string, releasePlatform: string) {
    const manifests = await collectDependencyManifests([
        '@gaia-framework/cli',
        '@gaia-framework/admin-cli',
        '@gaia-framework/cli-core',
    ]);
    const packages = [...manifests.values()].map(manifest => ({
        SPDXID: `SPDXRef-${manifest.name.replace(/[^A-Za-z0-9.-]/g, '-')}-${manifest.version.replace(/[^A-Za-z0-9.-]/g, '-')}`,
        name: manifest.name,
        versionInfo: manifest.version,
        downloadLocation: 'NOASSERTION',
        filesAnalyzed: false,
        licenseConcluded: manifest.license ?? 'NOASSERTION',
        licenseDeclared: manifest.license ?? 'NOASSERTION',
        copyrightText: 'NOASSERTION',
    }));
    packages.push({
        SPDXID: `SPDXRef-Node-${process.version.replace(/[^A-Za-z0-9.-]/g, '-')}`,
        name: 'Node.js runtime',
        versionInfo: process.version,
        downloadLocation: 'https://nodejs.org/',
        filesAnalyzed: false,
        licenseConcluded: 'NOASSERTION',
        licenseDeclared: 'NOASSERTION',
        copyrightText: 'NOASSERTION',
    });
    await writeFile(join(root, 'sbom.spdx.json'), `${JSON.stringify({
        spdxVersion: 'SPDX-2.3',
        dataLicense: 'CC0-1.0',
        SPDXID: 'SPDXRef-DOCUMENT',
        name: `gaia-clis-${releaseVersion}-${releasePlatform}`,
        documentNamespace: `https://gaiaframework.com/spdx/cli/${releaseVersion}/${releasePlatform}`,
        creationInfo: {
            created: new Date().toISOString(),
            creators: ['Tool: GAIA CLI release packager'],
        },
        packages,
        relationships: packages.map(pkg => ({
            spdxElementId: 'SPDXRef-DOCUMENT',
            relationshipType: 'DESCRIBES',
            relatedSpdxElement: pkg.SPDXID,
        })),
    }, null, 2)}\n`);
}

async function collectDependencyManifests(rootNames: string[]) {
    const workspaceManifests = await loadWorkspaceManifests();
    const collected = new Map<string, PackageManifest>();
    const queue = [...rootNames];
    while (queue.length > 0) {
        const name = queue.shift();
        if (!name || collected.has(name))
            continue;
        const manifest = await loadDependencyManifest(name, workspaceManifests);
        if (!manifest)
            continue;
        collected.set(name, manifest);
        queue.push(...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {}));
    }
    return collected;
}

async function loadWorkspaceManifests() {
    const workspaceManifests = new Map<string, PackageManifest>();
    for (const workspaceRoot of ['packages', 'apps']) {
        for (const entry of await readdir(workspaceRoot, { withFileTypes: true })) {
            if (!entry.isDirectory())
                continue;
            const path = join(workspaceRoot, entry.name, 'package.json');
            const manifest = await readJsonManifest(path);
            if (manifest?.name)
                workspaceManifests.set(manifest.name, { ...manifest, __path: path });
        }
    }
    return workspaceManifests;
}

async function loadDependencyManifest(name: string, workspaceManifests: Map<string, PackageManifest>) {
    const workspaceManifest = workspaceManifests.get(name);
    if (workspaceManifest)
        return workspaceManifest;
    return readJsonManifest(join('node_modules', ...name.split('/'), 'package.json'));
}

async function readJsonManifest(path: string): Promise<PackageManifest | undefined> {
    try {
        return JSON.parse(await readFile(path, 'utf8')) as PackageManifest;
    }
    catch {
        // Missing and non-package folders are not part of the archive dependency graph.
        return undefined;
    }
}

async function runArchive(parent: string, folder: string, archive: string) {
    const args = process.platform === 'win32'
        ? ['-a', '-cf', archive, '-C', parent, folder]
        : ['-czf', archive, '-C', parent, folder];
    await new Promise<void>((resolvePromise, reject) => {
        const child = spawn(resolveSystemTar(), args, { stdio: 'inherit', windowsHide: true });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolvePromise() : reject(new Error(`tar exited with ${code}`)));
    });
}

function resolveSystemTar() {
    const candidates = process.platform === 'win32'
        ? [String.raw `C:\Windows\System32\tar.exe`]
        : ['/usr/bin/tar', '/bin/tar'];
    const executable = candidates.find(candidate => existsSync(candidate));
    if (!executable)
        throw new Error('A system tar executable is required to package CLI release archives.');
    return executable;
}

function resolveImportOnlyPackage(specifier: string, importer: string) {
    if (specifier.startsWith('#'))
        return undefined;
    const parts = specifier.split('/');
    const packageName = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    const packageParts = packageName.split('/');
    const packageSubpath = parts.slice(packageParts.length).join('/');
    let current = dirname(importer);
    while (current !== parse(current).root) {
        const packageRoot = join(current, 'node_modules', ...packageParts);
        const manifestPath = join(packageRoot, 'package.json');
        if (existsSync(manifestPath)) {
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
            const exportKey = packageSubpath ? `./${packageSubpath}` : '.';
            const target = selectImportTarget(manifest.exports, exportKey)
                ?? (!packageSubpath ? manifest.module ?? manifest.main ?? './index.js' : `./${packageSubpath}`);
            if (typeof target !== 'string' || !target.startsWith('./'))
                return undefined;
            return resolveExistingModulePath(resolve(packageRoot, target));
        }
        current = dirname(current);
    }
    return undefined;
}

function selectImportTarget(exportsField: unknown, exportKey: string): string | undefined {
    if (typeof exportsField === 'string' || Array.isArray(exportsField)) {
        return exportKey === '.' ? selectConditionalTarget(exportsField) : undefined;
    }
    if (!exportsField || typeof exportsField !== 'object')
        return undefined;
    const selected = Object.hasOwn(exportsField, exportKey) ? (exportsField as Record<string, unknown>)[exportKey] : exportsField;
    return selectConditionalTarget(selected);
}

function selectConditionalTarget(value: unknown): string | undefined {
    if (typeof value === 'string')
        return value;
    if (Array.isArray(value)) {
        for (const candidate of value) {
            const selected = selectConditionalTarget(candidate);
            if (selected)
                return selected;
        }
        return undefined;
    }
    if (!value || typeof value !== 'object')
        return undefined;
    for (const condition of ['import', 'node', 'default']) {
        const selected = selectConditionalTarget((value as Record<string, unknown>)[condition]);
        if (selected)
            return selected;
    }
    return undefined;
}

function resolveExistingModulePath(path: string) {
    for (const candidate of [path, `${path}.js`, `${path}.mjs`, `${path}.cjs`, join(path, 'index.js')]) {
        if (existsSync(candidate))
            return candidate;
    }
    return undefined;
}

function value(name: string) {
    const index = process.argv.indexOf(name);
    return index >= 0 ? process.argv[index + 1] : undefined;
}
