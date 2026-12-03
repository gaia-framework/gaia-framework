import assert from 'node:assert/strict';
import { VoiceRecordingState } from './VoiceRecordingState.js';

describe('Voice recording product state', () => {
  it('keeps full-call capture active while assistant segments finalize', () => {
    const state = new VoiceRecordingState();
    state.update('full_call', { status: 'active', fullCallActive: true });

    assert.deepEqual(state.update('assistant', { status: 'available', fullCallActive: false }),
      { status: 'active', fullCallActive: true });
    assert.deepEqual(state.update('full_call', { status: 'finalizing', fullCallActive: false }),
      { status: 'finalizing', fullCallActive: false });
  });

  it('shows stopped capture after a storage failure even when another archive upload succeeds', () => {
    const state = new VoiceRecordingState();
    state.update('full_call', { status: 'active', fullCallActive: true });
    state.update('full_call', { status: 'partial', fullCallActive: false, reason: 'storage_failed' });

    assert.deepEqual(state.update('assistant', { status: 'available', fullCallActive: false }),
      { status: 'partial', fullCallActive: false, reason: 'storage_failed' });
  });

  it('does not turn off healthy full-call capture when assistant archival fails', () => {
    const state = new VoiceRecordingState();
    state.update('full_call', { status: 'active', fullCallActive: true });

    assert.deepEqual(state.update('assistant', { status: 'partial', fullCallActive: false, reason: 'archive_failed' }),
      { status: 'partial', fullCallActive: true, reason: 'archive_failed' });
  });
});
