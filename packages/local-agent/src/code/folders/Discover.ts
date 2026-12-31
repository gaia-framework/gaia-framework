import { lstat, mkdtemp, opendir, rm } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { canonical, commandTempEnv, git, guard } from '../Grant.js';

const excluded = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', '__pycache__']);
const maxDepth = 5;
const maxDirectories = 1024;
const maxEntries = 16000;
const maxProjects = 128;

type Search = {
  root: string;
  worktrees?: string;
  entries: number;
  directories: number;
  projects: string[];
  ignoreDatabase?: string;
};

function bounded(value: number, limit: number) {
  if (value > limit) throw new Error('Too many folders or repositories. Choose a more specific parent folder.');
}

function metadata(file: string) {
  return lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

/** Use Git's own ignore parser without initializing or modifying the chosen folder. */
async function ignoredDirectories(search: Search, children: string[]) {
  if (!search.ignoreDatabase) {
    const temp = commandTempEnv().TEMP;
    const database = await mkdtemp(join(temp, 'ignore-'));
    guard(dirname(database) === temp);
    search.ignoreDatabase = database;
    await git(database, ['init', '-q', '--bare', '--template=']);
  }
  const args = ['--git-dir=' + search.ignoreDatabase, '--work-tree=' + search.root, 'check-ignore', '--no-index', '-z', '--stdin'];
  const paths = children.map((child) => relative(search.root, child).split(sep).join('/') + '/');
  const output = await git(search.root, args, undefined, paths.join('\0') + '\0').catch((error) => {
    if (error.code === 1) return ''; // No ignored paths.
    throw error;
  });
  const ignored = new Set(output.split('\0'));
  return children.filter((_, index) => !ignored.has(paths[index]));
}

async function subdirectories(search: Search, folder: string) {
  const children: string[] = [];
  for await (const item of await opendir(folder)) {
    bounded(++search.entries, maxEntries);
    if (!item.isDirectory() || item.isSymbolicLink()) continue;
    if (item.name.startsWith('.') || excluded.has(item.name.toLowerCase()) || /[\p{Cc}\p{Cf}]/u.test(item.name)) continue;
    const child = join(folder, item.name);
    if (search.worktrees && relative(search.worktrees, child) === '') continue;
    children.push(child);
  }
  return children.sort((left, right) => left.localeCompare(right, 'en'));
}

async function walk(search: Search, folder: string, depth: number, inheritedIgnore: boolean) {
  bounded(++search.directories, maxDirectories);
  await canonical(folder);
  // A malformed marker, submodule, worktree or linked .git is a boundary too.
  const marker = await metadata(join(folder, '.git'));
  if (marker) {
    if (marker.isDirectory() && !marker.isSymbolicLink()) {
      bounded(search.projects.push(folder), maxProjects);
    }
    return;
  }
  if (depth === maxDepth) return;
  // Bare Git stores can sit beside normal checkouts and contain internal worktrees.
  if (await metadata(join(folder, 'HEAD')) && await metadata(join(folder, 'objects'))) return;
  const ignore = await metadata(join(folder, '.gitignore'));
  if (ignore && !ignore.isFile()) return;
  const children = await subdirectories(search, folder);
  const filtered = Boolean(ignore) || inheritedIgnore;
  const candidates = filtered && children.length ? await ignoredDirectories(search, children) : children;
  for (const child of candidates) await walk(search, child, depth + 1, filtered);
}

export async function discoverRepositories(root: string, worktrees?: string) {
  const search: Search = { root, worktrees, directories: 0, entries: 0, projects: [] };
  try {
    await walk(search, root, 0, false);
    return search.projects;
  } finally {
    if (search.ignoreDatabase) await rm(search.ignoreDatabase, { recursive: true, force: true, maxRetries: 3 });
  }
}
