import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AUTONOMOUS_TASK_FILES, createAutonomousTaskVerifierSource, type AutonomousTaskStage } from './AutonomousWorkspaceTask.ts';

export async function dockerCommand(args: string[], stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Disposable Docker command exceeded its 120-second deadline'));
    }, 120_000);
    child.stdout.on('data', chunk => output.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => errors.push(Buffer.from(chunk)));
    child.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', code => {
      clearTimeout(timeout);
      if (code === 0) resolve(Buffer.concat(output).toString('utf8'));
      else reject(new Error(`Disposable Docker command failed (${code}): ${Buffer.concat(errors).toString('utf8').slice(-3000)}`));
    });
    child.stdin.on('error', error => {
      clearTimeout(timeout);
      child.kill('SIGKILL');
      reject(error);
    });
    child.stdin.end(stdin);
  });
}

export async function writableWorkload(runnerId: string): Promise<string> {
  const name = (await dockerCommand(['inspect', '--format', '{{.Name}}', runnerId])).trim().slice(1);
  assert(/^gaia-workspace-[a-f0-9-]{36}-[1-9]\d*$/.test(name));
  const writer = name + '-workload';
  assert.equal((await dockerCommand(['inspect', '--format', '{{index .Config.Labels "org.gaia.workspace.supervisor"}}', writer])).trim(), runnerId);
  return writer;
}

export async function seedAutonomousProject(runnerId: string): Promise<void> {
  await dockerCommand(['exec', '-i', await writableWorkload(runnerId), 'node', '--input-type=module', '-'], `
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const files = ${JSON.stringify(AUTONOMOUS_TASK_FILES)};
for (const [name, contents] of Object.entries(files)) {
  const target = join('/workspace', name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents);
}
`);
}

export async function verifyAutonomousProject(storageId: string, image: string, stage: AutonomousTaskStage) {
  assert(/^gaia-workspace-[a-f0-9-]{36}$/.test(storageId));
  const name = `gaia-autonomous-verifier-${randomUUID()}`;
  try {
    const result = await dockerCommand([
      'run', '--name', name, '-i', '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,mode=1777',
      '--mount', `type=volume,src=${storageId},dst=/workspace,readonly`,
      '--entrypoint', 'node', image, '--input-type=module', '-', '/workspace',
    ], createAutonomousTaskVerifierSource(stage));
    return JSON.parse(result.trim()) as unknown;
  } finally {
    await dockerCommand(['rm', '-f', name]).catch(error => {
      if (!(error instanceof Error) || !error.message.includes(`No such container: ${name}`)) {
        throw new Error(`Could not remove owned verifier container ${name}`, { cause: error });
      }
    });
  }
}

export async function readWorkspaceText(runnerId: string, path: string): Promise<string | undefined> {
  const result = await dockerCommand(['exec', runnerId, 'node', '-e',
    "const fs=require('node:fs');process.stdout.write(JSON.stringify(fs.existsSync(process.argv[1])?fs.readFileSync(process.argv[1],'utf8'):null))", path]);
  return JSON.parse(result) ?? undefined;
}

export async function readRetainedWorkspaceText(storageId: string, image: string, path: string): Promise<string | undefined> {
  assert(/^gaia-workspace-[a-f0-9-]{36}$/.test(storageId));
  const name = `gaia-autonomous-read-${randomUUID()}`;
  try {
    const output = await dockerCommand(['run', '--name', name, '--network', 'none', '--read-only',
      '--mount', `type=volume,src=${storageId},dst=/workspace,readonly`, '--entrypoint', 'node', image, '-e',
      "const fs=require('node:fs');process.stdout.write(JSON.stringify(fs.existsSync(process.argv[1])?fs.readFileSync(process.argv[1],'utf8'):null))", path]);
    return JSON.parse(output) ?? undefined;
  } finally {
    await dockerCommand(['rm', '-f', name]);
  }
}
