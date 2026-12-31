import { createHash, randomBytes } from 'node:crypto';
import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import type { MicrosoftGraphGateway } from '../../ports/providers/MicrosoftGraphGateway.js';
import type { MicrosoftIntegrationRepository } from '../../../domain/ports/repositories/MicrosoftIntegrationRepository.js';
import type { MicrosoftDownloadReference } from '../../../domain/models/MicrosoftIntegration.js';
import type {
  MicrosoftDownloadDto,
  MicrosoftOperation,
} from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { MicrosoftIntegrationAppService } from './MicrosoftIntegrationAppService.js';
import {
  boundedString,
  driveItem,
  encodedId,
  excerpt,
  id,
  invalid,
  message,
  object,
  optionalAccount,
  pageSize,
  text,
} from './MicrosoftContent.js';
import { validatedPage, collectionPage } from './MicrosoftPagination.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';

const MAX_BYTES = 10 * 1024 * 1024;
const MAIL_FIELDS =
  'id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments,webLink';
const DRIVE_FIELDS = 'id,name,size,file,folder,parentReference,lastModifiedDateTime,webUrl';

@injectable()
export class MicrosoftWorkspaceOperations {
  constructor(
    @inject(IntegrationTypes.MicrosoftIntegrationAppService)
    private readonly integrations: MicrosoftIntegrationAppService,
    @inject(IntegrationTypes.MicrosoftIntegrationRepository)
    private readonly repository: MicrosoftIntegrationRepository,
    @inject(IntegrationTypes.MicrosoftGraphGateway) private readonly graph: MicrosoftGraphGateway,
  ) {}

  async prepareRead(
    userId: string,
    operation: Exclude<MicrosoftOperation, 'outlook.send'>,
    args: Record<string, unknown>,
  ) {
    const account = await this.integrations.authorizedAccount(
      userId,
      operation.startsWith('outlook.') ? 'outlook.read' : 'onedrive.read',
      optionalAccount(args),
    );

    return { ...args, providerAccountId: account.providerAccountId };
  }

  async execute(
    userId: string,
    operation: Exclude<MicrosoftOperation, 'outlook.send'>,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const capability = operation.startsWith('outlook.') ? 'outlook.read' : 'onedrive.read';

    return this.integrations.withAccess(
      userId,
      optionalAccount(args),
      capability,
      async (token, account) => {
        const result = await this.read(userId, account.providerAccountId, token, operation, args, abortSignal);

        return {
          ...result,
          providerAccountId: account.providerAccountId,
          source: 'microsoft-graph',
        };
      },
      abortSignal,
    );
  }

  private async read(
    userId: string,
    accountId: string,
    token: string,
    operation: Exclude<MicrosoftOperation, 'outlook.send'>,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    abortSignal?.throwIfAborted();
    if (operation === 'outlook.search') return this.searchMail(token, args, undefined, abortSignal);
    if (operation === 'outlook.conversation')
      return this.searchMail(token, args, id(args.conversationId), abortSignal);

    if (operation === 'outlook.message') {
      const path = `/me/messages/${encodedId(args.messageId)}`;

      const item = await this.graph.request(token, 'GET', `${path}?$select=${MAIL_FIELDS}`, undefined, abortSignal);
      abortSignal?.throwIfAborted();
      const attachments = await this.graph.request(
        token,
        'GET',
        `${path}/attachments?$select=id,name,contentType,size,isInline&$top=50`,
        undefined,
        abortSignal,
      );
      abortSignal?.throwIfAborted();

      return { message: message({ ...item, attachments: attachments.value }, args) };
    }
    if (operation === 'outlook.attachment')
      return { download: await this.attachmentDownload(userId, accountId, token, args, abortSignal) };
    if (operation === 'onedrive.search' || operation === 'onedrive.browse')
      return this.searchDrive(token, operation, args, abortSignal);

    const path = itemPath(args);

    const metadata = await this.graph.request(token, 'GET', `${path}?$select=${DRIVE_FIELDS}`, undefined, abortSignal);
    abortSignal?.throwIfAborted();
    if (operation === 'onedrive.metadata') return { file: driveItem(metadata) };
    if (metadata.folder) throw invalid('Choose a file rather than a OneDrive folder.');
    if (Number(metadata.size) > MAX_BYTES) throw tooLarge();

    const bytes = await this.graph.download(token, `${path}/content`, abortSignal);
    abortSignal?.throwIfAborted();
    const mimeType = text(object(metadata.file).mimeType, 127) ?? 'application/octet-stream';
    if (
      operation === 'onedrive.read' &&
      /^(text\/|application\/(json|xml|javascript))/.test(mimeType)
    )
      return { file: driveItem(metadata), ...excerpt(bytes.toString('utf8'), args) };

    const download = await this.persistDownload(
      {
        userId,
        providerAccountId: accountId,
        service: 'onedrive',
        resource: {
          itemId: id(args.itemId),
          ...(args.driveId !== undefined ? { driveId: id(args.driveId) } : {}),
        },
        name: text(metadata.name, 255) ?? 'download',
        mimeType,
      },
      bytes,
    );

    return {
      file: driveItem(metadata),
      status: operation === 'onedrive.read' ? 'download_required' : 'download_ready',
      download,
    };
  }

