import assert from 'node:assert/strict';
import sinon from 'sinon';
import { RoomServiceClient, TokenVerifier } from 'livekit-server-sdk';
import { DesktopLiveKitRooms } from './DesktopLiveKitRooms.js';

describe('DesktopLiveKitRooms', () => {
  afterEach(() => sinon.restore());

  it('signs separate short-lived viewer and screen publisher grants for each private room', async () => {
    const create = sinon.stub(RoomServiceClient.prototype, 'createRoom').resolves();
    const remove = sinon.stub(RoomServiceClient.prototype, 'deleteRoom').resolves();
    const apiKey = 'test-key';
    const apiSecret = 'synthetic-desktop-signing-secret-1234567890';
    const verifier = new TokenVerifier(apiKey, apiSecret);
    const service = new DesktopLiveKitRooms({
      apiUrl: 'https://media.example.test', websocketUrl: 'wss://media.example.test',
      deployment: 'self_hosted', apiKey, apiSecret,
    });
    const first = await service.open();
    const second = await service.open();
    assert.notEqual(first.room, second.room);
    assert.notEqual(first.identity, first.publisherIdentity);
    assert.deepEqual(create.firstCall.args[0], { name: first.room, maxParticipants: 2, emptyTimeout: 15, departureTimeout: 5 });
    const [viewer, publisher] = await Promise.all([verifier.verify(first.token), verifier.verify(first.publisherToken)]);
    for (const [claims, identity] of [[viewer, first.identity], [publisher, first.publisherIdentity]] as const) {
      assert.equal(claims.sub, identity);
      assert.equal(claims.video?.room, first.room);
      assert.equal(claims.video?.roomJoin, true);
      assert.equal(claims.video?.canPublishData, false);
      assert.equal(claims.video?.canUpdateOwnMetadata, false);
      assert.ok(!claims.video?.roomAdmin && !claims.video?.roomCreate);
      assert.ok(claims.exp && claims.exp - Date.now() / 1000 <= 61);
    }
    assert.equal(viewer.video?.canPublish, false);
    assert.equal(viewer.video?.canSubscribe, true);
    assert.equal(publisher.video?.canPublish, true);
    assert.equal(publisher.video?.canSubscribe, false);
    assert.deepEqual(publisher.video?.canPublishSources, ['screen_share']);
    await service.close(first.room);
    assert.equal(remove.firstCall.args[0], first.room);
  });
});
