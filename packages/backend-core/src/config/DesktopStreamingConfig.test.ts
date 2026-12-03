import assert from 'node:assert/strict';
import { DesktopStreamingConfig, desktopRoomConnection } from './DesktopStreamingConfig.js';

describe('Computer desktop media configuration', () => {
  const connection = { deployment: 'self_hosted' as const, apiUrl: 'https://media.example',
    websocketUrl: 'wss://media.example', apiKey: 'test-key', apiSecret: 'test-secret' };
  it('keeps HTTPS independent of LiveKit and accepts the same project as voice without enabling other media features', () => {
    assert.deepEqual(DesktopStreamingConfig.parse({ provider: 'https' }), { provider: 'https' });
    const config = DesktopStreamingConfig.parse({ provider: 'livekit', connectionSource: 'voiceMedia' });
    assert(config.provider === 'livekit');
    assert.deepEqual(desktopRoomConnection(config, {}, { livekit: { connectionSource: 'explicit', connection } }), connection);
    assert.deepEqual(desktopRoomConnection(config, { ...connection, enabled: false }, {}), connection);
  });
  it('rejects missing explicit credentials, conflicting configuration, or insecure desktop credentials in transit', () => {
    assert.equal(DesktopStreamingConfig.safeParse({ provider: 'livekit', connectionSource: 'explicit' }).success, false);
    assert.equal(DesktopStreamingConfig.safeParse({ provider: 'https', connection }).success, false);
    const config = DesktopStreamingConfig.parse({ provider: 'livekit' });
    assert(config.provider === 'livekit');
    for (const bad of [{}, { ...connection, websocketUrl: 'ws://media.example' },
      { ...connection, apiUrl: 'https://media.example?credential=no' },
      { ...connection, websocketUrl: 'wss://media.example?' }, { ...connection, apiUrl: 'https://media.example/#' }]) {
      assert.throws(() => desktopRoomConnection(config, bad, {}));
    }
  });
});
