import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { nativeImageFixtureProvider } from './support/NativeImageFixtureProvider.ts';
import { LLMResponseIncompleteError } from '../../../src/core/domain/errors/LLMResponseIncompleteError.js';

describe('Synthetic native image continuation', () => {
    it('emits a completed image tool and terminal assistant message', async () => {
        assert(nativeImageFixtureProvider.getResponseStream);
        const events = [];
        for await (const event of nativeImageFixtureProvider.getResponseStream({ model: 'native-image-fixture/image-tool-only', messages: [], userId: 'fixture-user' }))
            events.push(event);
        assert.equal(events.length, 2);
        assert('toolInvocation' in events[0]);
        assert.equal(events[0].toolInvocation.status, 'completed');
        assert.equal(events[0].toolInvocation.functionName, 'generate_image');
        assert.equal(events[1].type, 'message.completed');
    });
    it('retains the image tool before a continuation failure without inventing completion', async () => {
        assert(nativeImageFixtureProvider.getResponseStream);
        const iterator = nativeImageFixtureProvider.getResponseStream({ model: 'native-image-fixture/image-continuation-failure', messages: [], userId: 'fixture-user' });
        const first = await iterator.next();
        assert(!first.done && 'toolInvocation' in first.value);
        assert.equal(first.value.toolInvocation.functionName, 'edit_image');
        await assert.rejects(iterator.next(), LLMResponseIncompleteError);
    });
});
