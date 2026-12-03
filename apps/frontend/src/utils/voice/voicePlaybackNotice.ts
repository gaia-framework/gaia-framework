import { toast } from 'react-toastify';

/** One transient notice for attempts to play saved audio during live capture. */
export function notifyVoicePlaybackBlocked(): void {
  toast.info('End the active voice call before playing message audio.', {
    toastId: 'voice-playback-active-call',
    autoClose: 4000,
  });
}
