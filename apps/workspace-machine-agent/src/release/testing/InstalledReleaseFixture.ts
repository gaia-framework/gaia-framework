import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { MachineReleaseTarget } from '../InstalledMachineRelease.js';
import { createMachineAgentReleaseManifest } from '../manifest/createMachineAgentReleaseManifest.js';
import { RELEASE_ENTRYPOINT } from '../manifest/MachineAgentReleaseManifest.js';
import { incomingReleasePath, installedReleasePath, MACHINE_RELEASE_INCOMING, MACHINE_RELEASE_INSTALLED } from '../installation/MachineReleaseStaging.js';

export const nativeReleaseAcceptance = process.platform === 'linux' && process.getuid?.() === 0
  && process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE === 'true';
export const releaseConfigDirectory = '/etc/gaia/workspace-machine-agent';
export const releaseSelectionPath = join(releaseConfigDirectory, 'release.json');
export const candidateSource = `console.log(JSON.stringify({kind:'candidate-entered',pid:process.pid,args:process.argv.slice(2)}));
if (!process.argv.includes('--check')) {
  const keepAlive = setInterval(()=>{},1000);
  process.on('SIGUSR1',()=>console.log(JSON.stringify({kind:'candidate-rotated',pid:process.pid})));
  const stopped = new Promise(resolve=>process.once('SIGTERM',resolve));
  console.log(JSON.stringify({kind:'candidate-ready',pid:process.pid}));
  await stopped;
  clearInterval(keepAlive);
  console.log(JSON.stringify({kind:'candidate-drained',pid:process.pid}));
}
`;

interface Release { root: string; selection: MachineReleaseTarget; }
interface Fixture extends Release { next: Release; alternate: Release; }

async function release(variant: string, bootstrapTools: boolean): Promise<Release> {
  const id = randomUUID(), staging = incomingReleasePath(id), root = installedReleasePath(id);
  await mkdir(dirname(join(staging, RELEASE_ENTRYPOINT)), { recursive: true, mode: 0o755 });
  await writeFile(join(staging, 'apps/workspace-machine-agent/package.json'), '{"type":"module"}', { mode: 0o644 });
  await writeFile(join(staging, RELEASE_ENTRYPOINT), candidateSource + variant, { mode: 0o644 });
  if (bootstrapTools) {
    const tools = join(staging, 'apps/workspace-machine-agent/dist/release');
    await mkdir(tools, { mode: 0o755 });
    for (const name of ['run-selected-release.js', 'select-release.js', 'install-release.js', 'install-bootstrap.js', 'replace-bootstrap.js']) {
      await writeFile(join(tools, name), 'throw Error("Synthetic bootstrap tooling must not execute");\n', { mode: 0o644 });
    }
  }
  const manifest = await createMachineAgentReleaseManifest(id, { architecture: process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64',
    sourceRevision: 'a'.repeat(40), imageId: `sha256:${'b'.repeat(64)}` });
  await rename(staging, root);

  return { root, selection: { version: 1, releaseId: id, manifestSha256: manifest.sha256 } };
}

/** Explicit opt-in suite uses isolated incoming/releases/configuration mounts. */
export async function releaseFixture(run: (value: Fixture) => Promise<void>, bootstrapTools = false): Promise<void> {
  await assertIsolatedReleaseMounts();
  await mkdir(MACHINE_RELEASE_INCOMING, { recursive: true, mode: 0o700 });
  await mkdir(MACHINE_RELEASE_INSTALLED, { recursive: true, mode: 0o700 });
  await mkdir(releaseConfigDirectory, { recursive: true, mode: 0o700 });
  const current = await release('', bootstrapTools), next = await release('\n// next independent payload\n', bootstrapTools);
  const alternate = await release('\n// alternate independent payload\n', bootstrapTools);
  await writeFile(releaseSelectionPath, JSON.stringify(current.selection), { mode: 0o600 });
  let passed = false;
  try {
    await run({ ...current, next, alternate });
    passed = true;
  }
  finally {
    if (passed) {
      await rm(current.root, { recursive: true });
      await rm(next.root, { recursive: true });
      await rm(alternate.root, { recursive: true });
      await rm(releaseSelectionPath, { force: true });
    } else {
      await copyFile(releaseSelectionPath, join(MACHINE_RELEASE_INCOMING, current.selection.releaseId + '-failed-selection.json')).catch(() => undefined);
      console.error(JSON.stringify({ kind: 'failed-installed-release-fixture-retained', releaseId: current.selection.releaseId,
        nextReleaseId: next.selection.releaseId, alternateReleaseId: alternate.selection.releaseId }));
    }
  }
}

async function assertIsolatedReleaseMounts(): Promise<void> {
  const mounts = new Set((await readFile('/proc/self/mountinfo', 'utf8')).trim().split('\n').map(line => line.split(' ')[4]));
  if (!mounts.has('/opt/gaia/workspace-machine-agent') || !mounts.has(releaseConfigDirectory)) {
    throw new Error('Release acceptance requires isolated installed and configuration mounts');
  }
  let configured = true;
  try { await lstat(join(releaseConfigDirectory, 'config.json')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
    configured = false;
  }
  if (configured) throw new Error('Release acceptance requires an empty operator configuration');
}

export function startRelease(args: string[] = ['--check']) {
  return startReleaseCommand('run-selected-release.js', args);
}

export function startReleaseCommand(script: string, args: string[]) {
  const launcher = fileURLToPath(new URL('../' + script, import.meta.url));
  const child = spawn(process.execPath, [launcher, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  const frames: Array<Record<string, unknown>> = [];
  child.stdout.on('data', bytes => { stdout += bytes; });
  child.stderr.on('data', bytes => { stderr += bytes; });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => { frames.push(JSON.parse(line)); });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 15_000);
  const exited = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timeout);
      resolve({ code, stdout, stderr });
    });
  });
  async function waitForFrame(kind: string): Promise<void> {
    if (frames.some(frame => frame.kind === kind)) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        lines.removeListener('line', receive);
        reject(new Error('Release fixture frame timed out'));
      }, 10_000);
      const receive = (line: string) => {
        if (JSON.parse(line).kind !== kind) return;
        clearTimeout(timer);
        lines.removeListener('line', receive);
        resolve();
      };
      lines.on('line', receive);
    });
  }

  return { child, exited, waitForFrame };
}
