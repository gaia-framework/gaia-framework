import type { ToolSelectionCatalog } from '../../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import assert from 'node:assert/strict';
import { VoiceToolSelection } from './VoiceToolSelection.js';
import { VoiceSessionCommandSchema } from '../../../../infrastructure/api/v1/requests/voice/VoiceSessionCommandSchema.js';

describe('Voice call tool selection', () => {
  it('accepts an explicit boolean child review capability while retaining legacy configurations', () => {
    const command = { version: 1, id: 'configure', type: 'voice.session.configure',
      payload: { conversationId: 'conversation', modelId: 'live' } };
    assert(VoiceSessionCommandSchema.safeParse(command).success);
    for (const subagents of [true, false])
      assert(VoiceSessionCommandSchema.safeParse({ ...command, payload: { ...command.payload,
        clientCapabilities: { transports: ['websocket'], subagents } } }).success);
    assert(!VoiceSessionCommandSchema.safeParse({ ...command, payload: { ...command.payload,
      clientCapabilities: { transports: ['websocket'], subagents: 'true' } } }).success);
  });

  it('validates the optional per-call delegation mode on the wire', () => {
    const configure = (delegationMode: unknown) => VoiceSessionCommandSchema.safeParse({
      version: 1, id: 'configure', type: 'voice.session.configure',
      payload: { conversationId: 'conversation', modelId: 'live', delegationMode }
    }).success;

    for (const mode of [undefined, 'client', 'responses']) assert(configure(mode));
    for (const value of [null, 'auto', '']) assert.equal(configure(value), false);
  });

  it('accepts image-only call input while rejecting an empty message', () => {
    const command = {
      version: 1,
      id: 'image',
      sessionId: 'session',
      epoch: 1,
      generation: 1,
      type: 'voice.input.text'
    };
    assert(VoiceSessionCommandSchema.safeParse({ ...command, payload: { text: '', imageMediaIds: ['image'] } }).success);
    assert(!VoiceSessionCommandSchema.safeParse({ ...command, payload: { text: '  ', imageMediaIds: [] } }).success);
  });

  const policy = new VoiceToolSelection({ names: () => new Set(['web_search_preview', 'memory']) });

  it('distinguishes inheritance from explicit tool disabling and copies a normalized selection', () => {
    assert.equal(policy.resolve(), undefined);
    assert.equal(policy.resolve(null), undefined);
    assert.deepEqual(policy.resolve([]), []);

    const selected = [{ name: 'web_search_preview' }, { name: 'memory' }];
    const resolved = policy.resolve(selected);
    selected[0].name = 'changed';

    assert.deepEqual(resolved, [{ name: 'memory' }, { name: 'web_search_preview' }]);
  });

  it('keeps tool IDs in ordinal order and accepts the same tools in a different order on recovery', () => {
    const names = ['tool2', 'Zoo', 'tool10', 'alpha'];
    const selection = new VoiceToolSelection({ names: () => new Set(names) });
    const requested = names.map(name => ({ name }));
    const saved = selection.resolve(requested);

    assert.deepEqual(saved?.map(tool => tool.name), ['Zoo', 'alpha', 'tool10', 'tool2']);
    selection.assertRecovery(saved, requested);
    assert.deepEqual(requested.map(tool => tool.name), names);
  });

  it('rejects unavailable and duplicate selections before opening the provider session', () => {
    assert.throws(() => policy.resolve([{ name: 'disabled_tool' }]), /available tools/);
    assert.throws(() => policy.resolve([{ name: 'memory' }, { name: 'memory' }]), /duplicate/);
  });

  it('keeps per-request tools out of inherited voice selections', async () => {
    const tools = ['weather', 'interactiveAnswers', 'present_ui'].map(name => ({ name }));
    const conversation = { id: 'chat', userId: 'owner', title: 'Chat', model: 'model' };
    const assistant = {
      id: 'helper', name: 'Helper', description: '', model: 'model', instructions: '',
      createdAt: '', createdBy: 'owner', tools,
    };
    const signal = new AbortController().signal;
    const policy = new VoiceToolSelection({
      names: mode => new Set(mode === 'implicit' ? ['weather'] : tools.map(tool => tool.name)),
      schemas: names => names.map(name => ({ name, description: 'Tool' })),
    }, undefined, { resolveForUser: async (_, selected) => [...(selected ?? [])] });

    for (const chat of [conversation, { ...conversation, tools }]) {
      const inherited = await policy.hostedCatalog('owner', 'chat', undefined, false, chat, assistant, signal);
      assert.deepEqual(inherited.functions.map(fn => fn.name), ['weather']);
    }

    const empty = await policy.hostedCatalog('owner', 'chat', [], false, conversation, assistant, signal);
    assert.deepEqual(empty.functions, []);
  });

  it('sends only scoped functions and resources to a hosted model', async () => {
    const conversation = { id: 'chat', userId: 'owner', title: 'Chat', model: 'model' };
    const signal = new AbortController().signal;
    const names = ['weather', 'native_search', 'private_tool', 'subagent_spawn'];
    const policy = new VoiceToolSelection({
      names: () => new Set(names),
      schemas: selected => selected.filter(name => name === 'weather').map(name => ({ name, description: 'Weather' })),
      providerTools: selected => selected.map(name => ({ name, description: 'Native function' })),
      voiceResources: async (selected, scope) => {
        assert.equal(scope.userId, 'owner');
        assert.equal(scope.conversationId, 'chat');
        assert.deepEqual(selected, ['weather', 'native_search']);

        return [];
      }
    }, undefined, {
      resolveForUser: async (user, selected, chat) => {
        assert.equal(user, 'owner');
        assert.equal(chat, 'chat');
        assert.deepEqual(selected?.map(tool => tool.name), ['weather', 'native_search', 'private_tool']);

        return selected!.filter(tool => tool.name !== 'private_tool');
      }
    });
    const plan = await policy.hostedCatalog('owner', 'chat', names.map(name => ({ name })), false, conversation, undefined, signal);
    assert.deepEqual(plan.functions.map(tool => tool.name), ['weather', 'native_search']);
  });

  describe('optional hosted resource snapshots', () => {
    const conversation = { id: 'chat', userId: 'owner', title: 'Chat', model: 'model' };
    const pending = new Promise<never>(() => undefined);
    const weather = { name: 'weather', description: 'Weather' };

    function prepare(voiceResources: NonNullable<ToolSelectionCatalog['voiceResources']>, signal = new AbortController().signal) {
      const selection = new VoiceToolSelection({
        names: () => new Set([weather.name, 'private_tool']),
        schemas: names => names.map(name => ({ name, description: 'Weather' })),
        voiceResources
      }, undefined, { resolveForUser: () => Promise.resolve([weather]) });

      return selection.hostedCatalog('owner', 'chat', undefined, false, conversation, undefined, signal);
    }

    it('keeps only authorized functions when a resource reader rejects', async () => {
      const result = await prepare(() => Promise.reject(new Error('Cart unavailable')));

      assert.deepEqual(result, { functions: [weather], resources: [] });
    });

    it('can open the call when a resource reader ignores its deadline', async () => {
      let readerSignal: AbortSignal | undefined;
      const result = await prepare((_names, scope) => {
        readerSignal = scope.signal;
        return pending;
      });

      assert.equal(readerSignal?.aborted, true);

      assert.deepEqual(result, { functions: [weather], resources: [] });
    });

    it('propagates a disconnect during snapshot collection', async () => {
      const controller = new AbortController();
      const reason = new Error('Call disconnected');
      const result = prepare(() => {
        controller.abort(reason);
        return pending;
      }, controller.signal);

      await assert.rejects(result, error => error === reason);
    });
  });

  it('restores the original selection and rejects silent changes on replacement', () => {
    policy.assertRecovery([{ name: 'memory' }], undefined);
    policy.assertRecovery([{ name: 'memory' }], [{ name: 'memory' }]);
    policy.assertRecovery([], []);

    assert.throws(() => policy.assertRecovery([{ name: 'memory' }], []), /cannot change/);
    assert.throws(() => policy.assertRecovery(undefined, []), /cannot change/);
  });

  it('accepts a large registered catalog and rejects malformed tool references', () => {
    const command = {
      version: 1,
      id: 'configure',
      type: 'voice.session.configure',
      payload: { conversationId: 'conversation', modelId: 'live', tools: [] }
    };
    assert(VoiceSessionCommandSchema.safeParse(command).success);

    const tools = Array.from({ length: 190 }, (_, i) => ({ name: 'tool_' + i }));
    const names = new Set(tools.map(tool => tool.name));
    assert(VoiceSessionCommandSchema.safeParse({ ...command, payload: { ...command.payload, tools } }).success);
    assert.deepEqual(new VoiceToolSelection({ names: () => names }).resolve(tools), [...names].sort().map(name => ({ name })));

    for (const invalid of [[{ name: 'x'.repeat(129) }], [{ name: 'memory', arguments: {} }]]) {
      assert(!VoiceSessionCommandSchema.safeParse({ ...command, payload: { ...command.payload, tools: invalid } }).success);
    }
  });
});
