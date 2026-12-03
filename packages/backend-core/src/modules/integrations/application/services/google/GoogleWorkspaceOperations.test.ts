import { expect } from 'chai';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { GOOGLE_MAX_CONTENT_BYTES } from './GoogleWorkspaceContent.js';
import sinon from 'sinon';
import { createHash } from 'node:crypto';
import { GoogleWorkspaceOperations } from './GoogleWorkspaceOperations.js';
import { GoogleIntegrationAppService } from './GoogleIntegrationAppService.js';
import { KnexGoogleIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexGoogleIntegrationRepository.js';
import { GoogleWorkspaceGatewayImpl } from '../../../infrastructure/services/google/GoogleWorkspaceGatewayImpl.js';

describe('GoogleWorkspaceOperations', () => {
  const sandbox = sinon.createSandbox();
  let accounts: sinon.SinonStubbedInstance<GoogleIntegrationAppService>;
  let repository: sinon.SinonStubbedInstance<KnexGoogleIntegrationRepository>;
  let gateway: sinon.SinonStubbedInstance<GoogleWorkspaceGatewayImpl>;
  let operations: GoogleWorkspaceOperations;
  beforeEach(() => {
    accounts = sandbox.createStubInstance(GoogleIntegrationAppService);
    accounts.withAuthorization.callsFake(async (credential, operation) => operation(credential.accessToken!));
    repository = sandbox.createStubInstance(KnexGoogleIntegrationRepository);
    gateway = sandbox.createStubInstance(GoogleWorkspaceGatewayImpl);
    accounts.authorizedCredential.resolves({
      id: 'credential',
      userId: 'owner',
      provider: 'google',
      authType: 'oauth',
      providerAccountId: 'account',
      providerAccountUsername: 'person@example.com',
      accessToken: 'secret',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    operations = new GoogleWorkspaceOperations(accounts, repository, gateway);
  });
  afterEach(() => sandbox.restore());

  it('skips malformed Gmail search IDs while preserving valid messages and paging', async () => {
    gateway.json.onFirstCall().resolves({ messages: [{ id: {} }, { id: 'valid' }], nextPageToken: 'next' });
    gateway.json.onSecondCall().resolves({ id: {}, snippet: 'Readable excerpt' });
    const result = await operations.execute('owner', 'gmail.search', {});
    expect(result).to.include({ incomplete: true, nextPageToken: 'next' });
    const [message] = result.messages as Record<string, unknown>[];
    expect(message).to.include({ snippet: 'Readable excerpt', incomplete: true });
    expect(message).not.to.have.property('url');
    expect(gateway.json.callCount).to.equal(2);
  });

  it('binds read accounts using the requested service and preserves explicit account selection', async () => {
    expect(await operations.prepareRead('owner', 'drive.read', { fileId: 'file' }))
      .to.deep.equal({ fileId: 'file', providerAccountId: 'account' });

    sinon.assert.calledWithExactly(accounts.authorizedCredential, 'owner', 'drive.read', undefined);

    expect(await operations.prepareRead('owner', 'gmail.message', { messageId: 'message', providerAccountId: 'account' }))
      .to.deep.equal({ messageId: 'message', providerAccountId: 'account' });

    sinon.assert.calledWithExactly(accounts.authorizedCredential, 'owner', 'gmail.read', 'account');
    sinon.assert.notCalled(gateway.json);
  });

  it('uses the selected service authorization and preserves query paging with bounded source metadata', async () => {
    gateway.json.onFirstCall().resolves({ messages: [{ id: 'message' }], nextPageToken: 'next' });
    gateway.json.onSecondCall().resolves({ id: 'message', snippet: 'Preview', payload: { headers: [{ name: 'Subject', value: 'Report' }] } });

    const result = await operations.execute(
      'owner',
      'gmail.search',
      { query: 'from:person@example.com', maxResults: 2, pageToken: 'page', providerAccountId: 'account' }
    );

    sinon.assert.calledWith(accounts.authorizedCredential, 'owner', 'gmail.read', 'account');
    expect(gateway.json.firstCall.args[3]).to.include({ q: 'from:person@example.com', maxResults: '2', pageToken: 'page' });
    expect(result).to.include({ providerAccountId: 'account', nextPageToken: 'next', source: 'google-workspace' });
    expect(result).not.to.have.property('autoRecall');
    expect(JSON.stringify(result)).not.to.include('secret');
  });

  it('exports a native document as text with bounded range and supports shared-drive search', async () => {
    gateway.json.resolves({ id: 'file', name: 'Report', mimeType: 'application/vnd.google-apps.document' });
    gateway.bytes.resolves(Buffer.from('0123456789'));

    const result = await operations.execute('owner', 'drive.read', { fileId: 'file', offset: 2, limit: 4 });

    expect(result).to.include({ excerpt: '2345', nextOffset: 6, truncated: true, totalCharacters: 10 });
    sinon.assert.calledWith(gateway.bytes, 'secret', 'drive', '/files/file/export', { mimeType: 'text/plain' });
    gateway.json.resolves({ files: [] });

    await operations.execute('owner', 'drive.search', { query: "name contains 'report'" });

    expect(gateway.json.lastCall.args[3]).to.include({ supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  });

  it('persists native export extensions while preserving source metadata and ordinary download names', async () => {
    gateway.bytes.resolves(Buffer.from('bytes'));

    for (const [name, nativeMime, exportFormat, expectedName] of [
      ['Workspace report', 'application/vnd.google-apps.document', undefined, 'Workspace report.txt'],
      ['Workspace report.TXT', 'application/vnd.google-apps.document', undefined, 'Workspace report.TXT'],
      ['Workspace report', 'application/vnd.google-apps.document', 'application/pdf', 'Workspace report.pdf'],
      ['ordinary', 'text/plain', undefined, 'ordinary'],
      ['ordinary.bin', 'application/octet-stream', undefined, 'ordinary.bin'],
    ]) {
      gateway.json.resolves({ id: 'file', name, mimeType: nativeMime, size: '5' });

      const result = await operations.execute('owner', 'drive.download', { fileId: 'file', ...(exportFormat ? { mimeType: exportFormat } : {}) });

      expect(result.file).to.have.property('name', name);
      expect(result.download).to.have.property('name', expectedName);
      expect(repository.createDownload.lastCall.args[0].name).to.equal(expectedName);
    }
  });

  it('creates an owner-scoped hour-long download pointer and rechecks its bytes on retrieval', async () => {
    gateway.json.resolves({ id: 'file', name: 'report.pdf', mimeType: 'application/pdf', size: '5' });
    gateway.bytes.resolves(Buffer.from('bytes'));

    const result = await operations.execute('owner', 'drive.download', { fileId: 'file' });

    const reference = repository.createDownload.firstCall.args[0];

    expect(reference).to.include({
      userId: 'owner', providerAccountId: 'account', size: 5,
      sha256: createHash('sha256').update('bytes').digest('hex')
    });
    expect(reference.expiresAt - Date.now()).to.be.within(3_590_000, 3_600_000);
    expect(reference).not.to.have.property('bytes');
    expect(result.download).to.have.property('url', `/integrations/google/downloads/${reference.id}`);
    repository.getDownload.resolves(reference);

    expect((await operations.download('owner', reference.id)).bytes.toString()).to.equal('bytes');

    gateway.bytes.resolves(Buffer.from('changed'));
    let failure: unknown;

    try { await operations.download('owner', reference.id); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'google_resource_changed');
  });

  it('rejects inaccessible downloads and invalid Gmail message/attachment pairs', async () => {
    repository.getDownload.resolves(undefined);
    let failure: unknown;

    try { await operations.download('other', 'download'); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'google_download_not_found');
    gateway.json.withArgs('secret', 'gmail', '/messages/message').resolves({
      id: 'message',
      payload: { body: { attachmentId: 'different', size: 1 } },
    });
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/requested')
      .rejects(new AppError(404, 'Unavailable', { code: 'google_resource_not_found' }));

    try { await operations.execute('owner', 'gmail.attachment', { messageId: 'message', attachmentId: 'requested' }); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'google_resource_not_found');
    sinon.assert.notCalled(repository.createDownload);
  });

  it('resolves a nested immutable part against fresh metadata and refreshes it again for private retrieval', async () => {
    const message = (attachmentId: string) => ({
      id: 'message',
      payload: {
        mimeType: 'multipart/mixed',
        parts: [{
          mimeType: 'multipart/mixed',
          parts: [{
            partId: '1.2',
            filename: 'canonical.txt',
            mimeType: 'text/plain',
            body: { attachmentId, size: 5 },
          }],
        }],
      },
    });
    const metadata = gateway.json.withArgs('secret', 'gmail', '/messages/message');
    metadata.onFirstCall().resolves(message('current'));
    metadata.onSecondCall().resolves(message('newest'));
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/current')
      .resolves({ data: Buffer.from('bytes').toString('base64url') });
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/newest')
      .resolves({ data: Buffer.from('bytes').toString('base64url') });

    const result = await operations.execute('owner', 'gmail.attachment', {
      providerAccountId: 'account',
      messageId: 'message',
      partId: '1.2',
    });

    const reference = repository.createDownload.firstCall.args[0];
    repository.getDownload.resolves(reference);

    const downloaded = await operations.download('owner', reference.id);

    expect(result.download).to.include({ name: 'canonical.txt', mimeType: 'text/plain', size: 5 });
    expect(reference).to.include({ userId: 'owner', providerAccountId: 'account' });
    expect(reference.resource).to.deep.equal({ messageId: 'message', attachmentId: 'current', partId: '1.2' });
    expect(downloaded.bytes.toString()).to.equal('bytes');
    expect(gateway.json.args.map(args => args[2])).to.deep.equal([
      '/messages/message',
      '/messages/message/attachments/current',
      '/messages/message',
      '/messages/message/attachments/newest',
    ]);
    expect(accounts.authorizedCredential.args.every(args => args[2] === 'account')).to.equal(true);
  });

  it('supports the empty immutable root part ID without a legacy attachment ID', async () => {
    gateway.json.withArgs('secret', 'gmail', '/messages/message').resolves({
      payload: {
        partId: '',
        filename: 'root.txt',
        mimeType: 'text/plain',
        body: { attachmentId: 'current', size: 5 },
      },
    });
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/current')
      .resolves({ data: Buffer.from('bytes').toString('base64url') });

    const result = await operations.execute('owner', 'gmail.attachment', {
      messageId: 'message',
      partId: '',
    });

    expect(result.download).to.include({ name: 'root.txt', size: 5 });
    expect(repository.createDownload.firstCall.args[0].resource)
      .to.deep.equal({ messageId: 'message', attachmentId: 'current', partId: '' });
  });

  it('requires an attachment selector before requesting provider data', async () => {
    let failure: unknown;

    try {
      await operations.execute('owner', 'gmail.attachment', { messageId: 'message' });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property('statusCode', 400);
    sinon.assert.notCalled(gateway.json);
    sinon.assert.notCalled(repository.createDownload);
  });

  it('never falls back from an invalid part ID to a matching legacy attachment', async () => {
    gateway.json.resolves({
      payload: {
        partId: '1',
        body: { attachmentId: 'matching', size: 5 },
      },
    });
    let failure: unknown;

    try {
      await operations.execute('owner', 'gmail.attachment', {
        messageId: 'message',
        attachmentId: 'matching',
        partId: 'missing',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property('code', 'google_resource_not_found');
    sinon.assert.calledOnce(gateway.json);
    sinon.assert.notCalled(repository.createDownload);
  });

  it('validates an unmatched legacy ID with Gmail without borrowing another part metadata', async () => {
    gateway.json.withArgs('secret', 'gmail', '/messages/message').resolves({
      payload: {
        filename: 'different.txt',
        mimeType: 'text/plain',
        body: { attachmentId: 'changed', size: 5 },
      },
    });
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/legacy')
      .resolves({ data: Buffer.from('bytes').toString('base64url') });

    const result = await operations.execute('owner', 'gmail.attachment', {
      messageId: 'message',
      attachmentId: 'legacy',
    });

    expect(result.download).to.include({ name: 'attachment', mimeType: 'application/octet-stream', size: 5 });
    expect(repository.createDownload.firstCall.args[0].resource)
      .to.deep.equal({ messageId: 'message', attachmentId: 'legacy' });
    sinon.assert.calledWithExactly(gateway.json, 'secret', 'gmail', '/messages/message/attachments/legacy');
  });

  it('keeps canonical metadata for a matching legacy attachment ID', async () => {
    gateway.json.withArgs('secret', 'gmail', '/messages/message').resolves({
      payload: {
        filename: 'canonical.txt',
        mimeType: 'text/plain',
        body: { attachmentId: 'matching', size: 5 },
      },
    });
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/matching')
      .resolves({ data: Buffer.from('bytes').toString('base64url') });

    const result = await operations.execute('owner', 'gmail.attachment', {
      messageId: 'message',
      attachmentId: 'matching',
    });

    expect(result.download).to.include({ name: 'canonical.txt', mimeType: 'text/plain' });
  });

  for (const partId of [undefined, '1.2']) {
    it(`rejects oversized ${partId === undefined ? 'legacy' : 'stable-part'} attachments before fetching bytes`, async () => {
      gateway.json.resolves({
        payload: {
          partId: '1.2',
          body: { attachmentId: 'attachment', size: GOOGLE_MAX_CONTENT_BYTES + 1 },
        },
      });
      let failure: unknown;

      try {
        await operations.execute('owner', 'gmail.attachment', {
          messageId: 'message',
          attachmentId: 'attachment',
          ...(partId !== undefined ? { partId } : {}),
        });
      } catch (error) {
        failure = error;
      }

      expect(failure).to.have.property('code', 'google_resource_too_large');
      sinon.assert.calledOnce(gateway.json);
      sinon.assert.notCalled(repository.createDownload);
    });
  }

  it('enforces the byte limit after legacy provider pair validation', async () => {
    gateway.json.withArgs('secret', 'gmail', '/messages/message').resolves({ payload: {} });
    gateway.json.withArgs('secret', 'gmail', '/messages/message/attachments/legacy')
      .resolves({ data: Buffer.alloc(GOOGLE_MAX_CONTENT_BYTES + 1).toString('base64url') });
    let failure: unknown;

    try {
      await operations.execute('owner', 'gmail.attachment', {
        messageId: 'message',
        attachmentId: 'legacy',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property('code', 'google_resource_too_large');
    sinon.assert.notCalled(repository.createDownload);
  });

  it('defaults search pages to ten and rejects sizes outside the bounded range', async () => {
    gateway.json.resolves({ messages: [], files: [] });

    await operations.execute('owner', 'gmail.search', {});

    expect(gateway.json.lastCall.args[3]).to.include({ maxResults: '10' });

    await operations.execute('owner', 'drive.search', { maxResults: 50 });

    expect(gateway.json.lastCall.args[3]).to.include({ pageSize: '50' });

    for (const maxResults of [0, 51, 1.5]) {
      let failure: unknown;

      try { await operations.execute('owner', 'gmail.search', { maxResults }); } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'google_invalid_arguments');
    }

    sinon.assert.calledTwice(gateway.json);
  });

  it('returns explicit thread message pages and usable continuation beyond twenty messages', async () => {
    gateway.json.resolves({
      id: 'thread',
      messages: Array.from({ length: 25 }, (_, index) => ({
        id: `message-${index}`,
        payload: { mimeType: 'text/plain', body: { data: Buffer.from('a'.repeat(1500)).toString('base64url') } },
      }))
    });

    const first = await operations.execute('owner', 'gmail.thread', { threadId: 'thread' });

    expect(first).to.include({ messageOffset: 0, totalMessages: 25, truncated: true, nextMessageOffset: 20 });
    const firstMessages = first.messages as Array<Record<string, unknown>>;

    expect(firstMessages).to.have.length(20);
    expect(firstMessages[0]).to.include({ id: 'message-0', nextOffset: 1000, truncated: true, bodySourceTruncated: false });
    expect(String(firstMessages[0].excerpt)).to.have.length(1000);

    const second = await operations.execute('owner', 'gmail.thread', { threadId: 'thread', messageOffset: first.nextMessageOffset });

    expect(second).to.include({ messageOffset: 20, totalMessages: 25, truncated: false });
    expect(second).not.to.have.property('nextMessageOffset');
    expect((second.messages as Array<Record<string, unknown>>).map(message => message.id))
      .to.deep.equal(['message-20', 'message-21', 'message-22', 'message-23', 'message-24']);

    const small = await operations.execute('owner', 'gmail.thread', { threadId: 'thread', messageOffset: 3, maxMessages: 2 });

    expect(small).to.include({ messageOffset: 3, nextMessageOffset: 5 });
    expect(small.messages).to.have.length(2);
  });

  it('rejects invalid or ambiguous thread paging before requesting provider data', async () => {
    for (const args of [{ messageOffset: -1 }, { messageOffset: 0.5 }, { maxMessages: 0 }, { maxMessages: 21 }, { offset: 20 }, { limit: 5 }]) {
      let failure: unknown;

      try { await operations.execute('owner', 'gmail.thread', { threadId: 'thread', ...args }); } catch (error) { failure = error; }

      expect(failure).to.have.property('code', 'google_invalid_arguments');
    }

    sinon.assert.notCalled(gateway.json);
  });

  it('explicitly reports binary Drive content as unread and provides its private download', async () => {
    gateway.json.resolves({ id: 'file', name: 'synthetic.pdf', mimeType: 'application/pdf', size: '5' });
    gateway.bytes.resolves(Buffer.from('bytes'));

    const result = await operations.execute('owner', 'drive.read', { fileId: 'file' });

    expect(result).to.include({ status: 'download_required', contentRead: false });
    expect(result.message).to.include('was not read');
    expect(result.download).to.have.property('url');
    expect(result).not.to.have.property('excerpt');
  });
});
