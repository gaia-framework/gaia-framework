import { expect } from 'chai';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { ApprovedExternalOperationFailure } from '../../../../../../shared/integrations/ApprovedExternalOperationFailure.js';
import { VoiceContextSuspended } from '../../../../../domain/errors/VoiceContextSuspended.js';
import { translateExternalOperationFailure } from './CalendarToolFailure.js';
import { toModelVisibleToolFailure } from '../../executors/ToolExecutionFailure.js';

describe('Approved external operation tool outcomes', () => {
  it('preserves proven non-dispatch with fixed stale-preview guidance and no upstream text', () => {
    const result = capture(new ApprovedExternalOperationFailure(
      new AppError(409, 'private provider response', { code: 'calendar_approval_changed' }),
      'not_executed'
    ));
    const visible = toModelVisibleToolFailure(result);

    expect(visible.error).to.include({ code: 'calendar_approval_changed', outcome: 'not_executed', retryable: false });
    expect(visible.error.message).to.include('fresh preview').and.include('approval again');
    expect(JSON.stringify(visible)).not.to.include('private provider');
  });

  it('preserves uncertain outcomes with provider inspection and no-retry guidance', () => {
    const visible = toModelVisibleToolFailure(capture(new ApprovedExternalOperationFailure(new AppError(409, 'private', { code: 'external_outcome_unknown' }), 'unknown')));

    expect(visible.error).to.include({ code: 'external_outcome_unknown', outcome: 'unknown', retryable: false });
    expect(visible.error.message).to.include('Inspect').and.include('Do not automatically retry');
  });

  it('retains bounded throttle timing without exposing private details and leaves ordinary AppError handling unchanged', () => {
    const source = new AppError(
      429,
      'private token',
      { code: 'microsoft_throttled', details: { retryAfterSeconds: 100_000, providerResponse: 'private' } }
    );
    const visible = toModelVisibleToolFailure(capture(new ApprovedExternalOperationFailure(source, 'not_executed')));

    expect(visible.error.outcome).to.equal('not_executed');
    expect(visible.error.message).to.include('3600 seconds');
    expect(JSON.stringify(visible)).not.to.include('private');
    expect(capture(source)).to.equal(source);
    expect(toModelVisibleToolFailure(source).error.outcome).to.equal('unknown');
  });

  it('preserves core suspension control flow carried through the shared boundary', () => {
    const suspended = new VoiceContextSuspended('task', 'hold', 'Ask the owner');

    expect(capture(new ApprovedExternalOperationFailure(suspended, 'not_executed'))).to.equal(suspended);
  });
});

function capture(error: unknown): unknown {
  try { translateExternalOperationFailure(error); } catch (failure) { return failure; }
}
