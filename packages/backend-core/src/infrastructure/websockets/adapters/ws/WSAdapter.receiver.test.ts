import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { expect } from 'chai';
import sinon from 'sinon';
import WebSocket from 'ws';
import { WSAdapter } from './WSAdapter.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { WebSocketAuthService } from '../../services/auth/WebSocketAuthService.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { LiveTranscriptionAppService } from '../../../../core/application/services/media/LiveTranscriptionAppService.js';
import { ConfigService } from '@gaia-framework/config';

describe('WSAdapter Live receiver scheduling', () => {
  for (const platform of ['openai', 'azure', 'google', 'familiar', 'meta']) {
    it(`admits the ${platform} platform hint without relaxing Live authentication`, async () => {
      const fixture = await receiverFixture(false, `?platform=${platform}`);
      try {
        const received = new Promise<void>(resolve => {
          fixture.adapter.onMessage(async () => resolve());
        });
        fixture.client.send(JSON.stringify({ type: 'voice.input.text' }));
        await received;
        sinon.assert.called(fixture.auth.validateUserToken);
      } finally {
        await fixture.close();
      }
    });
  }

  for (const query of ['?platform=unknown', '?platform=azure&token=fixture', '?platform=google&token=fixture']) {
    it('rejects invalid Live connection options ' + query, async () => {
      const fixture = await receiverFixture(false, query);
      try {
        const [code] = await once(fixture.client, 'close');
        expect(code).to.equal(1008);
      } finally {
        await fixture.close();
      }
    });
  }

  it('dispatches a coalesced TCP batch without overflowing while a typed command is waiting', async () => {
    const fixture = await receiverFixture();
    let releaseInput!: () => void;
    const heldInput = new Promise<void>(resolve => {
      releaseInput = resolve;
    });
    const received: number[] = [];
    const inputStarted = new Promise<void>(resolve => {
      fixture.adapter.onMessage(async input => {
        if (Buffer.isBuffer(input))
          received.push(input.readUInt16LE());
        else {
          resolve();
          await heldInput;
        }
      });
    });

    try {
      fixture.client.send(JSON.stringify({ type: 'voice.input.text' }));
      await inputStarted;

      const transport = Reflect.get(fixture.client, '_socket') as Socket;

      transport.cork();

      for (let index = 0; index < 60; index++) {
        const frame = Buffer.alloc(1952);

        frame.writeUInt16LE(index);
        fixture.client.send(frame);
      }

      transport.uncork();

      for (let tick = 0; tick < 100 && received.length < 60 && fixture.client.readyState === WebSocket.OPEN; tick++)
        await new Promise<void>(resolve => setTimeout(resolve, 2));

      expect(fixture.client.readyState).to.equal(WebSocket.OPEN);
      expect(received).to.deep.equal(Array.from({ length: 60 }, (_, index) => index));
      expect(fixture.warnings.filter(args => args[0] === 'Voice input limit exceeded')).to.deep.equal([]);
    }
    finally {
      releaseInput();
      await fixture.close();
    }
  });

  it('drains an authorized burst after a 1.8 second stall, then resumes fresh input', async function () {
    this.timeout(8_000);
    const fixture = await receiverFixture();
    const received: number[] = [];
    let authorize!: () => void;
    const pending = new Promise<void>(resolve => { authorize = resolve; });
    const activeUser = { kind: 'user', userId: 'user-1' };

    fixture.auth.validateUserToken.onCall(1).callsFake(async () => {
      await pending;

      return activeUser;
    });

    const drained = new Promise<void>(resolve => {
      fixture.adapter.onMessage(input => {
        received.push((input as Buffer).readUInt16LE());

        if (received.length === 66)
          resolve();
      });
    });

    try {
      // A 64 KiB TCP read holds up to 65 ordinary 20 ms packets.
      sendBatch(fixture.client, 65, 992);
      await new Promise<void>(resolve => setTimeout(resolve, 1_800));
      expect(received).to.deep.equal([]);
      expect(fixture.client.readyState).to.equal(WebSocket.OPEN);

      authorize();

      const next = Buffer.alloc(1952);
      next.writeUInt16LE(65);
      fixture.client.send(next);

      await drained;

      expect(received).to.deep.equal(Array.from({ length: 66 }, (_, index) => index));
      expect(fixture.warnings).to.deep.equal([]);
    }
    finally {
      authorize();
      await fixture.close();
    }
  });

  it('closes once if a paused microphone queue cannot drain', async function () {
    this.timeout(8_000);
    const fixture = await receiverFixture();
    let releaseAudio!: () => void;
    const heldAudio = new Promise<void>(resolve => {
      releaseAudio = resolve;
    });

    fixture.adapter.onMessage(async () => heldAudio);

    try {
      const closed = once(fixture.client, 'close');

      sendBatch(fixture.client, 22);

      const [code, reason] = await closed;

      expect(code).to.equal(1009);
      expect(reason.toString()).to.equal('Voice input limit exceeded');
      const limits = fixture.warnings.filter(args => args[0] === 'Voice input limit exceeded');

      expect(limits).to.have.length(1);
      expect(limits[0][1]).to.include({ binary: true, cause: 'drain_timeout' });
    }
    finally {
      releaseAudio();
      await fixture.close();
    }
  });

  it('still rejects one oversized binary frame before dispatch', async () => {
    const fixture = await receiverFixture();
    const received = sinon.stub();

    fixture.adapter.onMessage(received);

    try {
      const closed = once(fixture.client, 'close');

      fixture.client.send(Buffer.alloc(4833));

      const [code] = await closed;

      expect(code).to.equal(1009);
      sinon.assert.notCalled(received);
    }
    finally {
      await fixture.close();
    }
  });

  it('enforces the byte cap even when the optional warning logger throws', async () => {
    const fixture = await receiverFixture(true);
    const received = sinon.stub();

    fixture.adapter.onMessage(received);

    try {
      const closed = once(fixture.client, 'close');

      fixture.client.send(Buffer.alloc(4833));

      const [code, reason] = await closed;

      expect(code).to.equal(1009);
      expect(reason.toString()).to.equal('Voice input limit exceeded');
      expect(fixture.warnings).to.have.length(1);
      sinon.assert.notCalled(received);
    }
    finally {
      await fixture.close();
    }
  });

  it('checks current authority between batched frames and blocks revoked input', async () => {
    const fixture = await receiverFixture();
    const received = sinon.stub();

    fixture.adapter.onMessage(received);
    fixture.auth.validateUserToken.onCall(2).rejects(new Error('revoked'));

    try {
      const closed = once(fixture.client, 'close');

      sendBatch(fixture.client, 40);

      const [code] = await closed;

      expect(code).to.equal(1008);
      sinon.assert.calledOnce(received);
    }
    finally {
      await fixture.close();
    }
  });
});

