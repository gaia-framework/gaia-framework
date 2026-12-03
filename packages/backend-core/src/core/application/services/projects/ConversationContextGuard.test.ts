import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConversationContextGuard } from './ConversationContextGuard.js';
import { KnexConversationContextLeaseRepository } from '../../../infrastructure/persistence/repositories/projects/KnexConversationContextLeaseRepository.js';

describe('Realtime project context guard', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const clock = sandbox.useFakeTimers({ now: 1000 });
    const leases = sandbox.createStubInstance(KnexConversationContextLeaseRepository);
    leases.acquire.resolves();
    leases.renew.resolves(true);
    leases.release.resolves();
    return { clock, leases, guard: new ConversationContextGuard(leases), lost: sandbox.stub() };
  }

  it('renews held context and stops renewal after disconnect', async () => {
    const f = fixture();
    const stop = await f.guard.hold('connection', 'chat', 'owner', f.lost);
    sinon.assert.calledOnceWithExactly(f.leases.acquire, 'connection', 'chat', 'owner', 31000);
    await f.clock.tickAsync(15000);
    assert.equal(f.leases.renew.callCount, 3);
    sinon.assert.notCalled(f.lost);
    await stop.release();
    await f.clock.tickAsync(60000);
    assert.equal(f.leases.renew.callCount, 3);
    sinon.assert.calledOnce(f.leases.release);
  });

  it('closes retained context before releasing a rejected lease', async () => {
    const f = fixture();
    f.leases.renew.resolves(false);
    await f.guard.hold('connection', 'chat', 'owner', f.lost);
    await f.clock.tickAsync(5000);
    sinon.assert.calledOnce(f.lost);
    sinon.assert.callOrder(f.lost, f.leases.release);
  });

  it('closes before lease expiry even if renewal never settles', async () => {
    const f = fixture();
    let renew!: (retained: boolean) => void;
    f.leases.renew.callsFake(() => new Promise(resolve => { renew = resolve; }));
    await f.guard.hold('connection', 'chat', 'owner', f.lost);
    await f.clock.tickAsync(20000);
    sinon.assert.calledOnce(f.lost);
    assert.ok(Date.now() < 31000);
    renew(true);
    await f.clock.tickAsync(60000);
    sinon.assert.calledOnce(f.lost);
    sinon.assert.calledOnce(f.leases.renew);
  });

  it('does not admit context after a stalled database acquisition', async () => {
    const f = fixture();
    f.leases.acquire.callsFake(async () => { await f.clock.tickAsync(21000); });

    await assert.rejects(f.guard.hold('connection', 'chat', 'owner', f.lost), /admission expired/);

    sinon.assert.calledOnce(f.leases.release);
    sinon.assert.notCalled(f.leases.renew);
    sinon.assert.notCalled(f.lost);
  });

  it('retains the move fence until expiry if context teardown throws', async () => {
    const f = fixture();
    f.lost.throws(new Error('provider teardown failed'));
    f.leases.renew.resolves(false);
    await f.guard.hold('connection', 'chat', 'owner', f.lost);

    await f.clock.tickAsync(60000);

    sinon.assert.calledOnce(f.lost);
    sinon.assert.calledOnce(f.leases.renew);
    sinon.assert.notCalled(f.leases.release);
  });
  it('stops renewal without releasing the fence when teardown is abandoned', async () => {
    const f = fixture();
    let renew!: (retained: boolean) => void;
    f.leases.renew.callsFake(() => new Promise(resolve => { renew = resolve; }));
    const lease = await f.guard.hold('connection', 'chat', 'owner', f.lost);
    await f.clock.tickAsync(5000);

    lease.abandon();
    renew(true);
    await f.clock.tickAsync(60000);
    await lease.release();

    sinon.assert.calledOnce(f.leases.renew);
    sinon.assert.notCalled(f.leases.release);
    sinon.assert.notCalled(f.lost);
  });

});
