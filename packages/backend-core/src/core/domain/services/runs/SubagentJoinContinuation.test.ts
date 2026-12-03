import { expect } from 'chai';
import type { RunApprovalJsonValue } from '../../models/runs/RunApproval.js';
import { encodeSubagentCompletion, encodeSubagentJoinObservation, readSubagentCompletion, readSubagentJoinObservation } from './SubagentJoinContinuation.js';

describe('Subagent join observations', () => {
  it('recovers a canonical completion without inventing a tool call or retaining provider transport state', () => {
    const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Proposed result before an external child finishes' }] };
    const persisted = JSON.parse(JSON.stringify(encodeSubagentCompletion(message)));

    expect(readSubagentCompletion(persisted)).to.deep.equal(message);
    expect(() => readSubagentCompletion([{ kind: 'subagent_completion', content: [{ type: 'tool_invocation' }] }])).to.throw('invalid');
    expect(() => encodeSubagentCompletion({ role: 'user', content: [] })).to.throw('must not invent');
    expect(readSubagentCompletion(encodeSubagentCompletion({ role: 'assistant', content: [
      { type: 'reasoning_text', text: 'Private provider reasoning' }, ...message.content,
    ] }))).to.deep.equal(message);
  });

  it('retains opaque encrypted provider bytes and the exact observed child IDs across JSON recovery', () => {
    const observation = {
      continuation: [{ kind: 'protected_provider_continuation', ciphertext: 'opaque-signature-and-state', checkpointId: 'original-id' }],
      observation: 'Canonical child results', childRunIds: ['child-1', 'child-2'],
    };
    const persisted = JSON.parse(JSON.stringify(encodeSubagentJoinObservation(observation)));
    expect(readSubagentJoinObservation(persisted)).to.deep.equal(observation);
  });

  it('rejects malformed completion types and media while accepting canonical content', () => {
    const invalid: RunApprovalJsonValue[] = [{ type: { text: 'text' }, text: 'invalid' }, { type: ['text'], text: 'invalid' },
      { type: 'text', text: 42 }, { type: 'image', mediaId: {} }, { type: 'tool_invocation' }];
    for (const item of invalid)
      expect(() => readSubagentCompletion([{ kind: 'subagent_completion', content: [item] }])).to.throw('invalid');
    const content: RunApprovalJsonValue[] = [{ type: 'intermediate_text', text: 'Progress' }, { type: 'image', mediaId: 'owned-media' }];
    expect(readSubagentCompletion([{ kind: 'subagent_completion', content }]).content).to.deep.equal(content);
  });

  it('rejects malformed persisted observation IDs before acknowledging results', () => {
    expect(() => readSubagentJoinObservation([{ kind: 'subagent_join_observation', observation: 'result', continuation: [], childRunIds: [42] }])).to.throw('invalid');
  });
});