function sendBatch(client: WebSocket, count: number, bytes = 1952): void {
  const transport = Reflect.get(client, '_socket') as Socket;

  transport.cork();

  for (let index = 0; index < count; index++) {
    const frame = Buffer.alloc(bytes);

    frame.writeUInt16LE(index);
    client.send(frame);
  }

  transport.uncork();
}

async function receiverFixture(throwWarning = false, query = '') {
  const server = createServer();
  const warnings: unknown[][] = [];
  const logger = {
    info: () => undefined,
    debug: () => undefined,
    warn: (...args: unknown[]) => {
      warnings.push(args);

      if (throwWarning)
        throw new Error('Optional diagnostic unavailable');
    },
  };
  const auth = { validateUserToken: sinon.stub().resolves({ kind: 'user', userId: 'user-1' }) };
  const adapter = new WSAdapter(server, logger as unknown as LoggerService,
    auth as unknown as WebSocketAuthService, {} as WorkspaceRunAppService,
    sinon.createStubInstance(LiveTranscriptionAppService), sinon.createStubInstance(ConfigService));

  adapter.setup();
  adapter.onConnection(async () => undefined);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();

  if (!address || typeof address === 'string')
    throw new Error('Expected disposable loopback port');

  const client = new WebSocket(`ws://127.0.0.1:${address.port}/live${query}`, {
    headers: { Authorization: 'Bearer fixture-only' }, perMessageDeflate: false,
  });

  await once(client, 'open');

  return {
    adapter,
    client,
    warnings,
    auth,
    close: async () => {
      client.terminate();
      await adapter.disconnect();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}
