import { expect } from 'chai';
import sinon from 'sinon';
import { RedisUserCacheService } from './RedisUserCacheService.js';
import { User } from '../../domain/models/User.js';
import { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { UserRepositoryImpl } from '../persistence/repositories/UserRepositoryImpl.js';
import { WinstonLoggerService } from '../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';
import { RedisClientManagerImpl } from '../../../../infrastructure/cache/RedisClientManagerImpl.js';

describe('RedisUserCacheService', () => {
  let userRepository: sinon.SinonStubbedInstance<UserRepository>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let redisClientManager: sinon.SinonStubbedInstance<RedisClientManager>;
  let service: RedisUserCacheService;
  let sandbox: sinon.SinonSandbox;
  let redisMock: {
    get: sinon.SinonStub;
    set: sinon.SinonStub;
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userRepository = sandbox.createStubInstance(UserRepositoryImpl);
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    redisClientManager = sandbox.createStubInstance<RedisClientManager>(RedisClientManagerImpl);
    redisMock = {
      get: sandbox.stub(),
      set: sandbox.stub().resolves('OK'),
    };
    redisClientManager.getClient.returns(redisMock as any);

    service = new RedisUserCacheService(userRepository, loggerService, redisClientManager);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('writes users to Redis with a TTL', async () => {
    const user: User = {
      id: 'uuid-1',
      email: undefined,
      status: 'active',
      name: 'Test',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      role: 'user',
      type: 'user'
    };

    await service.setUser('discord:123', user);

    sinon.assert.calledOnceWithExactly(
      redisMock.set,
      'user-cache:discord:123',
      JSON.stringify(user),
      { EX: 3600 }
    );
  });

  it('returns a user from Redis when present', async () => {
    const user: User = {
      id: 'uuid-2',
      email: undefined,
      status: 'active',
      name: 'Cached',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      role: 'user',
      type: 'user'
    };
    redisMock.get.resolves(JSON.stringify(user));

    const result = await service.getUser('456');

    expect(result.id).to.equal(user.id);
    expect(result.name).to.equal(user.name);
    expect(result.status).to.equal(user.status);
    expect(result.role).to.equal(user.role);
    expect(result.type).to.equal(user.type);
    expect(result.createdAt).to.deep.equal(user.createdAt);
    expect(result.updatedAt).to.deep.equal(user.updatedAt);
    sinon.assert.calledOnceWithExactly(redisMock.get, 'user-cache:discord:456');
    sinon.assert.calledWith(loggerService.info, sinon.match('found in cache'));
  });

  it('creates and caches a user when the external identity does not exist', async () => {
    userRepository.resolveExternalUser.callsFake(async (_provider, _id, name) => ({
      id: 'uuid-new',
      email: undefined,
      status: 'active',
      name,
      createdAt: new Date(),
      updatedAt: new Date(),
      role: 'user',
      type: 'user',
    } as User));

    const result = await service.getUser('999', 'NewUser', 'discord');

    expect(result.name).to.equal('NewUser');
    expect(result.status).to.equal('active');
    expect(result.role).to.equal('user');
    sinon.assert.calledOnce(userRepository.resolveExternalUser);
    sinon.assert.calledWith(loggerService.info, sinon.match('added to cache'));
  });

  it('loads from the database and backfills Redis when the identity exists', async () => {
    const user: User = {
      id: 'uuid-3',
      email: undefined,
      status: 'active',
      name: 'DB',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      role: 'user',
      type: 'user'
    };
    redisMock.get.resolves(null);
    userRepository.resolveExternalUser.resolves(user);

    const result = await service.getUser('789');

    expect(result).to.equal(user);
    sinon.assert.calledWith(redisMock.set, 'user-cache:discord:789', JSON.stringify(user), { EX: 3600 });
  });
});
