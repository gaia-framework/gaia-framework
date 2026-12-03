import assert from 'node:assert/strict';
import { createConfigServiceFromFiles } from '../../../src/config/config.js';
import type { Run } from '../../../src/core/domain/models/runs/Run.js';
import type { RunRepository } from '../../../src/core/domain/ports/repositories/runs/RunRepository.js';
import CoreTypes from '../../../src/core/infrastructure/di/types.js';
import type { RunDao } from '../../../src/core/infrastructure/persistence/dao/RunDao.js';
import { createContainer } from '../../../src/infrastructure/di/inversify.config.js';
import type { RunLifecycleLookup } from '../../../src/shared/application/services/runs/RunLifecycleLookup.js';
import { SharedTypes } from '../../../src/shared/di/types.js';

describe('owner-bound Run lifecycle lookup', () => {
  const run: Run = {
    id: 'run', userId: 'owner', conversationId: 'chat', triggerMessageId: 'message', engineType: 'native',
    status: 'running', statusDetail: 'waiting_for_approval', createdAt: new Date(), updatedAt: new Date(),
  };
  const state = {
    conversationId: run.conversationId, status: run.status, statusDetail: run.statusDetail, cancelRequestedAt: undefined,
  };

  for (const binding of [CoreTypes.RunRepository, CoreTypes.RunDao]) {
    it(`preserves owner filtering for a replacement ${String(binding)} without a lifecycle projection`, async () => {
      const container = createContainer(createConfigServiceFromFiles());
      const ids: string[] = [];
      const legacy: Pick<RunRepository, 'getById'> = {
        async getById(id) {
          ids.push(id);
          return id === run.id ? run : null;
        },
      };
      container.rebind<Pick<RunDao, 'getById'>>(binding).toConstantValue(legacy);
      const lookup = container.get<RunLifecycleLookup>(SharedTypes.RunLifecycleLookup);
      assert.deepEqual(await lookup.getRunState(run.id, run.userId), state);
      assert.equal(await lookup.getRunState(run.id, 'different-owner'), null);
      assert.equal(await lookup.getRunState('removed-run', run.userId), null);
      assert.deepEqual(ids, [run.id, run.id, 'removed-run']);
    });
  }

  it('passes both identifiers through the configured projection and honors its missing result', async () => {
    const container = createContainer(createConfigServiceFromFiles());
    const calls: string[][] = [];
    container.rebind<Pick<RunRepository, 'getRunState' | 'getById'>>(CoreTypes.RunRepository).toConstantValue({
      async getRunState(id, owner) {
        calls.push([id, owner]);
        return id === run.id && owner === run.userId ? state : null;
      },
      async getById() { throw Error('A projected result must not fetch the full Run'); },
    });
    const lookup = container.get<RunLifecycleLookup>(SharedTypes.RunLifecycleLookup);
    assert.deepEqual(await lookup.getRunState(run.id, run.userId), state);
    assert.equal(await lookup.getRunState(run.id, 'different-owner'), null);
    assert.deepEqual(calls, [[run.id, run.userId], [run.id, 'different-owner']]);
  });
});
