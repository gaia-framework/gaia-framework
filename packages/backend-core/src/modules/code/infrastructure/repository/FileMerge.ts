import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedPath, requireCode, type Grant } from '../../domain/Session.js';

type Git = (args: string[], cwd: string) => Promise<Buffer>;

export const unresolved = (text: string) => /^(?:<{7} Current|\|{7} Base|>{7} Incoming)\r?$/m.test(text);

function plainText(bytes: Buffer) {
  requireCode(
    bytes.length <= 256 * 1024 && !bytes.includes(0) && Buffer.from(bytes.toString()).equals(bytes),
    'Cannot merge binary or large files',
    422,
  );
  return bytes.toString();
}

async function readText(git: Git, cwd: string, ref: string, path: string) {
  const listing = await git(['--literal-pathspecs', 'ls-tree', '-z', ref, '--', path], cwd);
  const match = /^100(?:644|755) blob ([a-f0-9]{40,64})\t/.exec(listing.toString());
  requireCode(match, 'Choose an existing text file present in all three versions', 422);
  return plainText(await git(['cat-file', 'blob', match[1]], cwd));
}

export async function sourceTip(git: Git, grant: Grant) {
  requireCode(
    grant.source && !grant.local && /^[a-zA-Z0-9][\w./-]*$/.test(grant.branch),
    'Source unavailable',
    409,
  );
  const ref = 'refs/heads/' + grant.branch;
  const sha = (await git(['rev-parse', '--verify', ref + '^{commit}'], grant.source)).toString().trim();
  requireCode(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha), 'Invalid target branch', 409);
  return sha;
}

async function combine(ours: string, base: string, theirs: string, env: NodeJS.ProcessEnv) {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-three-way-'));
  try {
    for (const [name, data] of Object.entries({ ours, base, theirs }))
      await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o600 });
    const outcome = await new Promise<{ out: Buffer; conflicts: number }>((resolve, reject) => {
      execFile(
        hostExecutable('git', dir),
        [
          'merge-file',
          '-p',
          '--diff3',
          '-L',
          'Current',
          '-L',
          'Base',
          '-L',
          'Incoming',
          'ours',
          'base',
          'theirs',
        ],
        { cwd: dir, env, windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'buffer' },
        (err, out) => {
          // Git reports the conflict count as its exit status, capped at 127.
          if (
            err &&
            (typeof err.code !== 'number' || err.code < 1 || err.code > 127 || !unresolved(out.toString()))
          )
            return reject(new Error('Merge preview failed'));
          resolve({ out, conflicts: err ? Number(err.code) : 0 });
        },
      );
    });
    return { merged: plainText(outcome.out), conflicts: outcome.conflicts };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function previewMerge(
  git: Git,
  grant: Grant,
  root: string,
  ref: string | undefined,
  file: { path: string; content: string; revision: string },
  env: NodeJS.ProcessEnv,
) {
  requireCode(allowedPath(file.path) && grant.source && ref, 'Missing source file', 409);
  const mergeRevision = await sourceTip(git, grant);
  await git(['merge-base', '--is-ancestor', ref, mergeRevision], grant.source).catch(() =>
    requireCode(false, 'The source branch diverged. Review its history first.', 409),
  );
  const base = await readText(git, root, ref, file.path);
  const theirs = await readText(git, grant.source, mergeRevision, file.path);
  const ours = file.content;
  requireCode(![ours, theirs, base].some(unresolved), 'Resolve existing markers first', 409);
  return {
    path: file.path,
    revision: file.revision,
    base,
    ours,
    theirs,
    mergeRevision,
    ...(await combine(ours, base, theirs, env)),
  };
}
