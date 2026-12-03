import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceRecordingSegment } from '@gaia-framework/browser-sdk';
import { VoiceRecordingAudio } from './VoiceRecordingAudio';
import { voiceCallCoordinator } from '../../../services/voice/VoiceCallCoordinator';
import { toast } from 'react-toastify';

const segment = { id: 'segment', kind: 'assistant', index: 0, media: { url: 'https://gaia.invalid/recording.wav' } } as VoiceRecordingSegment;
describe('Individual voice recording ownership', () => {
  beforeEach(() => vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {}));
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  it('stops individual replay when a live call claims capture', () => {
    const view = render(<VoiceRecordingAudio segment={segment} active={false} refresh={async () => []} error={vi.fn()} />);
    fireEvent.play(view.getByLabelText('GAIA audio segment 1'));
    const call = {}; voiceCallCoordinator.acquire(call, () => {});
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    voiceCallCoordinator.release(call);
  });
  it('rejects replay while another call owns capture and releases ownership after unmount', () => {
    const stoppedCall = vi.fn();
    const call = {}; voiceCallCoordinator.acquire(call, stoppedCall);
    const notice = vi.spyOn(toast, 'info').mockReturnValue('notice');
    const error = vi.fn();
    const view = render(<VoiceRecordingAudio segment={segment} active={false} refresh={async () => []} error={error} />);
    fireEvent.play(view.getByLabelText('GAIA audio segment 1'));
    expect(notice).toHaveBeenCalledWith('End the active voice call before playing message audio.', { toastId: 'voice-playback-active-call', autoClose: 4000 });
    expect(error).not.toHaveBeenCalled();
    expect(stoppedCall).not.toHaveBeenCalled();
    voiceCallCoordinator.release(call); view.unmount();
    const playlist = {}; expect(voiceCallCoordinator.playRecording(playlist, () => {})).toBe(true);
    voiceCallCoordinator.stopRecording(playlist);
  });
});
