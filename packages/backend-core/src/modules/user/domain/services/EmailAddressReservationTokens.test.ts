import { expect } from 'chai';
import {
  issueEmailAddressReservationToken,
  parseAndHashEmailAddressReservationToken,
} from './EmailAddressReservationTokens.js';

describe('EmailAddressReservationTokens', () => {
  it('round-trips only for the expected purpose without storing the raw secret', () => {
    const issued = issueEmailAddressReservationToken('account_email_change', 'independent-hmac-key');

    expect(issued.token).to.match(/^account_email_change\.[A-Za-z0-9_-]{43}$/);
    expect(issued.tokenHash).to.match(/^[a-f0-9]{64}$/);
    expect(issued.tokenHash).to.not.include(issued.token.split('.')[1]);
    expect(parseAndHashEmailAddressReservationToken(
      issued.token,
      'independent-hmac-key',
      'account_email_change',
    )).to.deep.equal({ purpose: 'account_email_change', tokenHash: issued.tokenHash });
    expect(parseAndHashEmailAddressReservationToken(
      issued.token,
      'independent-hmac-key',
      'registration',
    )).to.be.null;
  });

  it('rejects malformed tokens and derives a different hash under another key', () => {
    const issued = issueEmailAddressReservationToken('registration', 'key-one');

    expect(parseAndHashEmailAddressReservationToken('registration.short', 'key-one')).to.be.null;
    expect(parseAndHashEmailAddressReservationToken(issued.token, 'key-two')?.tokenHash).to.not.equal(issued.tokenHash);
  });
});
