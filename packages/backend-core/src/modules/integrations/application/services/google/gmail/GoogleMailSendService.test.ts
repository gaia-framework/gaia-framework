import { expect } from 'chai';
import sinon from 'sinon';
import { GoogleMailSendService } from './GoogleMailSendService.js';
import { GoogleIntegrationAppService } from '../GoogleIntegrationAppService.js';
import { GoogleWorkspaceOperations } from '../GoogleWorkspaceOperations.js';
import { KnexGoogleIntegrationRepository } from '../../../../infrastructure/persistence/repositories/KnexGoogleIntegrationRepository.js';
import { GoogleWorkspaceGatewayImpl } from '../../../../infrastructure/services/google/GoogleWorkspaceGatewayImpl.js';
import { NodemailerGoogleMailComposer } from '../../../../infrastructure/services/google/NodemailerGoogleMailComposer.js';

describe('GoogleMailSendService', () => {
  const sandbox = sinon.createSandbox();
  let accounts: sinon.SinonStubbedInstance<GoogleIntegrationAppService>;
  let operations: sinon.SinonStubbedInstance<GoogleWorkspaceOperations>;
  let repository: sinon.SinonStubbedInstance<KnexGoogleIntegrationRepository>;
  let gateway: sinon.SinonStubbedInstance<GoogleWorkspaceGatewayImpl>;
  let mail: GoogleMailSendService;
  const authority = { abortSignal: new AbortController().signal, authorizeDispatch: async () => {} };
  const input = { providerAccountId: 'account', to: ['to@example.com'], subject: 'Subject', body: 'Hello' };

  beforeEach(() => {
    accounts = sandbox.createStubInstance(GoogleIntegrationAppService);
    accounts.withAuthorization.callsFake(async (credential, operation) => operation(credential.accessToken!));
    operations = sandbox.createStubInstance(GoogleWorkspaceOperations);
    repository = sandbox.createStubInstance(KnexGoogleIntegrationRepository);
    gateway = sandbox.createStubInstance(GoogleWorkspaceGatewayImpl);
    accounts.authorizedCredential.resolves({
      id: 'credential',
      userId: 'owner',
      provider: 'google',
      authType: 'oauth',
      providerAccountId: 'account',
      providerAccountUsername: 'from@example.com',
      accessToken: 'secret',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    repository.claimSend.callsFake(async (_owner, _key, digest) => ({ claimed: true, digest, status: 'sending' }));
    repository.finishSend.resolves();
    gateway.json.resolves({ id: 'sent-message', threadId: 'thread' });
    mail = new GoogleMailSendService(accounts, repository, gateway, operations, new NodemailerGoogleMailComposer());
  });
  afterEach(() => sandbox.restore());

  it('requires explicit sender and approved content before claiming dispatch', async () => {
    expect(await failureCode(() => mail.prepareSend('owner', { ...input, providerAccountId: undefined }))).to.equal('google_invalid_resource_id');
    expect(await failureCode(() => mail.send('owner', input))).to.equal('google_send_approval_required');
    const prepared = await mail.prepareSend('owner', input);

    expect(await failureCode(() => mail.send(
      'owner',
      { ...prepared, body: 'Changed' },
      { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest }
    )))
      .to.equal('google_send_approval_changed');

    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('sends one normalized MIME message and persists its bounded outcome', async () => {
    const prepared = await mail.prepareSend('owner', input);
    const result = await mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest });

    expect(result).to.include({ id: 'sent-message', status: 'sent' });
    expect(result).not.to.have.property('autoRecall');
    sinon.assert.calledWith(repository.claimSend, 'owner', 'run:call', prepared.digest);
    sinon.assert.calledWith(repository.finishSend, 'owner', 'run:call', 'sent');
    const raw = gateway.json.firstCall.args[4]?.raw;

    expect(typeof raw).to.equal('string');
    expect(Buffer.from(String(raw), 'base64url').toString()).to.include('From: from@example.com').and.include('To: to@example.com');
    expect(JSON.stringify(result)).not.to.include('secret');
  });

  it('returns a prior confirmed send without redispatch and never retries an ambiguous outcome', async () => {
    const prepared = await mail.prepareSend('owner', input);

    repository.claimSend.resolves({ claimed: false, digest: prepared.digest, status: 'sent', result: { id: 'prior' } });

    expect(await mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest })).to.include({ id: 'prior', deduplicated: true });

    sinon.assert.notCalled(gateway.json);
    repository.claimSend.resolves({ claimed: false, digest: prepared.digest, status: 'unknown' });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest })))
      .to.equal('google_send_outcome_unknown');

    sinon.assert.notCalled(gateway.json);
  });

  it('persists unknown outcome after provider timeout and blocks reuse with different content', async () => {
    const prepared = await mail.prepareSend('owner', input);

    gateway.json.rejects(new Error('upstream secret body'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest })))
      .to.equal('google_send_outcome_unknown');

    sinon.assert.calledWith(repository.finishSend, 'owner', 'run:call', 'unknown');
    repository.claimSend.resolves({ claimed: false, digest: 'other-hash', status: 'sent' });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest })))
      .to.equal('google_send_operation_conflict');

    sinon.assert.calledOnce(gateway.json);
  });

  it('recovers a completed receipt after its temporary attachment expires without fetching or sending again', async () => {
    operations.getDownload.resolves({
      id: 'download',
      userId: 'owner',
      providerAccountId: 'account',
      service: 'drive',
      resource: { fileId: 'file' },
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      size: 5,
      sha256: 'hash',
      expiresAt: Date.now() + 60_000
    });

    const prepared = await mail.prepareSend('owner', { ...input, attachments: [{ downloadId: 'download' }] });

    operations.getDownload.resetHistory();
    operations.getDownload.rejects(new Error('download expired'));
    repository.getSend.resolves({ digest: prepared.digest, status: 'sent', result: { id: 'prior', providerAccountId: 'account' } });
    const authorizeDispatch = sandbox.stub().resolves();

    const result = await mail.send('owner', { ...prepared }, {
      ...authority, authorizeDispatch, operationKey: 'run:call', approvedDigest: prepared.digest,
    });

    expect(result).to.include({ id: 'prior', deduplicated: true });
    sinon.assert.calledWithExactly(repository.getSend, 'owner', 'run:call');
    sinon.assert.calledOnce(authorizeDispatch);
    sinon.assert.notCalled(operations.getDownload);
    sinon.assert.notCalled(operations.download);
    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('keeps saved receipt recovery bound to approval, sender permission and the original operation', async () => {
    const prepared = await mail.prepareSend('owner', input);

    const context = { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest };
    const receipt = { digest: prepared.digest, status: 'sent', result: { id: 'prior', providerAccountId: 'account' } };
    repository.getSend.resolves(receipt);

    expect(await failureCode(() => mail.send('owner', { ...prepared, digest: 'changed' }, context)))
      .to.equal('google_send_operation_conflict');
    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...context, authorizeDispatch: async () => { throw new Error('approval cancelled'); },
    }))).to.equal('unexpected');

    repository.getSend.resolves({ ...receipt, status: 'unknown' });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, context))).to.equal('google_send_outcome_unknown');

    repository.getSend.resolves({ ...receipt, result: { ...receipt.result, providerAccountId: 'other' } });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, context))).to.equal('google_send_outcome_unknown');

    repository.getSend.resolves(receipt);
    accounts.authorizedCredential.rejects(new Error('sender disconnected'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, context))).to.equal('unexpected');

    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('binds attachments to owner-scoped hashes before approval and checks bytes before dispatch', async () => {
    operations.getDownload.resolves({
      id: 'download',
      userId: 'owner',
      providerAccountId: 'account',
      service: 'drive',
      resource: { fileId: 'file' },
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      size: 5,
      sha256: 'hash',
      expiresAt: Date.now() + 60_000
    });

    const prepared = await mail.prepareSend('owner', { ...input, attachments: [{ downloadId: 'download' }] });

    expect(prepared.attachments).to.deep.equal([{ downloadId: 'download', name: 'Report.pdf', mimeType: 'application/pdf', size: 5, sha256: 'hash' }]);
    operations.download.rejects(new Error('content changed'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest }))).to.equal('unexpected');

    sinon.assert.notCalled(repository.claimSend);
  });

  it('rejects header injection and encodes Unicode content without leaking it into headers', async () => {
    expect(await failureCode(() => mail.prepareSend('owner', { ...input, subject: 'Subject\r\nBcc: stolen@example.com' }))).to.equal('google_invalid_arguments');
    expect(await failureCode(() => mail.prepareSend('owner', { ...input, to: ['to@example.com\r\nBcc: stolen@example.com'] }))).to.equal('google_invalid_arguments');
    const prepared = await mail.prepareSend('owner', { ...input, subject: 'Résumé', body: 'Привет' });
    const mime = (await new NodemailerGoogleMailComposer().compose(prepared,
      [{ name: '報告.pdf', mimeType: 'application/pdf', bytes: Buffer.from('bytes') }], 'run:call')).toString();

    expect(mime).to.include('Subject: =?UTF-8?B?');
    expect(mime).not.to.include('Привет');
  });

  it('keeps a send uncertain when Google accepted it but durable completion failed', async () => {
    const prepared = await mail.prepareSend('owner', input);

    repository.finishSend.withArgs('owner', 'run:call', 'sent').rejects(new Error('database unavailable'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest })))
      .to.equal('google_send_outcome_unknown');

    sinon.assert.calledWithExactly(repository.finishSend, 'owner', 'run:call', 'unknown');
    repository.claimSend.resolves({ claimed: false, digest: prepared.digest, status: 'sending' });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest })))
      .to.equal('google_send_outcome_unknown');

    sinon.assert.calledOnce(gateway.json);
  });

  it('rechecks the sender capability after attachment retrieval and before claiming send authority', async () => {
    operations.getDownload.resolves({
      id: 'download',
      userId: 'owner',
      providerAccountId: 'account',
      service: 'drive',
      resource: { fileId: 'file' },
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      size: 5,
      sha256: 'hash',
      expiresAt: Date.now() + 60_000
    });

    operations.download.resolves({ reference: await operations.getDownload('owner', 'download'), bytes: Buffer.from('bytes') });
    const prepared = await mail.prepareSend('owner', { ...input, attachments: [{ downloadId: 'download' }] });

    accounts.authorizedCredential.onThirdCall().rejects(new Error('capability disabled'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, { ...authority, operationKey: 'run:call', approvedDigest: prepared.digest }))).to.equal('unexpected');

    sinon.assert.calledOnce(operations.download);
    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('does not claim or send when cancelled while an attachment is being retrieved', async () => {
    const controller = new AbortController();
    const reference = {
      id: 'download',
      userId: 'owner',
      providerAccountId: 'account',
      service: 'drive' as const,
      resource: { fileId: 'file' },
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      size: 5,
      sha256: 'hash',
      expiresAt: Date.now() + 60_000
    };
    operations.getDownload.resolves(reference);
    operations.download.callsFake(async () => {
      await Promise.resolve();

      controller.abort();

      return { reference, bytes: Buffer.from('bytes') };
    });

    const prepared = await mail.prepareSend('owner', { ...input, attachments: [{ downloadId: 'download' }] });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...authority, abortSignal: controller.signal, operationKey: 'run:call', approvedDigest: prepared.digest,
    }))).not.to.equal('none');

    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('revalidates durable approval after the send claim await before provider dispatch', async () => {
    const prepared = await mail.prepareSend('owner', input);

    const authorizeDispatch = sandbox.stub();
    authorizeDispatch.onFirstCall().resolves();
    authorizeDispatch.onSecondCall().rejects(new Error('approval is no longer valid'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...authority, authorizeDispatch, operationKey: 'run:call', approvedDigest: prepared.digest,
    }))).to.equal('unexpected');

    sinon.assert.calledOnce(repository.claimSend);
    sinon.assert.calledTwice(authorizeDispatch);
    sinon.assert.notCalled(gateway.json);
    sinon.assert.notCalled(repository.finishSend);
  });

  it('does not claim dispatch when local MIME composition fails', async () => {
    const prepared = await mail.prepareSend('owner', input);

    sandbox.stub(NodemailerGoogleMailComposer.prototype, 'compose').rejects(new Error('composition failed'));

    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...authority, operationKey: 'run:call', approvedDigest: prepared.digest,
    }))).to.equal('unexpected');

    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('rejects a sender disabled during the claim even when another account can send', async () => {
    const prepared = await mail.prepareSend('owner', input);

    accounts.availableCapabilities.resolves(['gmail.send']);
    repository.claimSend.callsFake(async (_owner, _key, digest) => {
      accounts.authorizedCredential.withArgs('owner', 'gmail.send', 'account')
        .rejects(new Error('approved sender disabled'));

      return { claimed: true, digest, status: 'sending' };
    });
    const authorizeDispatch = sandbox.stub().callsFake(async () => {
      expect(await accounts.availableCapabilities('owner')).to.include('gmail.send');
    });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...authority, authorizeDispatch, operationKey: 'run:call', approvedDigest: prepared.digest,
    }))).to.equal('unexpected');

    sinon.assert.calledTwice(authorizeDispatch);
    sinon.assert.calledOnce(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });

  it('uses refreshed sender credentials after claiming without changing the approved sender', async () => {
    const prepared = await mail.prepareSend('owner', input);
    const credential = await accounts.authorizedCredential('owner', 'gmail.send', 'account');

    repository.claimSend.callsFake(async (_owner, _key, digest) => {
      accounts.authorizedCredential.resolves({ ...credential, accessToken: 'refreshed-secret' });

      return { claimed: true, digest, status: 'sending' };
    });

    await mail.send('owner', { ...prepared }, {
      ...authority, operationKey: 'run:call', approvedDigest: prepared.digest,
    });

    sinon.assert.calledOnce(gateway.json);
    expect(gateway.json.firstCall.args[0]).to.equal('refreshed-secret');
  });

  it('requires a new preview if the sender address changes during the claim', async () => {
    const prepared = await mail.prepareSend('owner', input);
    const credential = await accounts.authorizedCredential('owner', 'gmail.send', 'account');

    repository.claimSend.callsFake(async (_owner, _key, digest) => {
      accounts.authorizedCredential.resolves({ ...credential, providerAccountUsername: 'changed@example.com' });

      return { claimed: true, digest, status: 'sending' };
    });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...authority, operationKey: 'run:call', approvedDigest: prepared.digest,
    }))).to.equal('google_send_approval_changed');

    sinon.assert.notCalled(gateway.json);
  });

  it('rechecks cancellation after asynchronous MIME composition before claiming dispatch', async () => {
    const controller = new AbortController();

    const prepared = await mail.prepareSend('owner', input);

    sandbox.stub(NodemailerGoogleMailComposer.prototype, 'compose').callsFake(async () => {
      await Promise.resolve();

      controller.abort();

      return Buffer.from('composed message');
    });

    expect(await failureCode(() => mail.send('owner', { ...prepared }, {
      ...authority, abortSignal: controller.signal, operationKey: 'run:call', approvedDigest: prepared.digest,
    }))).not.to.equal('none');

    sinon.assert.notCalled(repository.claimSend);
    sinon.assert.notCalled(gateway.json);
  });
});

async function failureCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();

    return 'none';
  } catch (error) { return error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unexpected'; }
}
