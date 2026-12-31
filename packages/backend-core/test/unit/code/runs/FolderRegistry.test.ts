import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { FolderRegistry } from '../../../../src/infrastructure/code/workspace/FolderRegistry.js';
import type { Config } from '../../../../src/modules/code/domain/Session.js';
import type { SocketWrapper } from '../../../../src/shared/types/SocketWrapper.js';

function fixture() {
  const device = { owner: 'alice', deviceId: 'desktop', repositoryGroup: 'calendar', label: 'Studio PC' };
  const config: Config = { directory: 'test', targets: [], image: 'test', model: 'test', folderDevices: [device] };
  const registry = new FolderRegistry(() => config.folderDevices);
  const row = {
    name: 'Mobile', branch: 'main', handle: 'mobile', revision: randomUUID(),
    pathHash: 'a'.repeat(64), hasCheck: true,
  };
  return { device, registry, config, row };
}

function connection(userId = 'alice', deviceId = 'desktop') {
  const events = new EventEmitter();
  const socket = {
    userId, deviceId, sessionId: randomUUID(), connectionId: randomUUID(), connectedDeviceConnectionId: randomUUID(),
    on: events.on.bind(events),
  } as unknown as SocketWrapper;
  return { socket, close: () => events.emit('close') };
}

describe('Automatic Code folder registration', () => {
  it('bounds an individual GitHub registration to approved owners and ignores policy supplied by the agent', () => {
    const { config, registry, row } = fixture();
    const { socket, close } = connection();
    const request = { ...row, githubRepository: 'example/desktop', github: { allowMerge: true, credential: 'UNKNOWN' } };
    assert.throws(() => registry.register(socket, [request]));
    config.folderDevices![0].github = { owners: ['Example'], access: 'contribute', paired: true, allowChatDraft: true };
    assert.throws(() => registry.register(socket, [{ ...request, githubRepository: 'other/desktop' }]));
    assert.throws(() => registry.register(socket, [{ ...request, hasCheck: false }]));
    assert.throws(() => registry.register(socket, [{ ...request, githubRepository: 'example/../other' }]));
    assert.throws(() => registry.register(socket, [request, { ...row, handle: 'extra', pathHash: 'c'.repeat(64) }]));
    registry.register(socket, [request]);
    const result = registry.targets(config)[0].github!;
    assert.equal(result.repository, request.githubRepository);
    assert.equal(result.account, true);
    assert.equal(result.allowChatDraft, true);
    assert.equal(result.allowMerge, false);
    assert.equal(result.credential, undefined);
    close();
    assert.deepEqual(registry.targets(config), []);
  });

  it('binds a device to one account and takes publication and grouping policy only from the server', () => {
    const { registry, config, row, device } = fixture();
    const { socket } = connection();
    assert.throws(() => registry.register(connection('bob').socket, [row]));
    assert.throws(() => registry.register(connection('alice', 'phone').socket, [row]));
    assert.throws(() => registry.register(socket, [row, row]));
    assert.throws(() => registry.register(socket, [{ ...row, name: '../mobile' }]));
    assert.throws(() => registry.register(socket, Array(129).fill(row)));
    assert.deepEqual(registry.targets(config), []);
    registry.register(socket, [{ ...row, github: { allowChatDraft: true }, users: ['bob'], repositoryGroup: 'private' }]);
    const [grant] = registry.targets(config);
    assert.equal(grant.github, undefined);
    assert.deepEqual(grant.users, ['alice']);
    assert.equal(grant.repositoryGroup, device.repositoryGroup);
    assert.throws(() => registry.binding('bob', grant.local!));
    assert.throws(() => registry.binding('alice', { ...grant.local!, revision: randomUUID() }));
    config.folderDevices = [{ ...device, repositoryGroup: 'other' }];
    assert.deepEqual(registry.targets(config), []);
    assert.throws(() => registry.binding('alice', grant.local!));
  });

  it('rotates the session key and ignores late closes from a replaced connection', () => {
    const { registry, config, row } = fixture();
    const first = connection();
    const next = connection();
    registry.register(first.socket, [row]);
    const [grant] = registry.targets(config);
    const old = registry.binding('alice', grant.local!).key;
    const key = registry.register(next.socket, [row]);
    assert.deepEqual(old, Buffer.alloc(32));
    first.close();
    const current = registry.binding('alice', grant.local!);
    assert.equal(current.sessionId, next.socket.sessionId);
    assert.equal(current.key.toString('hex'), key);
    assert.deepEqual(registry.targets({ ...config, targets: [grant] }), [grant]);
    registry.register(next.socket, []);
    assert.deepEqual(registry.targets(config), []);
    registry.register(next.socket, [row]);
    next.close();
    assert.deepEqual(registry.targets(config), []);
    assert.throws(() => registry.binding('alice', grant.local!));
  });
});
