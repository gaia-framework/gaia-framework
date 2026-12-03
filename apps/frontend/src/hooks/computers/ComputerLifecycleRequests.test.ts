import { describe, expect, it } from 'vitest';
import {
  beginComputerLifecycleRequest, completeComputerLifecycleRequest, computerLifecycleNamespace,
  readComputerLifecycleRequests, type ComputerLifecycleRequest, type ComputerLifecycleStorage
} from './ComputerLifecycleRequests';

function memory(): ComputerLifecycleStorage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; }, key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); }
  };
}
const first = {
  version: 1, ownerId: 'owner', backend: 'https://gaia.example/api/v1',
  computerId: '11d66f36-9ba9-4aa5-8f52-e5c9951f5822', action: 'start',
  operationId: '423914db-fdac-4ba1-afd8-b2b553dfd277'
} satisfies ComputerLifecycleRequest;
describe('original Computer request correlation', () => {
  it('preserves independent original entries and removes only the exact acknowledged operation', () => {
    const storage = memory(), second = { ...first, operationId: 'ccf42488-72cb-4292-bcf3-c3817ee43cc3' };
    beginComputerLifecycleRequest(storage, first);
    beginComputerLifecycleRequest(storage, second);
    expect(readComputerLifecycleRequests(storage, first.ownerId, first.backend)).toEqual([first, second]);
    expect(() => beginComputerLifecycleRequest(storage, { ...first, action: 'delete' })).toThrow(/occupied/);
    completeComputerLifecycleRequest(storage, first);
    expect(readComputerLifecycleRequests(storage, first.ownerId, first.backend)).toEqual([second]);
  });
  it('isolates owner and full backend namespace and refuses credential-bearing addresses', () => {
    const storage = memory();
    beginComputerLifecycleRequest(storage, first);
    expect(readComputerLifecycleRequests(storage, 'other', first.backend)).toEqual([]);
    expect(readComputerLifecycleRequests(storage, first.ownerId, 'https://gaia.example:444/api/v1')).toEqual([]);
    expect(readComputerLifecycleRequests(storage, first.ownerId, 'https://gaia.example/other')).toEqual([]);
    expect(computerLifecycleNamespace('/api/v1', 'https://gaia.example/page')).toBe(first.backend);
    for (const endpoint of ['https://user:secret@gaia.example/api', 'https://gaia.example/api?token=secret', 'https://gaia.example/api#secret']) {
      expect(() => computerLifecycleNamespace(endpoint, first.backend)).toThrow();
    }
  });
  it('refuses quota, readback and corrupt metadata without deleting unknown originals', () => {
    const storage = memory();
    storage.setItem = () => { throw new Error('quota'); };
    expect(() => beginComputerLifecycleRequest(storage, first)).toThrow('quota');
    const changed = memory();
    beginComputerLifecycleRequest(changed, first);
    const key = changed.key(0);
    if (!key) throw new Error('Fixture key absent');
    changed.setItem(key, JSON.stringify({ ...first, unknown: 'retained' }));
    expect(() => readComputerLifecycleRequests(changed, first.ownerId, first.backend)).toThrow();
    expect(changed.getItem(key)).toContain('retained');
    const lost = memory();
    lost.setItem = () => undefined;
    expect(() => beginComputerLifecycleRequest(lost, first)).toThrow(/retained/);
  });
});
