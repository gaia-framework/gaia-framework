import assert from 'node:assert/strict';

export type CoordinationEvent = { operation: string; runId: string; file?: string; content?: string; passed?: boolean };

export function verifyCoordination(events: CoordinationEvent[], childWorkers: ReadonlyMap<string, string>, parentId: string): void {
  const writes = events.filter(event => event.operation === 'write');

  assert(writes.every(event => childWorkers.has(event.runId)), 'Children must perform all edits');
  const shared = writes.filter(event => event.file === 'shared.json');

  assert.equal(shared.length, 2);
  const editors = new Set(shared.map(event => childWorkers.get(event.runId)));

  assert.equal(editors.size, 2, 'Two distinct workers must edit the shared file');
  const between = events.slice(events.indexOf(shared[0]) + 1, events.indexOf(shared[1]));

  assert(between.some(event => event.operation === 'read' && event.file === 'shared.json'
    && event.runId === shared[1].runId && event.content === shared[0].content), 'Second editor must read the first edit');
  const derived = writes.find(event => event.file === 'derived.json');

  assert(derived);
  assert(!editors.has(childWorkers.get(derived.runId)), 'The dependent assignment must use a third worker');
  for (const file of ['producer.json', 'specialist.json']) {
    const written = writes.find(event => event.file === file);

    assert(written && events.indexOf(written) < events.indexOf(derived));
    assert(events.slice(events.indexOf(written) + 1, events.indexOf(derived)).some(event =>
      event.operation === 'read' && event.file === file && event.runId === derived.runId));
  }
  assert(events.some(event => event.operation === 'validate' && event.runId === parentId && event.passed));
}
