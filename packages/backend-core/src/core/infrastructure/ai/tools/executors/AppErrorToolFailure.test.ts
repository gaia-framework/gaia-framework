import { expect } from 'chai';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { toModelVisibleToolFailure } from './ToolExecutionFailure.js';

describe('Google public tool failure messages', () => {
  const privateDetail = 'private-token private-message-body private-account@example.invalid';

  it('preserves uncertain Gmail delivery and Sent-mail guidance without allowing replay', () => {
    const failure = toModelVisibleToolFailure(new AppError(409, privateDetail, {
      code: 'google_send_outcome_unknown',
      details: { providerResponse: privateDetail },
      cause: new Error(privateDetail),
    }));

    expect(failure.error).to.deep.equal({
      code: 'google_send_outcome_unknown',
      message: 'Gmail delivery is uncertain and the message may already have been sent. Check Sent mail in the selected Google account before sending again. Do not automatically retry.',
      retryable: false,
      outcome: 'unknown',
    });
    expect(JSON.stringify(failure)).not.to.contain('private');
  });

  for (const [code, instruction] of [
    ['google_send_operation_conflict', 'different Gmail message'],
    ['google_send_approval_required', 'Confirm the complete Gmail message'],
    ['google_send_approval_changed', 'request approval again'],
    ['google_reconnect_required', 'Reconnect the selected Google account'],
    ['google_capability_disabled', 'Review enabled access'],
    ['google_revocation_pending', 'Retry Disconnect'],
    ['google_account_required', 'Choose a default Google account'],
    ['google_resource_changed', 'Retrieve a new reference'],
    ['google_download_not_found', 'expired'],
    ['google_permission_denied', 'granted permissions'],
    ['google_rate_limited', 'Check the operation status'],
    ['google_transport_error', 'Check its status'],
    ['microsoft_token_acquisition_failed', 'Microsoft authorization is temporarily unavailable'],
    ['calendar_preview_incomplete', 'complete calendar preview limits'],
    ['calendar_cancel_requires_organizer', 'respond action with declined'],
    ['calendar_provider_time_mismatch', 'Do not automatically retry'],
  ]) {
    it(`explains ${code} using fixed public text and conservative replay flags`, () => {
      const failure = toModelVisibleToolFailure(new AppError(409, privateDetail, {
        code, details: { internal: privateDetail }, cause: new Error(privateDetail),
      }));

      expect(failure.error).to.include({ code, retryable: false, outcome: 'unknown' });
      expect(failure.error.message).to.contain(instruction);
      expect(JSON.stringify(failure)).not.to.contain('private');
    });
  }
});
