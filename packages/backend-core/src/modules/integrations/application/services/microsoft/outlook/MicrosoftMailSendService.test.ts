import { expect } from 'chai';
import sinon from 'sinon';
import { MicrosoftMailSendService } from './MicrosoftMailSendService.js';
import { MicrosoftIntegrationAppService } from '../MicrosoftIntegrationAppService.js';
import { MicrosoftWorkspaceOperations } from '../MicrosoftWorkspaceOperations.js';
import { MicrosoftGraphGatewayImpl } from '../../../../infrastructure/services/microsoft/MicrosoftGraphGatewayImpl.js';
import { ApprovedExternalOperationService } from '../../ApprovedExternalOperationService.js';
import type { MicrosoftAccount } from '../../../../domain/models/MicrosoftIntegration.js';

describe('MicrosoftMailSendService', () => {
  const sandbox = sinon.createSandbox();
  let accounts: sinon.SinonStubbedInstance<MicrosoftIntegrationAppService>;
  let downloads: sinon.SinonStubbedInstance<MicrosoftWorkspaceOperations>;
  let graph: sinon.SinonStubbedInstance<MicrosoftGraphGatewayImpl>;
  let approved: sinon.SinonStubbedInstance<ApprovedExternalOperationService>;
  let service: MicrosoftMailSendService;
  const args = {
    providerAccountId: 'tenant:local',
    to: ['to@example.com'],
    cc: ['cc@example.com'],
    bcc: ['bcc@example.com'],
    subject: 'Subject',
    body: 'Exact body',
  };
  beforeEach(() => {
    accounts = sandbox.createStubInstance(MicrosoftIntegrationAppService);
    downloads = sandbox.createStubInstance(MicrosoftWorkspaceOperations);
    graph = sandbox.createStubInstance(MicrosoftGraphGatewayImpl);
    approved = sandbox.createStubInstance(ApprovedExternalOperationService);
    accounts.withAccess.callsFake(async (_user, _account, _capability, action) =>
      action(
        'access',
        { providerAccountId: args.providerAccountId } as MicrosoftAccount,
        async () => undefined,
        async () => undefined,
      ),
    );
    graph.request.callsFake(async (_token, method) =>
      method === 'GET' ? { mail: 'sender@example.com' } : { httpStatus: 202 },
    );
    approved.execute.callsFake(async (_identity, _context, revalidate, dispatch) => {
      await revalidate();

      return dispatch(() => undefined);
    });
    service = new MicrosoftMailSendService(accounts, downloads, graph, approved);
  });
  afterEach(() => sandbox.restore());
  it('binds every recipient/body field and sender to the digest and reports accepted rather than delivered', async () => {
    const preview = await service.prepareSend('owner', args);

    const authority = sandbox.stub().resolves();

    const result = await service.send('owner', preview as unknown as Record<string, unknown>, {
      operationKey: 'run:call',
      approvedDigest: preview.digest,
      abortSignal: new AbortController().signal,
      authorizeDispatch: authority,
    });

    expect(result).to.include({ status: 'accepted', deliveryConfirmed: false });
    const dispatch = graph.request.getCalls().find((call) => call.args[1] === 'POST')!;

    expect(dispatch.args[2]).to.equal('/me/sendMail');
    expect(dispatch.args[3]).to.deep.equal({
      saveToSentItems: true,
      message: {
        subject: args.subject,
        body: { contentType: 'Text', content: args.body },
        toRecipients: [{ emailAddress: { address: 'to@example.com' } }],
        ccRecipients: [{ emailAddress: { address: 'cc@example.com' } }],
        bccRecipients: [{ emailAddress: { address: 'bcc@example.com' } }],
        attachments: [],
      },
    });
    expect(authority.calledOnce).to.equal(true);

    const changed = await service.prepareSend('owner', { ...args, bcc: [] });

    expect(changed.digest).not.to.equal(preview.digest);
  });
  it('replays durable succeeded receipts without fetching expired attachments or contacting Graph', async () => {
    approved.execute.resolves({ status: 'accepted', deduplicated: true });

    const result = await service.send(
      'owner',
      { providerAccountId: args.providerAccountId, digest: 'a'.repeat(64) },
      {
        operationKey: 'run:call',
        approvedDigest: 'a'.repeat(64),
        abortSignal: new AbortController().signal,
        authorizeDispatch: async () => undefined,
      },
    );

    expect(result).to.include({ deduplicated: true });
    expect(graph.request.called).to.equal(false);
    expect(downloads.download.called).to.equal(false);
  });
  it('rejects changed approved bodies and enforces attachment count and 2 MiB total bytes', async () => {
    const preview = await service.prepareSend('owner', args);
    await rejected(() =>
      service.send(
        'owner',
        { ...preview, body: 'altered' },
        {
          operationKey: 'run:call',
          approvedDigest: preview.digest,
          abortSignal: new AbortController().signal,
          authorizeDispatch: async () => undefined,
        },
      ),
    );

    expect(graph.request.getCalls().some((call) => call.args[1] === 'POST')).to.equal(false);

    await rejected(() =>
      service.prepareSend('owner', {
        ...args,
        attachments: Array.from({ length: 11 }, () => ({ downloadId: 'ref' })),
      }),
    );

    downloads.getDownload.resolves({
      id: 'ref',
      userId: 'owner',
      providerAccountId: 'tenant:local',
      service: 'onedrive',
      resource: { itemId: 'file' },
      name: 'large',
      mimeType: 'text/plain',
      size: 2 * 1024 * 1024 + 1,
      sha256: 'hash',
      expiresAt: Date.now() + 1000,
    });

    await rejected(() =>
      service.prepareSend('owner', { ...args, attachments: [{ downloadId: 'ref' }] }),
    );
  });
  it('sends replies only through the exact approved source message', async () => {
    const preview = await service.prepareSend('owner', { ...args, replyToMessageId: 'source=id' });
    await service.send('owner', preview as unknown as Record<string, unknown>, {
      operationKey: 'run:reply',
      approvedDigest: preview.digest,
      abortSignal: new AbortController().signal,
      authorizeDispatch: async () => undefined,
    });

    expect(graph.request.getCalls().find((call) => call.args[1] === 'POST')!.args[2]).to.equal(
      '/me/messages/source%3Did/reply',
    );
  });
});

async function rejected(action: () => Promise<unknown>): Promise<void> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.be.instanceOf(Error);
}
