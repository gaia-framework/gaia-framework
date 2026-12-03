export interface VoiceAudioRange {
  startSample: number;
  endSample: number;
}

export interface VoiceAudioSource extends VoiceAudioRange {
  id: string;
  sessionId: string;
  epoch: number;
  segmentId: string;
  offsetSamples: number;
  digest: string;
  status: 'available' | 'conflicting';
}

export interface VoiceMessageClip {
  id: string;
  sessionId: string;
  epoch: number;
  entryId: string;
  revision: number;
  status: 'preparing' | 'available' | 'partial' | 'unavailable' | 'disabled';
  reason?: 'missing_audio' | 'conflicting_audio' | 'storage_failed' | 'recording_policy' | 'timing_unavailable' | 'boundary_unresolved';
  mediaId?: string;
  /** This revision was extracted after its media producer and archive drained. Coverage may still be partial. */
  finalized?: { generation: number; mediaGeneration: number; boundaryKey: string };
  startSample: number;
  endSample: number;
  /** Provider caption anchor, before optional acoustic boundary refinement. */
  captionEndSample?: number;
  sources: Array<VoiceAudioRange & { sourceId: string; segmentId: string; offsetSamples: number }>;
  gaps: VoiceAudioRange[];
}
