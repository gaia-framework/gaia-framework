import { randomUUID } from 'node:crypto';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import type { DesktopRoomConnection } from '../../../../../config/DesktopStreamingConfig.js';

export interface DesktopRoom {
  room: string;
  url: string;
  identity: string;
  token: string;
  publisherIdentity: string;
  publisherToken: string;
}

export class DesktopLiveKitRooms {
  private readonly service: RoomServiceClient;

  constructor(private readonly config: DesktopRoomConnection) {
    this.service = new RoomServiceClient(config.apiUrl, config.apiKey, config.apiSecret, { requestTimeout: 5, failover: false });
  }

  async open(): Promise<DesktopRoom> {
    const room = 'gaia-desktop-' + randomUUID();
    const identity = randomUUID(), publisherIdentity = randomUUID();
    const grant = (participant: string, publisher: boolean) => {
      const token = new AccessToken(this.config.apiKey, this.config.apiSecret, { identity: participant, ttl: 60 });
      token.addGrant({ room, roomJoin: true, canPublish: publisher, canSubscribe: !publisher,
        canPublishData: false, canUpdateOwnMetadata: false,
        ...(publisher && { canPublishSources: [TrackSource.SCREEN_SHARE] }) });
      return token.toJwt();
    };
    const [token, publisherToken] = await Promise.all([grant(identity, false), grant(publisherIdentity, true)]);
    await this.service.createRoom({ name: room, maxParticipants: 2, emptyTimeout: 15, departureTimeout: 5 });

    return { room, url: this.config.websocketUrl, token, identity, publisherIdentity, publisherToken };
  }

  async close(room: string): Promise<void> {
    await this.service.deleteRoom(room);
  }
}
