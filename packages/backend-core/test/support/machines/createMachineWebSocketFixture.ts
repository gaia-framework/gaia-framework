import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { LiveTranscriptionAppService } from '../../../src/core/application/services/media/LiveTranscriptionAppService.js';
import type { WorkspaceRunAppService } from '../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { WebSocketUpgradeEndpoint } from '../../../src/shared/interfaces/WebSocketUpgradeEndpoint.js';
import { WSAdapter } from '../../../src/infrastructure/websockets/adapters/ws/WSAdapter.js';
import { WebSocketAuthService } from '../../../src/infrastructure/websockets/services/auth/WebSocketAuthService.js';

/** Exercise the production upgrade owner without starting unrelated user/voice services. */
export function createMachineWebSocketFixture(server: Server, endpoint?: WebSocketUpgradeEndpoint) {
  const humanAuth = sinon.createStubInstance(WebSocketAuthService), genericRoutes: string[] = [];
  const adapter = new WSAdapter(server, { info() {}, warn() {}, error() {}, debug() {} }, humanAuth,
    {} as WorkspaceRunAppService, sinon.createStubInstance(LiveTranscriptionAppService), sinon.createStubInstance(ConfigService),
    undefined, undefined, endpoint);
  adapter.onConnection(socket => { genericRoutes.push(socket.route!); });
  adapter.setup();
  assert.equal(server.listenerCount('upgrade'), 1, 'Only the root adapter owns HTTP upgrade dispatch');

  return { adapter, humanAuth, genericRoutes };
}
