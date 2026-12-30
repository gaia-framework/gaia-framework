import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveExecutable } from '../lib/resolve-executable.js';

export const oasdiffVersion = '1.34.1';
export const initialAdoptionBase = '3f464cde85d78644f90412a0726999393b468183';
const initialMainAdoptionBase = '6c549cc5c80b431d8bde84bdadd09dd9570d6be5';

export function isInitialAdoptionBase(base: string): boolean {
  return base === initialAdoptionBase || base === initialMainAdoptionBase;
}

export const serviceDocuments = {
  'code-worker': 'packages/backend-core/build/openapi/code-worker.json',
  'code-tasks': 'packages/backend-core/build/openapi/code-tasks.json',
  openapi: 'packages/backend-core/build/openapi/openapi.json',
  'voice-media-worker': 'packages/backend-core/build/openapi/voice-media-worker.json',
  'worker-health': 'packages/backend-core/build/openapi/worker-health.json',
  'cold-recovery-authority': 'packages/backend-core/build/openapi/cold-recovery-authority.json',
  'cold-recovery-blob': 'packages/backend-core/build/openapi/cold-recovery-blob.json',
  'fcm-preflight': 'apps/backend/build/openapi/fcm-preflight.json',
  'mcp-gateway': 'apps/mcp-gateway/build/openapi/mcp-gateway.json',
  'cli-loopback': 'packages/cli-core/build/openapi/cli-loopback.json',
  'browser-startup': 'apps/workspace-executor/build/openapi/browser-startup.json',
} as const;

