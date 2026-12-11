import assert from 'node:assert/strict';
import sinon from 'sinon';
import { createAvailabilityRequest } from '../../base/ToolAvailabilityRequest.js';
import { MemoryTool } from './MemoryTool.js';
import type { MemoryToolService } from './MemoryToolService.js';
import type { AdaptiveIdentityService } from '../../../../../application/services/identity/AdaptiveIdentityService.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../../domain/models/projects/ContextScope.js';

describe('Identity tools in a conversation', () => {
  it('exposes only permitted tools and resolves the participating identity once per catalog lookup', async () => {
    const runtime = sinon.stub();
    const memory = new MemoryTool({} as MemoryToolService, { runtime } as unknown as AdaptiveIdentityService);
    const request = () => createAvailabilityRequest('owner', 'chat', PERSONAL_CONTEXT_SCOPE);
    assert.equal(await memory.isAvailableForUser('create_memory', 'owner'), true);
    assert.equal(await memory.isAvailableForUser('get_self_memory', 'owner'), false);
    assert.equal(
      await memory.isAvailableForUser(
        'get_self_memory',
        'owner',
        createAvailabilityRequest('owner', 'chat', { ...PERSONAL_CONTEXT_SCOPE, fresh: true }),
      ),
      false,
    );
    sinon.assert.notCalled(runtime);
    runtime.resolves(undefined);
    assert.equal(await memory.isAvailableForUser('search_self_memories', 'owner', request()), false);
    runtime.resolves({ settings: { mode: 'use', learningAvailable: true } });
    const read = request();
    assert.equal(await memory.isAvailableForUser('get_self_memory', 'owner', read), true);
    assert.equal(await memory.isAvailableForUser('propose_self_memory', 'owner', read), false);
    sinon.assert.calledTwice(runtime);
    runtime.resolves({ settings: { mode: 'learn', learningAvailable: true, shadow: false } });
    assert.equal(await memory.isAvailableForUser('propose_self_memory', 'owner', request()), true);
    runtime.resolves({ settings: { mode: 'learn', learningAvailable: true, shadow: true } });
    assert.equal(await memory.isAvailableForUser('propose_self_memory', 'owner', request()), false);
  });
});
