import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { ContentItem, Message, ToolInvocationContentItem, ToolInvocationDisplayValue } from '../../models/messages/Message.js';
import { projectConversationHistory } from './ConversationHistoryProjection.js';

// Source-only draft: real historical projector, synthetic fixtures, no provider or action execution.
describe('historical GUI displays retain private originals and withhold unsafe delivery', () => {
  const secret = 'synthetic-private-historical-gui-credential';
  const workspaceId = 'e3f13e08-1d67-4a2e-9865-32b9985facaa';
  const safeValue = { status: 'running', runId: workspaceId, version: 1 };
  const unsafe: Array<{ name: string; item: ToolInvocationContentItem }> = [
    { name: 'legacy startup sentence', item: invocation({ displayResult: { value: `Workspace GUI run started: {"vncPassword":"${secret}"}` } }) },
    { name: 'legacy startup object', item: invocation({ displayResult: { value: { runId: workspaceId, vncPassword: secret, hostPort: 5901 } } }) },
    { name: 'password output', item: invocation({ functionName: 'workspace_gui_get_vnc_password', displayResult: { value: { vncPassword: secret } } }) },
    { name: 'failed startup with safe-shaped error value', item: invocation({ status: 'failed', displayResult: { value: safeValue } }) },
    { name: 'cancelled startup with safe-shaped value', item: invocation({ status: 'cancelled', displayResult: { value: safeValue } }) },
    { name: 'executing startup with safe-shaped value', item: invocation({ status: 'executing', displayResult: { value: safeValue } }) },
    { name: 'startup error object', item: invocation({ status: 'failed', displayResult: { value: { error: secret } } }) },
    { name: 'startup with credential in status', item: invocation({ displayResult: { value: { version: 1, runId: workspaceId, status: secret } } }) },
  ];

  for (const fixture of unsafe) {
    it(`withholds ${fixture.name} before historical serialization and optional image discovery`, () => {
      const stored = deepFreeze([assistant(fixture.item)]);
      const before = digest(stored);
      for (const includeImages of [false, true]) {
        const first = projectConversationHistory(stored, [], includeImages);
        const second = projectConversationHistory(stored, [], includeImages);
        assert.deepEqual(second, first);
        const data = record(first[0]);
        assert.deepEqual(data.result, { value: withheld() });
        assert.equal(data.toolInvocationId, fixture.item.toolInvocationId);
        assert.equal(data.toolId, fixture.item.toolId);
        assert.equal(data.functionName, fixture.item.functionName);
        assert.equal(data.recordedStatus, fixture.item.status);
        assert.deepEqual(data.arguments, fixture.item.displayArguments);
        assert.equal('resultReference' in data, false);
        assert.equal(JSON.stringify(first).includes(secret), false);
        assert.equal(first[0].content.some(item => item.type === 'image'), false);
      }
      assert.equal(digest(stored), before);
    });
  }

  it('drops GUI result metadata even when the completed startup value itself is strict safe v1', () => {
    const display = { value: safeValue, redactions: [{ path: `$.${secret}`, reason: secret }],
      collapsed: [{ path: '$.value', reason: secret, label: secret }] };
    const item = invocation({ displayResult: display });
    const stored = deepFreeze([assistant(item)]);
    const before = digest(stored);
    const projected = projectConversationHistory(stored, [], true);
    assert.deepEqual(record(projected[0]).result, { value: safeValue });
    assert.equal(JSON.stringify(projected).includes(secret), false);
    assert.equal(digest(stored), before);
    assert.equal(stored[0].content[0], item);
    assert.deepEqual(display.collapsed, [{ path: '$.value', reason: secret, label: secret }]);
  });

  it('never extracts image IDs or result references from the withheld original GUI wrapper', () => {
    const imageId = 'synthetic-private-image-id';
    const reference = { runId: secret, checkpointId: 'private-checkpoint', providerCallId: 'private-call' };
    const display = { value: { images: [{ type: 'image', mediaId: imageId }], reference, vncPassword: secret } };
    const stored = deepFreeze([assistant(invocation({ displayResult: display }))]);
    const before = digest(stored);
    for (const includeImages of [false, true]) {
      const projected = projectConversationHistory(stored, [], includeImages);
      assert.deepEqual(record(projected[0]).result, { value: withheld() });
      assert.equal('resultReference' in record(projected[0]), false);
      assert.equal(projected[0].content.some(item => item.type === 'image'), false);
      assert.equal(JSON.stringify(projected).includes(imageId), false);
      assert.equal(JSON.stringify(projected).includes(secret), false);
    }
    assert.equal(digest(stored), before);
    assert.equal(display.value.reference, reference);
  });

  it('preserves completed safe v1 value key order, invocation identity, arguments and associated Run facts', () => {
    const item = invocation({ displayResult: { value: safeValue } });
    const stored = deepFreeze([assistant(item)]);
    const before = digest(stored);
    const projected = projectConversationHistory(stored, [{ id: 'earlier-run', resultMessageId: 'assistant-message',
      status: 'completed', statusDetail: undefined }], true);
    const data = record(projected[0]);
    assert.deepEqual(data.result, { value: safeValue });
    assert.equal(JSON.stringify(data.result), JSON.stringify({ value: safeValue }));
    assert.equal(data.messageId, 'assistant-message');
    assert.equal(data.runId, 'earlier-run');
    assert.equal(data.runStatus, 'completed');
    assert.equal(data.toolInvocationId, item.toolInvocationId);
    assert.deepEqual(data.arguments, item.displayArguments);
    assert.equal('resultReference' in data, false);
    assert.equal(digest(stored), before);
  });

  it('keeps a missing GUI result missing and does not change recorded unknown outcome', () => {
    const item = invocation({ status: 'executing' });
    const stored = deepFreeze([assistant(item)]);
    const before = digest(stored);
    const data = record(projectConversationHistory(stored, [], true)[0]);
    assert.equal('result' in data, false);
    assert.equal('resultReference' in data, false);
    assert.equal(data.recordedStatus, 'executing');
    assert.equal(data.outcome, 'unknown; do not infer that the action did not run');
    assert.equal('displayResult' in item, false);
    assert.equal(digest(stored), before);
  });

  it('retains exact ordinary Unicode preview offsets, metadata and existing result reference', () => {
    const reference = { runId: 'earlier-run', checkpointId: 'earlier-checkpoint', providerCallId: 'earlier-call' };
    const display: ToolInvocationDisplayValue = { value: { text: '🙂é'.repeat(20_000), reference },
      redactions: [{ path: '$.token', reason: 'secret_field' }], collapsed: [{ path: '$.text', label: 'Text', reason: 'policy' }] };
    const stored = deepFreeze([assistant(invocation({ functionName: 'ordinary_lookup', displayResult: display }))]);
    const before = digest(stored);
    const data = record(projectConversationHistory(stored)[0]);
    const characters = [...JSON.stringify(display)];
    const preview = data.result as { format: string; truncated: boolean; preview: string; serializedCharacters: number };
    assert.equal(preview.format, 'json');
    assert.equal(preview.truncated, true);
    assert.equal(preview.preview, characters.slice(0, 1_024).join(''));
    assert.equal([...preview.preview].length, 1_024);
    assert.equal(preview.serializedCharacters, characters.length);
    assert.equal(preview.preview.endsWith('\ud83d'), false);
    assert.deepEqual(data.resultReference, reference);
    assert.equal(digest(stored), before);
  });

  it('preserves ordinary secret-looking output and metadata rather than rewriting user text', () => {
    const display = { value: { text: `Workspace GUI run started: {"vncPassword":"${secret}"}` },
      collapsed: [{ path: '$.text', label: secret, reason: 'ordinary_policy' }] };
    const stored = deepFreeze([assistant(invocation({ functionName: 'ordinary_lookup', status: 'failed', displayResult: display }))]);
    const before = digest(stored);
    const data = record(projectConversationHistory(stored)[0]);
    assert.deepEqual(data.result, display);
    assert.equal(data.recordedStatus, 'failed');
    assert.equal(digest(stored), before);
  });

  it('preserves user/system data, assistant text, order and existing ordinary image-edit references', () => {
    const image = { type: 'image' as const, mediaId: 'ordinary-image' };
    const user: Message = { id: 'user', role: 'user', content: [{ type: 'text', text: `Exact user 🙂é\n${secret}` }] };
    const system: Message = { role: 'system', content: [{ type: 'text', text: `System literal ${secret}` }] };
    const ordinary = invocation({ functionName: 'edit_image', displayResult: { value: image } });
    const message = assistant(ordinary);
    message.content.unshift({ type: 'text', text: 'Final answer 🙂é' });
    const stored = deepFreeze([system, user, message]);
    const before = digest(stored);
    const projected = projectConversationHistory(stored, [], true);
    assert.equal(projected[0], system);
    assert.equal(projected[1], user);
    assert.deepEqual(projected.map(value => value.id), [undefined, 'user', 'assistant-message']);
    assert.equal(projected[2].content[0], message.content[0]);
    assert.deepEqual(projected[2].content.filter(value => value.type === 'image'), [image]);
    assert.equal(projected[2].content.filter(value => value.type === 'text' && value.text === '[GAIA image reference: ordinary-image]').length, 1);
    assert.equal(digest(stored), before);
  });

  function invocation(overrides: Partial<ToolInvocationContentItem> = {}): ToolInvocationContentItem {
    return { type: 'tool_invocation', toolInvocationId: 'invocation', contentItemId: 'content-invocation',
      toolId: 'workspaceGui', functionName: 'workspace_gui_run_start', status: 'completed',
      displayArguments: { value: { query: 'visible 🙂é' }, redactions: [], collapsed: [] }, ...overrides };
  }
});

function assistant(item: ToolInvocationContentItem): Message {
  return { id: 'assistant-message', sequence: 7, role: 'assistant', content: [item], timestamp: new Date(0) };
}

function record(message: Message): Record<string, unknown> {
  const historical = message.content.find((item): item is ContentItem & { type: 'text' } => (
    item.type === 'text' && item.text.startsWith('Historical tool activity,')
  ));
  assert.ok(historical);
  return JSON.parse(historical.text.slice(historical.text.indexOf('\n') + 1)) as Record<string, unknown>;
}

function withheld() {
  return { kind: 'tool_result_withheld', code: 'sensitive_tool_result_withheld',
    message: 'GUI connection credential results are withheld from this delivery surface.' };
}

function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
