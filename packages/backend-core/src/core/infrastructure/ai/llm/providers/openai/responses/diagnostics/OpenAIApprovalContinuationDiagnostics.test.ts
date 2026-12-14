import { expect } from 'chai';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import { flushLatencyDiagnostics } from '../../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { observeOpenAIApprovalContinuationContext } from './OpenAIApprovalContinuationDiagnostics.js';

const note: ResponseInputItem = { role: 'developer', content: 'private expected note' };

describe('OpenAI approval continuation diagnostics', () => {
  let rows: Record<string, unknown>[];
  const logger = {
    isDebugEnabled: () => true,
    debug: (_message: string, fields: object) => rows.push(fields as Record<string, unknown>)
  };
  const observe = (input: unknown, expected: ResponseInputItem[] | undefined = [note]) => {
    observeOpenAIApprovalContinuationContext(logger, expected, input, { runId: 'run', continuationIndex: 0 });
    flushLatencyDiagnostics();
  };

  beforeEach(() => {
    rows = [];
  });
  afterEach(flushLatencyDiagnostics);

  it('checks exact equality without mutation or retaining content', () => {
    const input = Object.freeze([Object.freeze({ role: 'user', content: 'private arguments results tokens' }), Object.freeze(note)]);

    observe(input);

    expect(input[1]).to.equal(note);
    expect(rows[0]).to.include({
      approvalContextExpectedCount: 1,
      approvalContextMatchedCount: 1,
      approvalContextInspectionComplete: true,
      approvalContextPresent: true,
      approvalContextMatches: true
    });
    expect(JSON.stringify(rows)).not.to.include('private');
  });

  it('detects missing, altered and duplicated notes', () => {
    observe([]);
    observe([{ role: 'developer', content: 'altered' }]);
    observe([note, note]);

    expect(rows.map(row => row.approvalContextMatches)).to.deep.equal([false, false, false]);
    expect(rows.map(row => row.approvalContextMatchedCount)).to.deep.equal([0, 0, 2]);
  });

  it('reports incomplete inspection for bounded-out or non-array input', () => {
    observe(Array(4097).fill(note));
    observe('private input');

    expect(rows.every(row => row.approvalContextInspectionComplete === false)).to.equal(true);
  });

  it('leaves disabled and ordinary requests inert', () => {
    let reads = 0;
    const input = new Proxy([], {
      get: () => {
        reads++;
        throw new Error('must not inspect');
      }
    });

    observeOpenAIApprovalContinuationContext({ ...logger, isDebugEnabled: () => false }, [note], input, { continuationIndex: 0 });
    observeOpenAIApprovalContinuationContext(logger, undefined, input, { continuationIndex: 0 });
    flushLatencyDiagnostics();

    expect(reads).to.equal(0);
    expect(rows).to.deep.equal([]);
  });

  it('isolates inspection and logger failures', () => {
    const input = [{
      get role(): string {
        throw new Error('private error');
      }
    }];

    expect(() => observe(input)).not.to.throw();
    expect(rows).to.deep.equal([]);
    expect(() => {
      observeOpenAIApprovalContinuationContext({
        isDebugEnabled: () => true,
        debug: () => {
          throw new Error('logger');
        }
      }, [note], [note], { continuationIndex: 0 });
      flushLatencyDiagnostics();
    }).not.to.throw();
  });
});
