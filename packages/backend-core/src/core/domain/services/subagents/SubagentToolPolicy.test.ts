import { strict as assert } from 'node:assert';
import { resolveSubagentTools } from './SubagentToolPolicy.js';

describe('SubagentToolPolicy', () => {
  it('preserves authorized task tools without inheriting personal context or delegation', () => {
    const tools = ['calculator', 'memory', 'create_memory', 'query_memory', 'search_memories', 'conversationRecall', 'get_conversation_history', 'subagent_spawn', 'subagent_inspect', 'subagent_stop'];

    assert.deepEqual(resolveSubagentTools(tools.map(name => ({ name }))), [{ name: 'calculator' }]);
  });

  it('cannot widen authority by selecting a saved specialist', () => {
    assert.deepEqual(resolveSubagentTools([{ name: 'calculator' }], [{ name: 'shell' }]), []);
  });

  it('excludes personal facts through both the tool ID and individual functions', () => {
    const tools = ['calculator', 'knowledgeGraph', 'get_user_facts', 'store_user_fact'];
    const authorized = tools.map(name => ({ name }));

    assert.deepEqual(resolveSubagentTools(authorized), [{ name: 'calculator' }]);
    assert.deepEqual(resolveSubagentTools(authorized, [{ name: 'knowledgeGraph' }, { name: 'get_user_facts' }]), []);
  });

  it('keeps an explicit empty scope empty and removes duplicates', () => {
    assert.deepEqual(resolveSubagentTools([]), []);
    assert.deepEqual(resolveSubagentTools([{ name: 'calculator' }, { name: 'calculator' }]), [{ name: 'calculator' }]);
  });
});
