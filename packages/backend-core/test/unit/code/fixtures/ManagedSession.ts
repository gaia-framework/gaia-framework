import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { type Task } from '../../../../src/modules/code/domain/Session.js';

export function managedSession() {
  const dir = mkdtempSync(join(tmpdir(), 'gaia-code-test-'));
  const row: Task = {
    id: 'sample',
    owner: 'alice',
    version: 0,
    state: 'running',
    updatedAt: '',
    branch: 'main',
    targetId: 'demo',
    title: 'sample',
    repository: 'sample',
    host: 'managed',
    model: 'test',
    origin: 'private',
    policy: 'v1',
    message: 'running',
    comments: [],
    checkpoints: [],
    history: [],
  };

  function conversationHost() {
    const path = join(dir, 'settings.json');
    const image = 'test@sha256:' + 'a'.repeat(64);
    const grant = {
      id: 'demo',
      name: 'Example',
      source: dir,
      users: ['alice'],
      test: 'true',
      branch: 'main',
    };
    writeFileSync(
      path,
      JSON.stringify({ directory: dir, image, model: row.model, enabled: true, targets: [grant] }),
    );
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    row.state = 'review';
    row.history.push({ prompt: 'Original prompt' });
    const host = new CodeHost(path);
    host.journal.save(row);
    return host;
  }

  function groupFixture() {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    const job = { row, repo: host.repository(row), abort: new AbortController(), side: false };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    const tool = (action: string, content = '', path = '') =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId: 'run',
        args: { action, content, path, revision: '' },
      });
    return { host, tool, job };
  }

  return { dir, row, conversationHost, groupFixture };
}
