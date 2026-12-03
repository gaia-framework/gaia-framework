import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../packages/backend-core/package.json', import.meta.url));
const {
  AccessToken,
  RoomServiceClient,
  TrackSource,
}: typeof import('livekit-server-sdk') = require('livekit-server-sdk');

// launchPublisher binds to one preauthorized synthetic display, and stopPublisher is idempotent.
// Project credentials stay in this operator process. The workload receives a room grant only.
interface RoomOptions {
  url: string;
  apiKey: string;
  apiSecret: string;
  launchPublisher: (rate: number, grant: { URL: string; Token: string; FPS: number }) => Promise<void>;
  stopPublisher: () => Promise<void>;
}

export function createQaRoomAdapter({ url, apiKey, apiSecret, launchPublisher, stopPublisher }: RoomOptions) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'wss:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('Use a secure LiveKit signalling endpoint.');
  }
  endpoint.protocol = 'https:';
  const service = new RoomServiceClient(endpoint.origin, apiKey, apiSecret, { requestTimeout: 8 });
  let room: string | undefined;
  function grant(identity: string, publish: boolean) {
    const token = new AccessToken(apiKey, apiSecret, { identity, ttl: 90 });
    token.addGrant({
      room,
      roomJoin: true,
      canPublish: publish,
      canSubscribe: !publish,
      canPublishData: false,
      canUpdateOwnMetadata: false,
      ...(publish && { canPublishSources: [TrackSource.SCREEN_SHARE] }),
    });
    return token.toJwt();
  }

  return {
    async start(rate: number) {
      if (room || ![30, 60].includes(rate)) throw new Error('Invalid desktop measurement session.');
      room = 'gaia-qa-' + randomUUID();
      await service.createRoom({ name: room, emptyTimeout: 15, departureTimeout: 5, maxParticipants: 2 });
      const publisher = randomUUID();
      await launchPublisher(rate, { URL: url, Token: await grant(publisher, true), FPS: rate });
      return { url, publisher, token: await grant(randomUUID(), false) };
    },
    async stop() {
      const failures = [];
      try {
        await stopPublisher();
      } catch (error) {
        failures.push(error);
      }
      try {
        if (room && (await service.listRooms([room])).length) await service.deleteRoom(room);
        if (room && (await service.listRooms([room])).length) throw new Error('QA desktop room still exists.');
        room = undefined;
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, 'Failed to stop the QA publisher and remove its room', {
          cause: failures[0],
        });
    },
  };
}