  private async searchMail(
    token: string,
    args: Record<string, unknown>,
    conversationId?: string,
    abortSignal?: AbortSignal
  ) {
    const parameters = new URLSearchParams({ $select: MAIL_FIELDS, $top: String(pageSize(args)) });

    if (conversationId)
      parameters.set('$filter', `conversationId eq '${conversationId.replaceAll("'", "''")}'`);
    else if (args.query !== undefined)
      parameters.set(
        '$search',
        `"${boundedString(args.query, 1024, 'Outlook search').replace(/["\\]/g, ' ')}"`,
      );

    const result = await this.graph.request(
      token,
      'GET',
      collectionPage('/me/messages', parameters, args),
      undefined,
      abortSignal,
    );
    abortSignal?.throwIfAborted();

    return {
      messages: Array.isArray(result.value)
        ? result.value.slice(0, pageSize(args)).map((item) => message(item, { limit: 1000 }))
        : [],
      ...(result['@odata.nextLink']
        ? { nextPageToken: validatedPage(result['@odata.nextLink'], '/me/messages') }
        : {}),
    };
  }

  private async searchDrive(
    token: string,
    operation: 'onedrive.search' | 'onedrive.browse',
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ) {
    const root = args.itemId === undefined ? driveRoot(args) : itemPath(args);
    const query = operation === 'onedrive.search'
      ? boundedString(args.query, 1024, 'OneDrive search')
      : undefined;
    const collection =
      query !== undefined
        ? `${root}/search(q='${encodeURIComponent(query.replaceAll("'", "''"))}')`
        : `${root}/children`;
    const parameters = new URLSearchParams({ $select: DRIVE_FIELDS, $top: String(pageSize(args)) });

    const result = await this.graph.request(
      token,
      'GET',
      collectionPage(collection, parameters, args),
      undefined,
      abortSignal,
    );
    abortSignal?.throwIfAborted();
    const nextPageToken = result['@odata.nextLink']
      ? validatedPage(result['@odata.nextLink'], collection)
      : undefined;

    if (canResolveExactFilename(query, args, result)) {
      const exact = await this.exactChild(token, root, query, args, abortSignal);

      if (exact) {
        return {
          files: [driveItem(exact)],
          matchSource: 'exact_path',
          limitation: 'Resolved only this exact filename in the selected folder; Microsoft search returned no indexed matches, so broader search completeness is unverified.',
        };
      }
    }

    return {
      files: Array.isArray(result.value)
        ? result.value.slice(0, pageSize(args)).map(driveItem)
        : [],
      ...(nextPageToken ? { nextPageToken } : {}),
    };
  }

