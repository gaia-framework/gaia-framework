import type { VoiceRecordingUpdate } from '../../ports/speech/VoiceRecordingService.js';

/** Assistant archival and full-call capture share a status surface, but only full-call capture owns the toggle. */
export class VoiceRecordingState {
  private fullCallActive = false;
  private failure?: Pick<VoiceRecordingUpdate, 'status' | 'reason'>;

  update(product: 'assistant' | 'full_call', update: VoiceRecordingUpdate): VoiceRecordingUpdate {
    if (product === 'full_call')
      this.fullCallActive = update.fullCallActive;

    if (update.status === 'failed' || update.status === 'partial' && this.failure?.status !== 'failed') {
      this.failure = { status: update.status, reason: update.reason };
    }

    return {
      ...update,
      fullCallActive: this.fullCallActive,
      status: this.failure?.status ?? (this.fullCallActive ? 'active' : update.status),
      ...(this.failure?.reason ? { reason: this.failure.reason } : {})
    };
  }
}
