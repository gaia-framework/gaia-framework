import { VoicePlatform } from '../SpeechVoices';

export interface GetVoicesResponse {
  platforms: VoicePlatform[];
}

export interface OwnedVoice {
  id: string;
  userId: string;
  provider: string;
  externalVoiceId: string;
  name: string;
  description?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt?: string | null;
}

export interface VoiceCloningCapabilities {
  available: boolean;
  provider: string;
  reason?: string;
}
