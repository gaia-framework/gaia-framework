import { randomUUID } from 'node:crypto';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceRoomBinding, VoiceRoomGrant } from '../../../../domain/ports/speech/VoiceRoom.js';

export interface VoiceLiveKitConnection {
  deployment: 'self_hosted' | 'cloud';
  apiUrl: string;
  websocketUrl: string;
  apiKey: string;
  apiSecret: string;
}

/** Independent voice admission: camera Ingress/Egress and device recording are not prerequisites. */
export class LiveKitVoiceGrants {
  private readonly rooms: RoomServiceClient;

  constructor(private readonly connection: VoiceLiveKitConnection) {
    this.rooms = new RoomServiceClient(connection.apiUrl, connection.apiKey, connection.apiSecret,
      { requestTimeout: 5, failover: false });
  }

  static fromConfig(config: ConfigService): LiveKitVoiceGrants {
    const source = config.getString('voiceMedia.livekit.connectionSource') === 'explicit' ? 'voiceMedia.livekit.connection' : 'realtimeMedia';
    const connection = config.get<VoiceLiveKitConnection>(source);

    if (!connection.apiUrl || !connection.websocketUrl || !connection.apiKey || !connection.apiSecret)
      throw new Error('LiveKit voice connection is not configured');

    return new LiveKitVoiceGrants(connection);
  }

  async admit(mediaGeneration: number): Promise<{ binding: VoiceRoomBinding; client: VoiceRoomGrant; workerToken: string }> {
    const room = `gaia-voice-${randomUUID()}`;
    const binding: VoiceRoomBinding = {
      room,
      mediaGeneration,
      microphoneIdentity: `caller-${randomUUID()}`,
      assistantIdentity: `gaia-${randomUUID()}`,
      microphoneTrack: 'gaia-microphone',
      assistantTrack: 'gaia-assistant'
    };

    try {
      await this.rooms.createRoom({
        name: room,
        maxParticipants: 2,
        emptyTimeout: 30,
        departureTimeout: 10
      });

      const [clientToken, workerToken] = await Promise.all([this.token(binding, binding.microphoneIdentity), this.token(binding, binding.assistantIdentity)]);

      return {
        binding,
        workerToken,
        client: {
          transport: 'webrtc',
          mediaGeneration,
          url: this.connection.websocketUrl,
          token: clientToken,
          room,
          identity: binding.microphoneIdentity,
          assistantIdentity: binding.assistantIdentity,
          assistantTrack: binding.assistantTrack,
          microphoneTrack: binding.microphoneTrack
        }
      };
    } catch (error) {
      await this.rooms.deleteRoom(room).catch(() => undefined);

      throw error;
    }
  }

  private token(binding: VoiceRoomBinding, identity: string): Promise<string> {
    const token = new AccessToken(this.connection.apiKey, this.connection.apiSecret, { identity, ttl: 120 });
    token.addGrant({
      roomJoin: true,
      room: binding.room,
      canPublish: true,
      canPublishSources: [TrackSource.MICROPHONE],
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false
    });

    return token.toJwt();
  }

  async retire(binding: VoiceRoomBinding): Promise<void> {
    // Retire forwarding in the worker before this cleanup. Self-hosted tokens may remain valid;
    // they can never revive the old media generation or its provider connection.
    if (this.connection.deployment === 'cloud') {
      await Promise.allSettled([
        this.rooms.removeParticipant(binding.room, binding.microphoneIdentity),
        this.rooms.removeParticipant(binding.room, binding.assistantIdentity)
      ]);
    }
    try {
      await this.rooms.deleteRoom(binding.room);
    }
    catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'not_found')
        throw error;
    }
  }
}
