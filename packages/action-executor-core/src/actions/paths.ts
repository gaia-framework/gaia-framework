import path from 'node:path';
import fs from 'node:fs/promises';
import { ActionEnvironment, ActionPermissions } from '../types.js';

export type PermissionCategory = keyof Required<ActionPermissions>;

export function normalizeRootDir(rootDir: string): string {
  return path.resolve(rootDir);
}

export function normalizeAllowedRoots(env: ActionEnvironment): string[] {
  if (env.allowedRoots?.includes('*')) {
    return ['*'];
  }

  const roots = env.allowedRoots && env.allowedRoots.length > 0
    ? env.allowedRoots
    : [env.rootDir ?? process.cwd()];

  return roots.map(root => normalizeRootDir(root));
}

export function isUnrestricted(env: ActionEnvironment): boolean {
  return normalizeAllowedRoots(env).includes('*');
}

export function assertPermission(env: ActionEnvironment, permission: PermissionCategory): void {
  if (env.permissions?.[permission] === false) {
    throw new Error(`Local agent permission denied for ${permission} actions`);
  }
}

function isInsideAllowedRoots(resolvedPath: string, roots: string[]): boolean {
  return roots.some((root) => {
    const relative = path.relative(root, resolvedPath);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
}

function assertInsideAllowedRoots(resolvedPath: string, roots: string[]): void {
  if (roots.includes('*')) {
    return;
  }

  if (!isInsideAllowedRoots(resolvedPath, roots)) {
    throw new Error('Path escapes allowed local agent roots');
  }
}

async function resolveThroughExistingParent(targetPath: string): Promise<string> {
  const missingSegments: string[] = [];
  let current = targetPath;

  while (true) {
    try {
      const canonicalParent = await fs.realpath(current);
      missingSegments.reverse();
      return path.resolve(canonicalParent, ...missingSegments);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }

      const parent = path.dirname(current);
      if (parent === current) {
        throw error;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

async function canonicalAllowedRoots(roots: string[]): Promise<string[]> {
  if (roots.includes('*')) {
    return roots;
  }
  return Promise.all(roots.map(root => fs.realpath(root)));
}

export function getWorkingDirectory(env: ActionEnvironment): string {
  const roots = normalizeAllowedRoots(env);
  if (env.workingDirectory) {
    const resolved = path.resolve(env.workingDirectory);
    assertInsideAllowedRoots(resolved, roots);
    return resolved;
  }

  if (env.currentDir) {
    const baseRoot = roots[0] === '*' ? (env.rootDir ?? process.cwd()) : roots[0];
    const resolved = path.resolve(baseRoot, env.currentDir);
    assertInsideAllowedRoots(resolved, roots);
    return resolved;
  }

  if (env.rootDir) {
    const resolved = path.resolve(env.rootDir);
    assertInsideAllowedRoots(resolved, roots);
    return resolved;
  }

  return roots[0] === '*' ? process.cwd() : roots[0];
}

export function safeWorkspacePath(userPath: string | undefined, env: ActionEnvironment): string {
  const roots = normalizeAllowedRoots(env);
  const baseDir = getWorkingDirectory(env);
  const relativePath = userPath && userPath.trim() !== '' ? userPath : '.';
  const resolvedPath = path.resolve(baseDir, relativePath);

  assertInsideAllowedRoots(resolvedPath, roots);

  return resolvedPath;
}

export async function safeWorkspacePathCanonical(userPath: string | undefined, env: ActionEnvironment): Promise<string> {
  const lexicalPath = safeWorkspacePath(userPath, env);
  const roots = normalizeAllowedRoots(env);
  if (!roots.includes('*')) {
    const [canonicalPath, canonicalRoots] = await Promise.all([
      resolveThroughExistingParent(lexicalPath),
      canonicalAllowedRoots(roots),
    ]);
    assertInsideAllowedRoots(canonicalPath, canonicalRoots);
  }
  return lexicalPath;
}
