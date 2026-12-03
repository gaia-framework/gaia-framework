import { expect } from 'chai';
import sinon from 'sinon';
import { WebSocketConnectionAuthorization } from './WebSocketConnectionAuthorization.js';
import type { HumanSocketAuthority } from '../../../../shared/types/WebSocketRenewal.js';

describe('WebSocket credential continuity', () => {
  const initial: HumanSocketAuthority = {
    userId: 'user',
    sessionId: 'login',
    clientId: 'gaia-web',
    sessionVersion: 2,
    expiresAt: 100_000
  };

  function fixture() {
    const validate = sinon.stub().resolves();
    const grants = {
      challenge: sinon.stub().returns('challenge'),
      accept: sinon.stub().returns({ authority: { ...initial, expiresAt: 200_000 }, revision: 0, nonce: 'nonce' })
    };
    const connection = new WebSocketConnectionAuthorization('connection', 'live', initial, grants, validate, () => 90_000, () => 'nonce');

    return { connection, validate, grants };
  }

  it('renews the existing connection before the original browser cookie expires', async () => {
    const { connection, grants } = fixture();
    const offered = connection.offer();

    expect(offered.payload.expiresAt).to.equal(100_000);

    const reply = await connection.renew({ id: 'renew-1', grant: 'fresh-cookie-proof' });

    expect(reply.payload.expiresAt).to.equal(200_000);
    expect(grants.accept.firstCall.args[1]).to.include({ connectionId: 'connection', route: 'live', revision: 0 });

    await connection.assertAuthorized();
  });

  it('does not close a renewed connection when an obsolete authorization check fails', async () => {
    const { connection, validate } = fixture();
    let rejectOld!: (error: Error) => void;
    validate.onFirstCall().returns(new Promise<void>((_, reject) => {
      rejectOld = reject;
    }));
    const oldCheck = connection.assertAuthorized();

    await connection.renew({ id: 'renew-1', grant: 'grant' });

    rejectOld(new Error('old credential expired'));

    await oldCheck;

    expect(validate.callCount).to.equal(3);
  });

  it('deduplicates delivery without extending authority a second time', async () => {
    const { connection, grants } = fixture();
    const first = await connection.renew({ id: 'renew-1', grant: 'grant' });

    expect(await connection.renew({ id: 'renew-1', grant: 'grant' })).to.deep.equal(first);
    sinon.assert.calledOnce(grants.accept);
  });

  it('does not accept changed content under a previously accepted command ID', async () => {
    const { connection } = fixture();

    await connection.renew({ id: 'renew-1', grant: 'grant' });
    await expectFailure(connection.renew({ id: 'renew-1', grant: 'different' }));
  });

  it('rejects revoked authority without updating the revision', async () => {
    const { connection, validate } = fixture();
    validate.rejects(new Error('revoked'));

    await expectFailure(connection.renew({ id: 'renew-1', grant: 'grant' }));

    expect(connection.offer().payload.revision).to.equal(0);
  });

  it('rejects an old challenge delivered as a different command', async () => {
    const { connection } = fixture();

    await connection.renew({ id: 'renew-1', grant: 'grant' });
    await expectFailure(connection.renew({ id: 'renew-2', grant: 'grant' }));
  });

  it('cannot renew after closure even if validation was in flight', async () => {
    const { connection, validate } = fixture();
    let finish!: () => void;
    validate.returns(new Promise<void>(resolve => {
      finish = resolve;
    }));
    const pending = connection.renew({ id: 'renew-1', grant: 'grant' });

    await new Promise<void>(resolve => setImmediate(resolve));

    connection.close();
    finish();

    await expectFailure(pending);
  });

  it('does not partially commit if signing the next challenge fails', async () => {
    const { connection, grants } = fixture();
    connection.offer();
    grants.challenge.throws(new Error('signing unavailable'));

    await expectFailure(connection.renew({ id: 'renew-1', grant: 'grant' }));

    expect(connection.offer().payload).to.include({ revision: 0, expiresAt: 100_000 });
  });

  it('keeps failures authoritative when no renewal superseded the check', async () => {
    const { connection, validate } = fixture();
    validate.rejects(new Error('revoked'));

    await expectFailure(connection.assertAuthorized());
  });
});

async function expectFailure(pending: Promise<unknown>) {
  let failed = false;

  try {
    await pending;
  } catch {
    failed = true;
  }

  expect(failed).to.equal(true);
}
