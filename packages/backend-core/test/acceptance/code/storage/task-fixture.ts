import type { Task } from '../../../../build/src/modules/code/domain/Session.js';

export function taskFixture(id: string, owner: string): Task {
  return {
    id,
    owner,
    targetId: 'example',
    title: 'Storage fixture',
    repository: 'example',
    branch: 'develop',
    host: 'managed',
    model: 'fixture',
    state: 'running',
    version: 0,
    updatedAt: new Date().toISOString(),
    message: 'start',
    policy: 'fixture',
    comments: [],
    checkpoints: [],
    history: [{ prompt: 'test' }],
  };
}
