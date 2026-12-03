// Deterministic, isolated acceptance only. No image provider or external request.
import { randomUUID } from 'node:crypto';
import type { LLMProvider } from '../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { ToolInvocationContentItem } from '../../../../src/core/domain/models/messages/Message.js';
import { LLMResponseIncompleteError } from "../../../../src/core/domain/errors/LLMResponseIncompleteError.js";

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQImWP438DwnwGKGv7///8fAEZWCPmkAn2oAAAAAElFTkSuQmCC';
const models = ['native-image-fixture/image-tool-only', 'native-image-fixture/image-continuation-failure'];
export const nativeImageFixtureProvider: LLMProvider = {
    id: 'native-image-fixture',
    getModels: async () => models.map(id => ({ id, providerModel: id, displayName: `Fixture: ${id.split('/')[1]}`,
        provider: 'Acceptance', type: 'llm', maxContextLength: 32768, maxOutputTokens: 2048 })),
    isValidModel: async (model) => models.includes(model),
    getResponse: async () => {
        throw new Error('Use the fixture streaming path');
    },
    async *getResponseStream(options) {
        const item: ToolInvocationContentItem = { type: 'tool_invocation', toolInvocationId: randomUUID(), contentItemId: 'fixture-image-tool',
            toolId: 'image_fixture', functionName: options.model.endsWith('failure') ? 'edit_image' : 'generate_image',
            status: 'completed', displayResult: { value: { images: [{ type: 'image', url: png }] } } };
        yield { event: 'message.tool_invocation.updated', type: 'message.tool_invocation.updated', toolInvocation: item };
        if (options.model.endsWith('failure'))
            throw new LLMResponseIncompleteError('fixture_continuation_failure');
        yield { event: 'message.completed', type: 'message.completed', message: { role: 'assistant', content: [item] } };
    },
};
