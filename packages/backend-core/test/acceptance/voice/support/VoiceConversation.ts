import assert from 'node:assert/strict';

export async function createVoiceConversation(input: {
    base: string;
    headers: Readonly<Record<string, string>>;
    model: string;
}): Promise<string> {
    const response = await fetch(new URL('/api/v1/conversations', input.base), {
        method: 'POST', headers: { ...input.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Disposable voice contract check', model: input.model }),
        signal: AbortSignal.timeout(15000)
    });
    assert.equal(response.status, 200, 'Create disposable conversation');
    const result: unknown = await response.json();
    assert(result && typeof result === 'object', 'Conversation response must be an object');
    const conversation = 'conversation' in result ? result.conversation : result;
    assert(conversation && typeof conversation === 'object' && 'id' in conversation
        && typeof conversation.id === 'string' && conversation.id.length > 0, 'Created conversation ID');
    return conversation.id;
}
