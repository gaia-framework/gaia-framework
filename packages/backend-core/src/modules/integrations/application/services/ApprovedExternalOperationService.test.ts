import { expect } from 'chai';
import sinon from 'sinon';
import { ApprovedExternalOperationService } from './ApprovedExternalOperationService.js';
import { KnexExternalOperationRepository } from '../../infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { ExternalProviderRejection } from '../../../../shared/integrations/ExternalProviderRejection.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { ApprovedExternalOperationFailure } from '../../../../shared/integrations/ApprovedExternalOperationFailure.js';

describe('ApprovedExternalOperationService dispatch outcomes', () => {
  const sandbox = sinon.createSandbox();
  const identity = {
    userId: 'owner',
    operationKey: 'run:call',
    provider: 'google' as const,
    providerAccountId: 'account',
    operation: 'calendar.create',
    digest: 'hash'
  };
  let repository: sinon.SinonStubbedInstance<KnexExternalOperationRepository>;
  let service: ApprovedExternalOperationService;
  let controller: AbortController;

  beforeEach(() => {
    repository = sandbox.createStubInstance(KnexExternalOperationRepository);
    repository.claim.callsFake(async value => ({ ...value, claimed: true, status: 'dispatching' }));
    repository.finish.resolves();
    repository.reconcile.resolves();
    controller = new AbortController();
    service = new ApprovedExternalOperationService(repository);
  });

  afterEach(() => sandbox.restore());

  const validate = async () => {};
  const dispatch = async (mark: () => void) => {
    mark();

    return { eventId: 'event' };
  };
  function context() {
    return {
      operationKey: identity.operationKey,
      approvedDigest: identity.digest,
      abortSignal: controller.signal,
      authorizeDispatch: validate
    };
  }

  it('records stale approval and revoked authority as not dispatched, retaining the original error', async () => {
    const rejection = new AppError(409, 'Stale approval.', { code: 'calendar_approval_changed' });

    const outcome = await failure(() => service.execute(identity, context(), async () => { throw rejection; }, dispatch));

    expect(outcome).to.be.instanceOf(ApprovedExternalOperationFailure).and.include({ code: 'calendar_approval_changed', outcome: 'not_executed', cause: rejection });
    sinon.assert.calledWith(repository.finish, identity, 'not_dispatched');
    sinon.assert.notCalled(repository.reconcile);
  });

  it('reports early cancellation only to callers that require a definitive receipt', async () => {
    const write = sandbox.spy(dispatch);
    controller.abort();
    expect(await failure(() => service.execute(identity, context(), validate, write))).to.equal(controller.signal.reason);
    const outcome = await failure(() => service.execute(identity, context(), validate, write, { reportCancellation: true }));
    expect(outcome).to.be.instanceOf(ApprovedExternalOperationFailure).and.include({ outcome: 'not_executed' });
    sinon.assert.notCalled(repository.claim);
    sinon.assert.notCalled(write);
  });

  it('records cancellation while storage is awaited without dispatching', async () => {
    repository.claim.callsFake(async value => {
      controller.abort();

      return { ...value, claimed: true, status: 'dispatching' };
    });
    const write = sandbox.spy(dispatch);

    await failure(() => service.execute(identity, context(), validate, write));

    sinon.assert.calledWith(repository.finish, identity, 'cancelled');
    sinon.assert.notCalled(write);
  });

  it('records definitive HTTP rejection as failed with a bounded Retry-After and never reclaims it', async () => {
    const rejection = new ExternalProviderRejection(429, 'Rate limited.', 'provider_rate_limited', 100_000);

    const result = await failure(() => service.execute(identity, context(), validate, async mark => {
      mark();
      throw rejection;
    }));

    expect(result).to.be.instanceOf(ApprovedExternalOperationFailure).and.include({ code: 'provider_rate_limited', outcome: 'not_executed', cause: rejection });
    expect(rejection.retryAfterSeconds).to.equal(3600);
    sinon.assert.calledWith(
      repository.finish,
      identity,
      'failed',
      { code: 'provider_rate_limited', retryAfterSeconds: 3600 }
    );
    repository.claim.callsFake(async value => ({ ...value, claimed: false, status: 'failed' }));
    const write = sandbox.spy(dispatch);

    expect(await failure(() => service.execute(identity, context(), validate, write))).to.have.property(
      'code',
      'external_operation_failed'
    );

    sinon.assert.notCalled(write);
  });

  it('keeps network timeout uncertain and reconciles only through a read-only provider lookup', async () => {
    const write = sandbox.spy(async (mark: () => void) => {
      mark();
      throw new Error('timeout');
    });
    const lookup = sandbox.stub().resolves({ eventId: 'existing', status: 'succeeded' });

    const result = await service.execute(identity, context(), validate, write, { reconcile: lookup });

    expect(result).to.include({ eventId: 'existing', reconciled: true });
    sinon.assert.calledOnce(write);
    sinon.assert.calledOnce(lookup);
    sinon.assert.calledWith(repository.finish, identity, 'unknown');
    sinon.assert.calledWith(repository.reconcile, identity, { eventId: 'existing', status: 'succeeded' });
  });

  it('can reconcile a crash-left operation without revalidation or redispatch and never treats absence as permission to retry', async () => {
    repository.claim.callsFake(async value => ({ ...value, claimed: false, status: 'dispatching' }));
    const write = sandbox.spy(dispatch);
    const verify = sandbox.spy(validate);

    expect(await service.execute(identity, context(), verify, write, { reconcile: async () => ({ eventId: 'found' }) })).to.include({ eventId: 'found', reconciled: true });

    sinon.assert.notCalled(write);
    sinon.assert.notCalled(verify);

    expect(await failure(() => service.execute(identity, context(), verify, write, { reconcile: async () => undefined }))).to.have.property(
      'code',
      'external_outcome_unknown'
    );

    sinon.assert.notCalled(write);
  });

  it('retains an uncertain public outcome when provider confirmation cannot be durably recorded', async () => {
    repository.claim.callsFake(async value => ({ ...value, claimed: false, status: 'unknown' }));
    repository.reconcile.rejects(new Error('private database coordinates'));

    const result = await failure(() => service.execute(identity, context(), validate, dispatch, { reconcile: async () => ({ eventId: 'found' }) }));

    expect(result).to.be.instanceOf(ApprovedExternalOperationFailure).and.include({ code: 'external_outcome_unknown', outcome: 'unknown' });
    expect(String(result)).not.to.include('private database');
  });
});

async function failure(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();

    return undefined;
  } catch (error) { return error; }
}
