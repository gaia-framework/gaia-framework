import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GitExecFile } from './index.js';
import { managedGitArguments, managedGitEnvironment, redactManagedGitOutput } from './ManagedGitCommand.js';

interface CloneInput {
  destination: string;
  repoUrl: string;
  branch?: string;
  credential: { token: string; expiresAt?: string };
  executeGit: GitExecFile;
}

/** The credential-bearing clone is launched outside every workspace Git/config context. */
export async function executeManagedClone(input: CloneInput): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const credential = input.credential;
  if (!credential.token || (credential.expiresAt !== undefined
    && (!Number.isFinite(Date.parse(credential.expiresAt)) || Date.parse(credential.expiresAt) <= Date.now()))) {
    throw new Error('Managed clone credential is invalid or expired');
  }
  const temporary = await mkdtemp(path.join(tmpdir(), 'gaia-managed-clone-'));
  try {
    const templates = path.join(temporary, 'templates');
    await mkdir(templates, { mode: 0o700 });
    const args = [...managedGitArguments(input.repoUrl), 'clone', `--template=${templates}`,
      ...(input.branch ? ['--branch', input.branch] : []), '--', input.repoUrl, input.destination];
    return await new Promise((resolve, reject) => {
      input.executeGit('git', args, { cwd: temporary, env: managedGitEnvironment(credential.token) }, (error, stdout, stderr) => {
        const redact = (value: string) => redactManagedGitOutput(value, credential.token);
        if (error) return reject(new Error(redact(error.message || 'Managed clone failed')));
        resolve({ stdout: redact(stdout || ''), stderr: redact(stderr || ''), exitCode: 0 });
      });
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}