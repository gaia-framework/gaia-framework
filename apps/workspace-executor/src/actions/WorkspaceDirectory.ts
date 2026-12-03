import path from 'node:path';
import { lstat, realpath, stat } from 'node:fs/promises';

export interface WorkspaceDirectoryOptions {
  allowMissing?: boolean;
}

export async function resolveWorkspaceDirectory(
  root: string,
  value?: string,
  options: WorkspaceDirectoryOptions = {},
): Promise<string> {
  const lexicalRoot = path.resolve(root);
  const candidate = path.resolve(lexicalRoot, value ?? '.');
  assertInsideWorkspace(lexicalRoot, candidate);
  const [canonicalRoot, canonicalCandidate] = await Promise.all([
    realpath(lexicalRoot), resolveThroughExistingParent(candidate),
  ]);
  assertInsideWorkspace(canonicalRoot, canonicalCandidate);
  await assertDirectory(canonicalRoot);
  if (!options.allowMissing) {
    await assertDirectory(canonicalCandidate);
  }

  return canonicalCandidate;
}

function assertInsideWorkspace(root: string, candidate: string): void {
  const relative = path.relative(root, candidate);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Working directory escapes the Workspace root');
  }
}

async function assertDirectory(directory: string): Promise<void> {
  if (!(await stat(directory)).isDirectory()) {
    throw new Error('Working directory must be a directory');
  }
}

async function resolveThroughExistingParent(candidate: string): Promise<string> {
  const missingSegments: string[] = [];
  let current = candidate;
  while (true) {
    try {
      const canonicalParent = await realpath(current);
      await assertDirectory(canonicalParent);
      return path.resolve(canonicalParent, ...missingSegments.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      await assertActuallyMissing(current);
      const parent = path.dirname(current);
      if (parent === current) {
        throw error;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertActuallyMissing(candidate: string): Promise<void> {
  try {
    await lstat(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw error;
  }
  throw new Error('Working directory contains an unresolved filesystem link');
}
