import { expect, it, vi } from 'vitest';
import { RunExperience } from './RunExperience';
import { VoicePlaybackMeasurement } from './VoicePlaybackMeasurement';

it('skips silence, discards interrupted measurements and observes progress past the prior queue', async () => {
  const experience = new RunExperience({
    recordRunExperience: vi.fn(),
    getRunExperienceConfig: async () => ({ sampleRate: 1, inspectionEnabled: true }),
  });
  const stop = experience.connect();
  await Promise.resolve();
  const playback = new VoicePlaybackMeasurement(experience);
  const finish = vi.spyOn(experience, 'finish');
  const player = {
    playbackIdle: true,
    enqueue(audio: string) { this.playbackIdle = audio === 'silence'; },
    report: () => ({ receivedSequence: 1, playedSamples: 50, queuedSamples: 120, discardedSamples: 0 }),
  };
  playback.enqueue(player, 'a', 'silence', 1, false);
  expect(experience.tracking('voice:a')).toBe(false);
  playback.enqueue(player, 'a', 'signal', 2, false);
  expect(experience.tracking('voice:a')).toBe(true);
  playback.clear();
  expect(experience.tracking('voice:a')).toBe(false);
  player.playbackIdle = true;
  playback.enqueue(player, 'a', 'signal', 3, false);
  playback.progress(170, false);
  expect(finish).not.toHaveBeenCalled();
  playback.progress(171, false);
  playback.progress(300, false);
  expect(finish).toHaveBeenCalledTimes(1);
  stop();
});
