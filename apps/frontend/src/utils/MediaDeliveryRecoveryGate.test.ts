import { describe, expect, it } from 'vitest';
import { MediaDeliveryRecoveryGate } from './MediaDeliveryRecoveryGate';

describe('MediaDeliveryRecoveryGate', () => {
  it('allows one refresh until the replacement delivery succeeds', () => {
    const gate = new MediaDeliveryRecoveryGate();

    expect(gate.beginRecovery('media-1')).toBe(true);
    expect(gate.beginRecovery('media-1')).toBe(false);

    gate.markDeliveryReady('media-1');
    expect(gate.beginRecovery('media-1')).toBe(true);
  });

  it('can reset recovery state when a new canonical page is loaded', () => {
    const gate = new MediaDeliveryRecoveryGate();
    expect(gate.beginRecovery('media-1')).toBe(true);

    gate.reset();

    expect(gate.beginRecovery('media-1')).toBe(true);
  });

  it('allows a later attempt when refreshing the delivery URL fails', () => {
    const gate = new MediaDeliveryRecoveryGate();

    expect(gate.beginRecovery('media-1')).toBe(true);
    gate.markRecoveryFailed('media-1');

    expect(gate.beginRecovery('media-1')).toBe(true);
  });
});