/** Replace evidence files atomically; never write through an existing symlink or hard link. */
export function writeComparisonEvidence(file: string, content: string): void {
  const previous = lstatSync(file, { throwIfNoEntry: false });
  if (previous && (!previous.isFile() || previous.nlink > 1))
    throw new Error('Comparison evidence must not replace a link or non-regular file');
  const temporary = join(dirname(file), `.openapi-evidence-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, content, { flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function resolveComparisonBinary(binary: string): string {
  const installed = resolveExecutable('OASDIFF_BINARY', 'oasdiff');
  if (binary !== 'oasdiff' && binary !== installed && binary !== process.env.OASDIFF_BINARY)
    throw new Error('Use the installed oasdiff executable. Configure its trusted location with OASDIFF_BINARY.');
  if (!lstatSync(installed).isFile()) throw new Error('The installed oasdiff executable must be a regular file');
  return installed;
}

function gitBinary(): string {
  return resolveExecutable('GIT_BINARY', 'git');
}

function run(command: string, args: string[], cwd: string, log?: string): string {
  if (!isAbsolute(command)) throw new Error('Commands must resolve to an absolute executable path');
  const result = spawnSync(command, args, {
    cwd,
    shell: false,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: process.env,
  });
  if (log) writeComparisonEvidence(log, `${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}`);
  if (result.error || result.status !== 0)
    throw new Error(
      `${command} ${args[0] ?? ''} failed (${result.status ?? result.error?.message}). See ${log ?? 'command output'}.`,
    );
  return result.stdout;
}

function yarn(root: string, args: string[], log: string): void {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager?: string };
  const version = /^yarn@([\d.]+)(?:\+.*)?$/.exec(manifest.packageManager ?? '')?.[1];
  if (!version) throw new Error('Baseline must pin its own Yarn package manager');
  const binary = join(root, '.yarn/releases', `yarn-${version}.cjs`);
  if (!existsSync(binary)) throw new Error('Baseline must contain its pinned Yarn release');
  run(process.execPath, [binary, ...args], root, log);
}

interface DocumentComparisonOptions {
  baseline: string;
  candidate: string;
  output: string;
  binary: string;
}

function compareServiceDocuments(
  options: DocumentComparisonOptions,
  service: string,
  path: string,
): string | undefined {
  const baseline = join(options.baseline, path);
  const candidate = join(options.candidate, path);
  if (service === 'mcp-gateway' && existsSync(candidate) && !existsSync(baseline) &&
      !existsSync(join(options.baseline, 'apps/mcp-gateway/package.json'))) {
    writeComparisonEvidence(join(options.output, 'mcp-gateway.added.json'), JSON.stringify({ addedService: service }));
    return undefined;
  }
  if (!existsSync(baseline) || !existsSync(candidate))
    throw new Error(`Missing ${service} baseline or candidate; generation may not silently drop service documents`);
  const ignoreFile = join(options.candidate, 'scripts/openapi/ignores', `${service}.txt`);
  const args = ['breaking', baseline, candidate, '--fail-on', 'ERR', '--format', 'json'];
  const settings = { cwd: options.candidate, shell: false, encoding: 'utf8' as const, maxBuffer: 32 * 1024 * 1024 };
  const raw = spawnSync(options.binary, args, settings);
  writeComparisonEvidence(join(options.output, `${service}.breaking-unfiltered.json`), raw.stdout || '[]\n');
  const result = existsSync(ignoreFile)
    ? spawnSync(options.binary, [...args, '--err-ignore', ignoreFile], settings)
    : raw;
  writeComparisonEvidence(join(options.output, `${service}.breaking.json`), result.stdout || '[]\n');
  writeComparisonEvidence(
    join(options.output, `${service}.stderr.log`),
    `${result.stderr ?? ''}${result.error?.message ?? ''}`,
  );
  if (result.error || result.status !== 0)
    return `${service}: compatibility check failed (${result.status ?? result.error?.message})`;
  return undefined;
}

const newContractSources = {
  'code-worker': ['packages/backend-core/src/infrastructure/code/openapi/CodeWorker.openapi.ts'],
  'code-tasks': ['packages/backend-core/src/infrastructure/code/openapi/CodeTasks.openapi.ts'],
  'browser-startup': ['apps/workspace-executor/src/isolated/workload/browser/BrowserStartupPage.openapi.ts'],
  'cold-recovery-authority': [
    'packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/authority/RecoveryColdMachineAuthority.openapi.ts',
    'packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/RecoveryColdMachineAuthority.openapi.ts',
  ],
  'cold-recovery-blob': [
    'packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/azure/AzureBlobRecoveryWriter.openapi.ts',
    'packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/AzureBlobRecoveryWriter.openapi.ts',
  ],
} as const;

function introducedContracts(root: string, base: string): Map<string, string> {
  const introduced = new Map<string, string>();
  for (const [service, sources] of Object.entries(newContractSources)) {
    const path = serviceDocuments[service as keyof typeof newContractSources];
    // A baseline can own the same contract at a previous source location.
    if (run(gitBinary(), ['ls-tree', '-r', '--name-only', '-z', base, '--', ...sources, path], root)) continue;
    const [source] = sources;
    const owner = lstatSync(join(root, source), { throwIfNoEntry: false });
    if (!owner?.isFile() || owner.isSymbolicLink() || owner.nlink !== 1)
      throw new Error(`${service} contract owning source is absent or indirect`);
    if (existsSync(join(root, `scripts/openapi/ignores/${service}.txt`)))
      throw new Error(`A new ${service} contract may not preapprove compatibility ignores`);
    introduced.set(service, source);
  }
  return introduced;
}

export function compareDocuments(options: DocumentComparisonOptions): void {
  compareRegisteredDocuments(options);
}

function compareRegisteredDocuments(options: DocumentComparisonOptions, introduced = new Map<string, string>()): void {
  options = { ...options, binary: resolveComparisonBinary(options.binary) };
  mkdirSync(options.output, { recursive: true });
  const version = run(options.binary, ['--version'], options.candidate).trim();
  const escapedVersion = oasdiffVersion.replaceAll('.', String.raw`\.`);
  if (!new RegExp(String.raw`\b${escapedVersion}\b`).test(version))
    throw new Error(`Expected oasdiff ${oasdiffVersion}, received ${version}`);
  const failures: string[] = [];
  for (const [service, path] of Object.entries(serviceDocuments)) {
    const source = introduced.get(service);
    if (source) {
      if (existsSync(join(options.baseline, source)) || existsSync(join(options.baseline, path)))
        throw new Error(`Baseline generation contradicted the exact ${service} contract absence`);
      continue; // New document: openapi:check validates it; there is no historical contract to compare.
    }
    const failure = compareServiceDocuments(options, service, path);
    if (failure) failures.push(failure);
  }
  if (failures.length) throw new Error(`${failures.join('\n')}\nSee ${options.output} for compatibility evidence.`);
}

/** CLI evidence must remain in a real subdirectory of the candidate checkout. */
export function resolveComparisonOutput(root: string, output: string): string {
  const directory = resolve(root, output);
  const child = relative(resolve(root), directory);
  if (
    !child ||
    child === '..' ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child) ||
    child.split(sep)[0].toLowerCase() === '.git'
  ) {
    throw new Error('Comparison output must be a subdirectory of the candidate checkout outside .git');
  }
  let ancestor = realpathSync(root);
  for (const segment of child.split(sep)) {
    ancestor = join(ancestor, segment);
    if (lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error('Comparison output may not traverse symbolic links or junctions');
  }
  return resolve(realpathSync(root), child);
}

export function removeOwnedBaseline(
  root: string,
  temporaryRoot: string,
  temporary: string,
  baseline: string,
  attached: boolean,
  log: string,
): void {
  if (
    dirname(temporary) !== temporaryRoot ||
    !/^gaia-openapi-baseline-[\dA-Za-z]+$/.test(basename(temporary)) ||
    relative(temporary, baseline) !== 'checkout' ||
    lstatSync(temporary).isSymbolicLink() ||
    realpathSync(temporary) !== temporary
  ) {
    throw new Error('Refusing to remove a baseline directory outside the owned temporary location');
  }
  if (existsSync(baseline) && lstatSync(baseline).isSymbolicLink())
    throw new Error('Refusing to remove a symbolic-link baseline checkout');
  if (attached) {
    // Immutable baseline dependencies can exceed MAX_PATH on Windows. Scope the
    // Git override to this owned removal; never change repository/global config.
    const configuration = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
    run(gitBinary(), [...configuration, 'worktree', 'remove', '--force', baseline], root, log);
  }
  rmSync(temporary, { recursive: true, force: true });
}

export function compareAgainstBase(options: { root: string; base: string; output: string; binary: string }): void {
  if (options.base.length !== 40 || !/^[a-f0-9]{40}$/.test(options.base)) throw new Error('--base must be the exact 40-character target commit SHA');
  const output = resolveComparisonOutput(options.root, options.output);
  mkdirSync(output, { recursive: true });
  for (const [service, path] of Object.entries(serviceDocuments))
    if (!existsSync(join(options.root, path))) throw new Error(`Generate the ${service} candidate before comparison`);
  // Batch mode reads the requested object name as data and returns its canonical ID and type.
  const lookup = spawnSync(gitBinary(), ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    cwd: options.root,
    input: options.base + '\n',
    encoding: 'utf8',
    shell: false,
  });
  const resolvedBase = /^([a-f0-9]{40}) commit$/.exec(lookup.stdout?.trim() ?? '')?.[1];
  if (lookup.error || lookup.status !== 0 || !resolvedBase || resolvedBase !== options.base)
    throw new Error('Baseline commit did not resolve exactly');
  const candidate = run(gitBinary(), ['rev-parse', 'HEAD'], options.root).trim();
  const generator = spawnSync(gitBinary(), ['cat-file', '-e', `${resolvedBase}:scripts/openapi/generate.ts`], {
    cwd: options.root,
    encoding: 'utf8',
  });
  if (generator.status !== 0) {
    if (!isInitialAdoptionBase(resolvedBase))
      throw new Error(
        `Missing baseline generator at ${resolvedBase}. Only explicitly approved initial adoption commits may omit it.`,
      );
    if (
      Object.keys(serviceDocuments).some((service) =>
        existsSync(join(options.root, 'scripts/openapi/ignores', `${service}.txt`)),
      )
    )
      throw new Error('Initial adoption cannot preapprove ignore files without a baseline finding');
    writeComparisonEvidence(
      join(output, 'comparison.json'),
      JSON.stringify(
        {
          base: resolvedBase,
          candidate,
          adoption: true,
          reason: 'Initial contract adoption; this exact base predates the generator.',
          services: Object.keys(serviceDocuments),
        },
        null,
        2,
      ),
    );
    console.log(
      `Initial OpenAPI adoption against ${resolvedBase}; validated candidate artifacts establish the baseline.`,
    );
    return;
  }
  const introduced = introducedContracts(options.root, resolvedBase);
  const temporaryRoot = realpathSync(tmpdir());
  const temporary = mkdtempSync(join(temporaryRoot, 'gaia-openapi-baseline-'));
  const baseline = join(temporary, 'checkout');
  let attached = false;
  const failures: unknown[] = [];
  try {
    run(
      gitBinary(),
      ['worktree', 'add', '--detach', baseline, resolvedBase],
      options.root,
      join(output, 'base-checkout.log'),
    );
    attached = true;
    // Each side resolves its own immutable lockfile. Never expose candidate node_modules through NODE_PATH.
    if (process.env.NODE_PATH) throw new Error('Unset NODE_PATH before generating an isolated baseline');
    yarn(baseline, ['install', '--immutable', '--mode=skip-build'], join(output, 'base-install.log'));
    // The capacity schemas import this workspace's compiled entry point. Older baselines predate the workspace.
    if (existsSync(join(baseline, 'packages/workspace-machine-protocol/package.json'))) {
      yarn(baseline, ['workspace', '@gaia-framework/workspace-machine-protocol', 'build'], join(output, 'base-protocol-build.log'));
    }
    yarn(baseline, ['openapi:generate'], join(output, 'base-generation.log'));
    compareRegisteredDocuments({ baseline, candidate: options.root, output, binary: options.binary }, introduced);
    writeComparisonEvidence(
      join(output, 'comparison.json'),
      JSON.stringify(
        {
          base: resolvedBase,
          candidate,
          adoption: false,
          introduced: [...introduced.keys()],
          oasdiff: oasdiffVersion,
          services: Object.keys(serviceDocuments),
          ignoreFiles: Object.keys(serviceDocuments)
            .map((service) => `scripts/openapi/ignores/${service}.txt`)
            .filter((file) => existsSync(join(options.root, file))),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    failures.push(error);
  }
  try {
    removeOwnedBaseline(options.root, temporaryRoot, temporary, baseline, attached, join(output, 'base-cleanup.log'));
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Baseline comparison and cleanup both failed');
}

function main(): void {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      output: { type: 'string', default: 'artifacts/openapi' },
      oasdiff: { type: 'string' },
    },
  });
  if (!values.base)
    throw new Error(
      'Usage: node --import tsx scripts/openapi/compare.ts --base <exact-target-sha> [--output artifacts/openapi]',
    );
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const output = join(root, 'artifacts', 'openapi');
  if (resolve(root, values.output) !== output) throw new Error('Comparison reports are written to artifacts/openapi.');
  const binary = values.oasdiff === undefined ? 'oasdiff' : resolveComparisonBinary(values.oasdiff);
  compareAgainstBase({ root, base: values.base, output, binary });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
