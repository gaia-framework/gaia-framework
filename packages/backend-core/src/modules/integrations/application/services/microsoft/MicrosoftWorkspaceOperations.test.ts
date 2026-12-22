import { expect } from 'chai';
import sinon from 'sinon';
import { MicrosoftWorkspaceOperations } from './MicrosoftWorkspaceOperations.js';
import { message } from './MicrosoftContent.js';
import { validatedPage } from './MicrosoftPagination.js';
import { MicrosoftIntegrationAppService } from './MicrosoftIntegrationAppService.js';
import { MicrosoftGraphGatewayImpl } from '../../../infrastructure/services/microsoft/MicrosoftGraphGatewayImpl.js';
import { KnexMicrosoftIntegrationRepository } from '../../../infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import type { MicrosoftAccount } from '../../../domain/models/MicrosoftIntegration.js';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

describe('MicrosoftWorkspaceOperations', () => {

  const sandbox = sinon.createSandbox();
  let accounts: sinon.SinonStubbedInstance<MicrosoftIntegrationAppService>;
  let graph: sinon.SinonStubbedInstance<MicrosoftGraphGatewayImpl>;
  let repository: sinon.SinonStubbedInstance<KnexMicrosoftIntegrationRepository>;
  let service: MicrosoftWorkspaceOperations;
  beforeEach(() => {
    accounts = sandbox.createStubInstance(MicrosoftIntegrationAppService);
    graph = sandbox.createStubInstance(MicrosoftGraphGatewayImpl);
    repository = sandbox.createStubInstance(KnexMicrosoftIntegrationRepository);
    accounts.authorizedAccount.resolves({ providerAccountId: 'tenant:a' } as MicrosoftAccount);
    accounts.withAccess.callsFake(async (_user, _id, _capability, action) =>
      action(
        'secret',
        { providerAccountId: 'tenant:a' } as MicrosoftAccount,
        async () => undefined,
        async () => undefined,
      ),
    );
    graph.request.resolves({});
    graph.download.resolves(Buffer.from('hello text'));
    service = new MicrosoftWorkspaceOperations(accounts, repository, graph);
  });
  afterEach(() => sandbox.restore());
  it('preserves mail source truncation and treats a malformed body as absent', () => {
    expect(message({ body: { content: { raw: 'text' } } })).to.include({ excerpt: '', bodySourceTruncated: false });
    expect(message({ body: { content: 'a'.repeat(128_001) } })).to.include({ totalCharacters: 128_000, bodySourceTruncated: true });
  });
  it('freezes reads to the selected default account without persisting a token', async () => {
    const prepared = await service.prepareRead('owner', 'outlook.search', { query: 'report' });

    expect(prepared).to.deep.equal({ providerAccountId: 'tenant:a', query: 'report' });

    await service.execute('owner', 'outlook.search', prepared);

    expect(accounts.withAccess.firstCall.args.slice(0, 3)).to.deep.equal([
      'owner',
      'tenant:a',
      'outlook.read',
    ]);
  });
  it('cancels a message read after the first GET without requesting attachment metadata', async () => {
    const controller = new AbortController();
    const reason = new Error('Owned read cancelled');
    graph.request.callsFake(async () => {
      controller.abort(reason);

      return { id: 'message' };
    });

    const failure = await service.execute('owner', 'outlook.message', { messageId: 'message' }, controller.signal)
      .catch((error: unknown) => error);

    expect(failure).to.equal(reason);
    expect(graph.request.calledOnce).to.equal(true);
    expect(graph.request.firstCall.args[4]).to.equal(controller.signal);
    expect(graph.download.called || repository.createDownload.called).to.equal(false);
  });

  it('cancels OneDrive search before exact-path fallback and attachment reads before download', async () => {
    for (const operation of ['onedrive.search', 'outlook.attachment'] as const) {
      const controller = new AbortController();
      graph.request.resetHistory();
      graph.request.callsFake(async () => {
        controller.abort();

        return { value: [], '@odata.type': '#microsoft.graph.fileAttachment', size: 5 };
      });

      const failure = await service.execute('owner', operation, {
        query: 'synthetic.txt', messageId: 'message', attachmentId: 'attachment',
      }, controller.signal).catch((error: unknown) => error);

      expect(failure).to.equal(controller.signal.reason);
      expect(graph.request.calledOnce).to.equal(true);
      expect(graph.request.firstCall.args[4]).to.equal(controller.signal);
      expect(graph.download.called || repository.createDownload.called).to.equal(false);
    }
  });

  it('passes cancellation to content downloads and avoids persisting a cancelled reference', async () => {
    const controller = new AbortController();
    graph.request.resolves({ id: 'file', name: 'file.txt', size: 10, file: { mimeType: 'text/plain' } });
    graph.download.callsFake(async () => {
      controller.abort();

      return Buffer.from('hello text');
    });

    const failure = await service.execute('owner', 'onedrive.download', { itemId: 'file' }, controller.signal)
      .catch((error: unknown) => error);

    expect(failure).to.equal(controller.signal.reason);
    expect(graph.download.firstCall.args[2]).to.equal(controller.signal);
    expect(repository.createDownload.called).to.equal(false);
  });
  it('bounds pages to default ten and maximum fifty and rejects page tokens for another collection', async () => {
    graph.request.resolves({
      value: Array.from({ length: 60 }, (_, index) => ({ id: `id-${index}` })),
    });

    const result = await service.execute('owner', 'onedrive.browse', {});

    expect(result.files).to.have.length(10);
    expect(String(graph.request.firstCall.args[2])).to.include('%24top=10');

    await rejected(() => service.execute('owner', 'onedrive.browse', { maxResults: 51 }));

    for (const page of [
      'https://graph.microsoft.com/v1.0/me/messages?$top=10',
      'https://evil.example/v1.0/me/drive/root/children',
    ])
      expect(() => validatedPage(page, '/me/drive/root/children')).to.throw('another collection');
  });
  it('returns supported text excerpts and explicitly marks unsupported binary formats as unread', async () => {
    graph.request.resolves({
      id: 'item',
      name: 'file.txt',
      size: 10,
      file: { mimeType: 'text/plain' },
    });

    const text = await service.execute('owner', 'onedrive.read', {
      itemId: 'item',
      offset: 1,
      limit: 3,
    });

    expect(text).to.include({ excerpt: 'ell', nextOffset: 4, truncated: true });
    graph.request.resolves({
      id: 'item',
      name: 'file.pdf',
      size: 10,
      file: { mimeType: 'application/pdf' },
    });

    const binary = await service.execute('owner', 'onedrive.read', { itemId: 'item' });

    expect(binary).to.include({ status: 'download_required' });
    expect(binary).not.to.have.property('excerpt');
    const reference = repository.createDownload.lastCall.args[0];

    expect(reference.expiresAt - Date.now()).to.be.within(3_599_000, 3_600_000);
    expect(reference).to.include({ userId: 'owner', providerAccountId: 'tenant:a', size: 10 });
  });
  it('revalidates owned downloads and rejects provider content changed after approval', async () => {
    graph.request.resolves({
      id: 'item',
      name: 'file.txt',
      size: 10,
      file: { mimeType: 'text/plain' },
    });

    await service.execute('owner', 'onedrive.download', { itemId: 'item' });

    const reference = repository.createDownload.firstCall.args[0];
    repository.getDownload.withArgs('owner', reference.id).resolves(reference);

    const downloaded = await service.download('owner', reference.id);

    expect(downloaded.bytes.toString()).to.equal('hello text');
    graph.download.resolves(Buffer.from('new text'));

    await rejected(() => service.download('owner', reference.id));
    await rejected(() => service.download('other', reference.id));
  });
  it('retrieves only file attachments under their exact owning message and preserves safe metadata', async () => {
    graph.request.resolves({
      '@odata.type': '#microsoft.graph.fileAttachment',
      id: 'attachment',
      name: 'note.txt',
      contentType: 'text/plain',
      size: 10,
    });

    await service.execute('owner', 'outlook.attachment', {
      messageId: 'message=id',
      attachmentId: 'attachment',
    });

    expect(graph.download.firstCall.args[1]).to.equal(
      '/me/messages/message%3Did/attachments/attachment/$value',
    );
    graph.request.resolves({ '@odata.type': '#microsoft.graph.referenceAttachment' });

    await rejected(() =>
      service.execute('owner', 'outlook.attachment', { messageId: 'message', attachmentId: 'ref' }),
    );
  });

  it('resolves one exact filename in the selected root when provider search misses an existing file', async () => {
    graph.request.onFirstCall().resolves({ value: [] });
    graph.request.onSecondCall().resolves(fileMetadata('report.txt'));

    const result = await service.execute('owner', 'onedrive.search', { query: 'report.txt' });

    expect(result.files).to.have.length(1);
    expect(result).to.include({ matchSource: 'exact_path', providerAccountId: 'tenant:a' });
    expect(result.limitation).to.include('selected folder').and.include('completeness is unverified');
    expect(graph.request.callCount).to.equal(2);
    expect(graph.request.secondCall.args.slice(0, 3)).to.deep.equal([
      'secret',
      'GET',
      '/me/drive/root:/report.txt?%24select=id%2Cname%2Csize%2Cfile%2Cfolder%2CparentReference%2ClastModifiedDateTime%2CwebUrl',
    ]);
    expect(graph.download.called).to.equal(false);
  });

  it('accepts a case-insensitive exact filename and preserves its actual provider casing', async () => {
    graph.request.onFirstCall().resolves({ value: [] });
    graph.request.onSecondCall().resolves(fileMetadata('report.txt'));

    const result = await service.execute('owner', 'onedrive.search', { query: 'REPORT.TXT' });

    expect(result.files).to.be.an('array').with.length(1);
    expect(result).to.have.nested.property('files[0].name', 'report.txt');
    expect(result.matchSource).to.equal('exact_path');
    expect(graph.request.secondCall.args[2]).to.include('/me/drive/root:/REPORT.TXT?');
  });

  it('keeps exact child resolution in the selected drive and folder and encodes reserved filename characters', async () => {
    const name = "O'Brien #100%.txt";
    graph.request.onFirstCall().resolves({ value: [] });
    graph.request.onSecondCall().resolves({
      ...fileMetadata(name),
      parentReference: { driveId: 'drive=owned', id: 'folder=owned' },
    });

    const result = await service.execute('owner', 'onedrive.search', {
      query: name,
      driveId: 'drive=owned',
      itemId: 'folder=owned',
      maxResults: 1,
    });

    expect(result.files).to.have.length(1);
    expect(graph.request.secondCall.args[2]).to.include(
      "/drives/drive%3Downed/items/folder%3Downed:/O'Brien%20%23100%25.txt?",
    );
    expect(String(graph.request.firstCall.args[2])).to.include("O''Brien%20%23100%25.txt");
  });

  it('supports an explicitly selected drive root without changing indexed search results', async () => {
    graph.request.onFirstCall().resolves({ value: [] });
    graph.request.onSecondCall().resolves({
      ...fileMetadata('report.txt'),
      parentReference: { driveId: 'drive=owned', id: 'root' },
    });

    await service.execute('owner', 'onedrive.search', {
      query: 'report.txt',
      driveId: 'drive=owned',
    });

    expect(graph.request.secondCall.args[2]).to.include('/drives/drive%3Downed/root:/report.txt?');

    graph.request.resetHistory();
    graph.request.resetBehavior();
    graph.request.resolves({ value: [fileMetadata('report.txt')] });

    const indexed = await service.execute('owner', 'onedrive.search', { query: 'report.txt' });

    expect(indexed.files).to.have.length(1);
    expect(indexed).not.to.have.property('matchSource');
    expect(indexed).not.to.have.property('limitation');
    expect(graph.request.callCount).to.equal(1);
  });

  it('does not interpret full-text expressions, paths, controls or oversized queries as exact filenames', async () => {
    for (const query of [
      'quarterly results',
      'README',
      'report*.txt',
      'name:report.txt',
      '"report.txt"',
      'folder/report.txt',
      '..\\report.txt',
      'report AND notes.txt',
      'report (final).txt',
      ' report.txt',
      'report.txt ',
      'report\n.txt',
      'report\u007f.txt',
      'report.txt?token=x',
      `${'a'.repeat(252)}.txt`,
    ]) {
      graph.request.resetHistory();
      graph.request.resolves({ value: [] });

      const result = await service.execute('owner', 'onedrive.search', { query });

      expect(result.files, query).to.deep.equal([]);
      expect(graph.request.callCount, query).to.equal(1);
    }
  });

  it('returns no matches only for a genuine exact-path provider 404 and preserves other failures', async () => {
    graph.request.onFirstCall().resolves({ value: [] });
    graph.request.onSecondCall().rejects(
      new ExternalProviderRejection(404, 'Not found.', 'microsoft_resource_not_found'),
    );

    const missing = await service.execute('owner', 'onedrive.search', { query: 'missing.txt' });

    expect(missing.files).to.deep.equal([]);
    expect(missing).not.to.have.property('matchSource');

    for (const error of [
      new ExternalProviderRejection(403, 'Denied.', 'microsoft_forbidden'),
      new ExternalProviderRejection(429, 'Wait.', 'microsoft_throttled', 12),
      new AppError(502, 'Provider unavailable.'),
      new AppError(404, 'Local state unavailable.'),
    ]) {
      graph.request.resetHistory();
      graph.request.resetBehavior();
      graph.request.onFirstCall().resolves({ value: [] });
      graph.request.onSecondCall().rejects(error);

      const lookupFailure = await failure(() =>
        service.execute('owner', 'onedrive.search', { query: 'report.txt' }),
      );

      expect(lookupFailure).to.equal(error);
      expect(graph.request.callCount).to.equal(2);

      graph.request.resetHistory();
      graph.request.resetBehavior();
      graph.request.rejects(error);

      const searchFailure = await failure(() =>
        service.execute('owner', 'onedrive.search', { query: 'report.txt' }),
      );

      expect(searchFailure).to.equal(error);
      expect(graph.request.callCount).to.equal(1);
    }
  });

  it('does not resolve an empty continuation page or a page with a next link', async () => {
    const page = "https://graph.microsoft.com/v1.0/me/drive/root/search(q='report.txt')?$skiptoken=next";
    graph.request.resolves({ value: [] });

    await service.execute('owner', 'onedrive.search', {
      query: 'report.txt',
      pageToken: page,
    });

    expect(graph.request.callCount).to.equal(1);

    graph.request.resetHistory();
    graph.request.resolves({ value: [], '@odata.nextLink': page });

    const result = await service.execute('owner', 'onedrive.search', { query: 'report.txt' });

    expect(result).to.have.property('nextPageToken', page);
    expect(graph.request.callCount).to.equal(1);
  });

  it('rejects foreign search pagination before exact resolution', async () => {
    const foreign = 'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=next';

    await rejected(() => service.execute('owner', 'onedrive.search', {
      query: 'report.txt',
      pageToken: foreign,
    }));

    expect(graph.request.called).to.equal(false);
    graph.request.resolves({ value: [], '@odata.nextLink': foreign });

    await rejected(() => service.execute('owner', 'onedrive.search', { query: 'report.txt' }));

    expect(graph.request.callCount).to.equal(1);
  });

  it('fails closed on a mismatched or malformed exact-path file instead of reporting a match', async () => {
    for (const metadata of [
      { ...fileMetadata('report.txt'), id: 'bad id' },
      fileMetadata('other.txt'),
      { ...fileMetadata('report.txt'), file: null },
      { ...fileMetadata('report.txt'), file: [] },
      { ...fileMetadata('report.txt'), folder: {} },
      { ...fileMetadata('report.txt'), size: -1 },
      { ...fileMetadata('report.txt'), size: Number.MAX_SAFE_INTEGER + 1 },
      {
        ...fileMetadata('report.txt'),
        parentReference: { driveId: 'foreign', id: 'folder=owned' },
      },
      {
        ...fileMetadata('report.txt'),
        parentReference: { driveId: 'drive=owned', id: 'foreign' },
      },
    ]) {
      graph.request.resetHistory();
      graph.request.resetBehavior();
      graph.request.onFirstCall().resolves({ value: [] });
      graph.request.onSecondCall().resolves(metadata);

      const error = await failure(() => service.execute('owner', 'onedrive.search', {
        query: 'report.txt',
        driveId: 'drive=owned',
        itemId: 'folder=owned',
      }));

      expect(error).to.be.instanceOf(AppError).and.have.property('statusCode', 502);
      expect(graph.download.called).to.equal(false);
    }
  });
});

function fileMetadata(name: string) {
  return {
    id: 'item',
    name,
    size: 70,
    file: { mimeType: 'text/plain' },
    parentReference: { driveId: 'drive=owned', id: 'folder=owned' },
  };
}

async function failure(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }

  return undefined;
}

async function rejected(action: () => Promise<unknown>): Promise<void> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.be.instanceOf(Error);
}
