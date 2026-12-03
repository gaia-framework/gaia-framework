import { buildOpenAIApprovalContinuationContext } from './approval/OpenAIApprovalContinuationContext.js';
import { TOOL_CORRECTION_INSTRUCTION } from '../../../../tools/executors/ToolExecutionFailure.js';
import { expect } from "chai";
import {
  decodeOpenAIResponsesCheckpointItems,
  InvalidOpenAIResponsesCheckpointError,
} from "./OpenAIResponsesCheckpointCodec.js";
import { RunApprovalJsonValue, type RunApprovalCheckpoint } from "../../../../../../domain/models/runs/RunApproval.js";

describe("decodeOpenAIResponsesCheckpointItems", () => {
  it("accepts persisted Responses continuation items", () => {
    const result = decodeOpenAIResponsesCheckpointItems([
      { type: 'function_call', call_id: 'call-1', name: 'demo', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call-1', output: 'ok' },
    ]);

    expect(result.map(item => item.type)).to.deep.equal(['function_call', 'function_call_output']);
  });

  it("accepts persisted Easy Input Messages with string content", () => {
    const result = decodeOpenAIResponsesCheckpointItems([
      { type: 'message', role: 'assistant', content: 'Previous assistant response' },
    ]);

    expect(result).to.deep.equal([
      { type: 'message', role: 'assistant', content: 'Previous assistant response' },
    ]);
  });

  it('round-trips original developer approval and failed-tool correction messages before a later approval', () => {
    const previous: RunApprovalCheckpoint = {
      id: 'first', runId: 'run', approvalRequestId: 'approval', provider: 'openai_responses', status: 'consumed',
      baseSnapshotRunId: 'run', baseMessageCount: 0, continuationDelta: [], createdAt: new Date(0), updatedAt: new Date(0),
      toolCalls: [{ providerCallId: 'calculator-first', toolName: 'approval_required_calculator', toolArguments: { left: 1, right: 1 },
        toolArgumentsHash: 'hash', approvalRequired: true, approvalStatus: 'approved', executionStatus: 'succeeded', output: { result: 2 } }],
    };
    const approvalContext = buildOpenAIApprovalContinuationContext(previous);
    const saved: RunApprovalJsonValue[] = JSON.parse(JSON.stringify([
      ...approvalContext,
      { type: 'function_call_output', call_id: 'held-screenshot', output: JSON.stringify({ ok: false,
        error: { code: 'workspace_gui_control_held', outcome: 'not_executed', retryable: false } }) },
      { role: 'user', content: TOOL_CORRECTION_INSTRUCTION },
      { type: 'function_call', call_id: 'calculator-second', name: 'approval_required_calculator', arguments: '{"left":2,"right":2}' },
    ]));
    const result = decodeOpenAIResponsesCheckpointItems(saved);
    expect(result).to.deep.equal(saved);
    expect(result[0]).to.equal(saved[0]); expect(result[2]).to.equal(saved[2]);
    expect(result[0]).to.include({ role: 'developer' }).and.not.have.property('type');
    expect(result[2]).to.deep.equal({ role: 'user', content: TOOL_CORRECTION_INSTRUCTION });
  });

  it('accepts only SDK message roles and valid optional phases without inventing a discriminator', () => {
    const saved: RunApprovalJsonValue[] = [
      { role: 'user', content: 'Question' }, { role: 'developer', content: 'Factual application context' },
      { role: 'system', content: [{ type: 'input_text', text: 'Instruction' }] },
      { role: 'assistant', content: 'Commentary', phase: 'commentary' },
      { role: 'assistant', content: 'Final', phase: 'final_answer' }, { role: 'assistant', content: 'Historical', phase: null },
    ];
    expect(decodeOpenAIResponsesCheckpointItems(saved)).to.deep.equal(saved);
    for (const item of saved) expect(item).not.to.have.property('type');
  });

  it('rejects malformed type-absent messages and never repairs an explicit bad discriminator', () => {
    const malformed: RunApprovalJsonValue[] = [
      { role: 'tool', content: 'not an Easy Input Message' }, { role: 1, content: 'invalid role' },
      { content: 'missing role' }, { role: 'user' }, { role: 'user', content: null },
      { role: 'user', content: ['invalid'] }, { role: 'user', content: [1] },
      { role: 'assistant', content: 'text', phase: 'unknown' }, { role: 'user', content: 'text', unexpected: true },
      { call_id: 'call', name: 'action', arguments: '{}' },
      { type: null, role: 'user', content: 'text' }, { type: 1, role: 'user', content: 'text' },
      { type: 'unknown_item', role: 'user', content: 'text' },
    ];
    for (const item of malformed) expect(() => decodeOpenAIResponsesCheckpointItems([item]))
      .to.throw(InvalidOpenAIResponsesCheckpointError);
  });

  it("rejects message and function output arrays containing non-object values", () => {
    for (const malformed of [
      { type: 'message', role: 'user', content: ['invalid'] },
      { type: 'function_call_output', call_id: 'call-1', output: [42] },
    ] as RunApprovalJsonValue[]) {
      expect(() => decodeOpenAIResponsesCheckpointItems([malformed])).to.throw(
        InvalidOpenAIResponsesCheckpointError,
      );
    }
  });

  for (const malformed of [null, [], {}, { type: 'unknown_item' }] as RunApprovalJsonValue[]) {
    it(`rejects malformed checkpoint item ${JSON.stringify(malformed)}`, () => {
      expect(() => decodeOpenAIResponsesCheckpointItems([malformed])).to.throw(
        InvalidOpenAIResponsesCheckpointError,
      );
    });
  }

  it("rejects known continuation item types with missing required fields", () => {
    expect(() => decodeOpenAIResponsesCheckpointItems([
      { type: 'function_call', call_id: 'call-1' },
    ])).to.throw(InvalidOpenAIResponsesCheckpointError);
  });
});
