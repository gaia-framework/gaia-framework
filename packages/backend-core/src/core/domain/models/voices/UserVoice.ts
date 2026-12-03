export interface UserVoice {
  id: string;
  userId: string;
  provider: string; // e.g., "elevenlabs"
  externalVoiceId: string; // ID from ElevenLabs or other provider
  name: string;
  description?: string;
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt?: Date;
}