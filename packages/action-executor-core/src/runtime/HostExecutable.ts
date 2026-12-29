import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

const hostTools = ['git', 'docker', 'openssl', 'ssh', 'tar'] as const;
type HostTool = (typeof hostTools)[number];

function defaultDirectories(tool: HostTool) {
  if (process.platform === 'win32') {
    const base = process.env.ProgramFiles || String.raw`C:\Program Files`;
    const system = join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32');
    if (tool === 'ssh') return [join(system, 'OpenSSH')];
    if (tool === 'tar') return [system];
    if (tool === 'openssl') return [join(base, 'OpenSSL-Win64', 'bin'), join(base, 'Git', 'usr', 'bin')];
    return tool === 'git'
      ? [join(base, 'Git', 'cmd')]
      : [join(base, 'Docker', 'Docker', 'resources', 'bin')];
  }
  const dirs = ['/usr/bin', '/usr/local/bin'];
  if (process.platform === 'darwin') {
    dirs.push('/opt/homebrew/bin', '/Applications/Docker.app/Contents/Resources/bin');
  }
  return dirs;
}

function inWorkspace(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function trustedFile(candidate: string, workspace?: string) {
  try {
    if (!existsSync(candidate)) return;
    const file = realpathSync.native(candidate);
    if (workspace && inWorkspace(workspace, file)) return;
    const info = statSync(file);
    if (!info.isFile()) return;
    if (process.platform !== 'win32') {
      if ((info.mode & 0o002) || (statSync(dirname(file)).mode & 0o002)) return;
      accessSync(file, constants.X_OK);
    }
    return file;
  } catch {
    // A missing CLI or stale PATH entry should not hide a later installation.
    return;
  }
}

/** Resolve before changing the child working directory. Never search the checkout or a relative PATH entry. */
export function hostExecutable(tool: HostTool, checkoutRoot?: string): string {
  if (!hostTools.includes(tool)) throw new Error('Unknown host tool');
  const workspace = checkoutRoot && realpathSync.native(checkoutRoot);
  const windows = process.platform === 'win32';
  const name = windows ? tool + '.exe' : tool;
  const directories = (process.env.PATH ?? '').split(delimiter).concat(defaultDirectories(tool));
  for (const entry of new Set(directories)) {
    const directory = windows ? entry.replace(/^"([^"]+)"$/, '$1') : entry;
    if (!isAbsolute(directory) || (windows && !/^[a-z]:[\\/]/i.test(directory))) continue;
    const file = trustedFile(join(directory, name), workspace);
    if (file) return file;
  }
  throw new Error('No suitable ' + tool + ' installation was found');
}
