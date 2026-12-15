/** Coordinate device playback with the live model without sharing any inbox content. */
export interface VoiceBriefingPolicy {
  enabled(userId: string): Promise<boolean>;
}

export const voiceBriefingPolicy = Symbol.for('gaia.voiceBriefingPolicy');
