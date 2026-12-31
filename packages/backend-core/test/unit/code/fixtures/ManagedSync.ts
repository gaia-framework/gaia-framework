import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Grant } from '../../../../src/modules/code/domain/Session.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSession } from './ManagedSession.js';

// Never resolve git from the fixture checkout or a test-modified PATH.
function git(cwd: string, ...args: string[]) {
  const paths = process.platform === 'win32'
    ? ['C:/Program Files/Git/cmd/git.exe', 'C:/Program Files/Git/bin/git.exe']
    : ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'];
  const executable = paths.find(path => existsSync(path));
  if (!executable) throw new Error('Install Git in a standard system location to run the managed sync fixtures.');
  return execFileSync(executable, [
    '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=QA',
    '-c', 'user.email=qa@localhost', '-c', 'commit.gpgSign=false', ...args,
  ], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

export function managedSync(github?: Grant['github']) {
  const { dir, row, conversationHost } = managedSession();
  const host = conversationHost();
  const source = join(dir, 'source');
  const config = host.config();
  const grant: Grant = {
    id: row.targetId, name: 'Calendar', source, branch: 'main', users: [row.owner],
    test: 'true', interactive: true, github,
  };
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...config, targets: [grant] }));
  row.policy = digest(JSON.stringify([config.model, config.image, grant]));
  row.state = 'running';
  row.run = 'run';
  row.actor = 'agent';
  row.branchName = 'feature/calendar';
  const repo = host.repository(row);
  const access = { paired: true, verify: async (): Promise<void> => {} };
  const job = { row, repo, abort: new AbortController(), repositories: access, side: false };
  host['jobs'].set('conversation', job);
  host['jobs'].set(row.id, job);
  const upstream = (...args: string[]) => git(source, ...args);
  const bare = (...args: string[]) => git(join(dir, row.id + '.git'), ...args);
  function advance(path: string, content: string) {
    writeFileSync(join(source, path), content);
    upstream('add', '--', path);
    upstream('commit', '-qm', 'Update ' + path);
    return upstream('rev-parse', 'HEAD');
  }

  async function start() {
    mkdirSync(source);
    upstream('init', '-q', '-b', 'main');
    advance('week.ts', 'original\n');
    await repo.clone();
    host.journal.save(row);
  }

  async function taskCommit(path: string, content: string, revision = 'new') {
    await repo.edit(path, content, revision);
    row.review = await repo.review();
    await repo.commit('Update ' + path);
    host.journal.save(row);
    return row.commitSha;
  }

  function tool(action: string, content = '', path = '', revision = '') {
    return host['executeWorkspace']({
      actor: 'agent', conversation: 'conversation', runId: 'run',
      args: { action, content, path, revision },
    });
  }

  function close() {
    host.journal.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }

  return { start, advance, taskCommit, upstream, bare, host, job, access, row, repo, tool, close };
}