  private async exactChild(
    token: string,
    root: string,
    name: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown> | undefined> {
    let metadata: Record<string, unknown>;

    try {
      metadata = await this.graph.request(
        token,
        'GET',
        `${root}:/${encodeURIComponent(name)}?${new URLSearchParams({ $select: DRIVE_FIELDS })}`,
        undefined,
        abortSignal,
      );
    } catch (error) {
      abortSignal?.throwIfAborted();

      if (error instanceof ExternalProviderRejection && error.statusCode === 404) {
        return undefined;
      }

      throw error;
    }

    abortSignal?.throwIfAborted();

    if (!exactFileShape(metadata, name) || !selectedFileParent(metadata, args)) {
      throw new AppError(502, 'Microsoft returned invalid exact-file metadata.', {
        code: 'microsoft_invalid_file_metadata',
      });
    }

    return metadata;
  }

  private async attachmentDownload(
    userId: string,
    accountId: string,
    token: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<MicrosoftDownloadDto> {
    const path = `/me/messages/${encodedId(args.messageId)}/attachments/${encodedId(args.attachmentId)}`;

    const metadata = await this.graph.request(
      token,
      'GET',
      `${path}?$select=id,name,contentType,size,isInline`,
      undefined,
      abortSignal,
    );
    abortSignal?.throwIfAborted();
    if (metadata['@odata.type'] !== '#microsoft.graph.fileAttachment')
      throw invalid('Only file attachments can be downloaded.');
    if (Number(metadata.size) > MAX_BYTES) throw tooLarge();

    const bytes = await this.graph.download(token, `${path}/$value`, abortSignal);
    abortSignal?.throwIfAborted();

    return this.persistDownload(
      {
        userId,
        providerAccountId: accountId,
        service: 'outlook',
        resource: { messageId: id(args.messageId), attachmentId: id(args.attachmentId) },
        name: text(metadata.name, 255) ?? 'attachment',
        mimeType: text(metadata.contentType, 127) ?? 'application/octet-stream',
      },
      bytes,
    );
  }

  async getDownload(userId: string, downloadId: string): Promise<MicrosoftDownloadReference> {
    const reference = await this.repository.getDownload(userId, downloadId);
    if (!reference)
      throw new AppError(404, 'Microsoft download expired or was not found.', {
        code: 'not_found',
      });

    return reference;
  }

  async download(
    userId: string,
    downloadId: string,
  ): Promise<{ reference: MicrosoftDownloadReference; bytes: Buffer }> {
    const reference = await this.getDownload(userId, downloadId);

    return this.integrations.withAccess(
      userId,
      reference.providerAccountId,
      `${reference.service}.read`,
      async (token) => {
        const path =
          reference.service === 'outlook'
            ? `/me/messages/${encodedId(reference.resource.messageId)}/attachments/${encodedId(reference.resource.attachmentId)}/$value`
            : `${itemPath(reference.resource)}/content`;

        const bytes = await this.graph.download(token, path);
        if (bytes.length !== reference.size || sha256(bytes) !== reference.sha256)
          throw new AppError(409, 'Microsoft content changed. Retrieve a new download.', {
            code: 'microsoft_content_changed',
          });

        return { reference, bytes };
      },
    );
  }

  private async persistDownload(
    value: Omit<MicrosoftDownloadReference, 'id' | 'size' | 'sha256' | 'expiresAt'>,
    bytes: Buffer,
  ): Promise<MicrosoftDownloadDto> {
    if (bytes.length > MAX_BYTES) throw tooLarge();

    const reference: MicrosoftDownloadReference = {
      ...value,
      id: randomBytes(24).toString('base64url'),
      size: bytes.length,
      sha256: sha256(bytes),
      expiresAt: Date.now() + 3_600_000,
    };

    await this.repository.createDownload(reference);

    return {
      id: reference.id,
      url: `/integrations/microsoft/downloads/${reference.id}`,
      expiresAt: new Date(reference.expiresAt).toISOString(),
      name: reference.name,
      mimeType: reference.mimeType,
      size: reference.size,
      sha256: reference.sha256,
    };
  }
}

function driveRoot(args: Record<string, unknown>): string {
  return args.driveId === undefined ? '/me/drive/root' : `/drives/${encodedId(args.driveId)}/root`;
}

function itemPath(args: Record<string, unknown>): string {
  return args.driveId === undefined
    ? `/me/drive/items/${encodedId(args.itemId)}`
    : `/drives/${encodedId(args.driveId)}/items/${encodedId(args.itemId)}`;
}

function canResolveExactFilename(
  query: string | undefined,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
): query is string {
  return query !== undefined &&
    exactSearchFilename(query) &&
    args.pageToken === undefined &&
    result['@odata.nextLink'] === undefined &&
    Array.isArray(result.value) &&
    result.value.length === 0;
}

function exactSearchFilename(query: string): boolean {
  const extension = query.slice(query.lastIndexOf('.') + 1);

  return query.length <= 255 &&
    query.trim() === query &&
    query.lastIndexOf('.') > 0 &&
    /^[\p{L}\p{N}_-]{1,32}$/u.test(extension) &&
    !/\p{Cc}/u.test(query) &&
    ![...query].some(character => String.raw`/\:*?"<>|()[]{}=`.includes(character)) &&
    !/\b(?:AND|OR|NOT|NEAR)\b/i.test(query);
}

function exactFileShape(metadata: Record<string, unknown>, name: string): boolean {
  return validResourceId(metadata.id) &&
    typeof metadata.name === 'string' &&
    metadata.name.toLowerCase() === name.toLowerCase() &&
    recordValue(metadata.file) &&
    !metadata.folder &&
    Number.isSafeInteger(metadata.size) &&
    Number(metadata.size) >= 0;
}

function selectedFileParent(
  metadata: Record<string, unknown>,
  args: Record<string, unknown>,
): boolean {
  const parent = object(metadata.parentReference);

  return validResourceId(parent.driveId) &&
    (args.driveId === undefined || parent.driveId === args.driveId) &&
    (args.itemId === undefined || parent.id === args.itemId);
}

function recordValue(value: unknown): value is Record<string, unknown> {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value);
}

function validResourceId(value: unknown): value is string {
  try {
    id(value);

    return true;
  } catch {
    return false;
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function tooLarge(): AppError {
  return new AppError(413, 'Microsoft content exceeds the 10 MiB limit.', {
    code: 'microsoft_resource_too_large',
  });
}
