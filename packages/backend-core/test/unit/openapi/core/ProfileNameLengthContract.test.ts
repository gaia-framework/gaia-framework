import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { UserServiceImpl } from '../../../../src/modules/user/domain/services/UserServiceImpl.js';
import type { User } from '../../../../src/modules/user/domain/models/User.js';
import { UserRepositoryImpl } from '../../../../src/modules/user/infrastructure/persistence/repositories/UserRepositoryImpl.js';
import { UpdateProfileRequestSchema } from '../../../../src/modules/user/infrastructure/api/v1/requests/UpdateProfileRequestSchema.js';

function unused<T>(): T {
  return new Proxy({}, {
    get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); },
  }) as T;
}

describe('Profile name length contract', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('describes the domain UTF-16 limit in addition to the Zod code-point validation', async () => {
    const repository = sandbox.createStubInstance(UserRepositoryImpl);
    const time = new Date('2026-10-28T00:00:00.000Z');
    const user: User = { id: 'owner', name: 'Previous name', role: 'user', type: 'user', status: 'active', createdAt: time, updatedAt: time };
    repository.findByUserId.resolves(user);
    const service = new UserServiceImpl(repository, unused(), unused(), unused(), unused(), unused(), unused(), unused(),
      unused(), unused(), unused(), unused(), unused(), unused(), unused(), unused());

    const accepted = ` ${'😀'.repeat(60)} `;
    const rejected = '😀'.repeat(61);
    assert(UpdateProfileRequestSchema.safeParse({ name: accepted }).success);
    assert(UpdateProfileRequestSchema.safeParse({ name: rejected }).success);
    assert.equal((await service.updateProfileName(user.id, accepted)).name, accepted.trim());
    sinon.assert.calledOnce(repository.save);
    repository.save.resetHistory();
    await assert.rejects(service.updateProfileName(user.id, rejected), /Name must be 120 characters or fewer/);
    sinon.assert.notCalled(repository.save);

    const request = createGaiaOpenApiDocument().paths!['/api/v1/users/me/profile']!.patch!.requestBody;
    assert(request && 'content' in request);
    const media = request.content['application/json'];
    assert(media && !('$ref' in media));
    const schema = media.schema as { properties: { name: { description: string; pattern: string } } };
    assert.match(schema.properties.name.description, /120 UTF-16 code units/);
    assert.match(schema.properties.name.description, /Unicode code points/);
    assert(new RegExp(schema.properties.name.pattern, 'u').test(accepted));
  });
});
