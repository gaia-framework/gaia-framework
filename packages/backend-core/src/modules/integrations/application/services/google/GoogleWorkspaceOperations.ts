import { createHash, randomBytes } from 'node:crypto';
import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import type { GoogleDownloadDto, GoogleOperation } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { GoogleIntegrationRepository } from '../../../domain/ports/repositories/GoogleIntegrationRepository.js';
import type { GoogleDownloadReference } from '../../../domain/models/GoogleIntegration.js';
import type { GoogleWorkspaceGateway } from '../../ports/providers/GoogleWorkspaceGateway.js';
import { GoogleIntegrationAppService } from './GoogleIntegrationAppService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import {
  boundedString,
  driveFile,
  excerptRange,
  exportDownloadName,
  exportMimeType,
  googleMessage,
  GOOGLE_MAX_CONTENT_BYTES,
  object,
  isResourceId,
  requestedRange,
  resourceId,
  text
} from './GoogleWorkspaceContent.js';

const DRIVE_FIELDS = 'id,name,mimeType,size,modifiedTime,description,parents,trashed';

@injectable()
export class GoogleWorkspaceOperations {
  constructor(
    @inject(IntegrationTypes.GoogleIntegrationAppService) private readonly integrations: GoogleIntegrationAppService,
    @inject(IntegrationTypes.GoogleIntegrationRepository) private readonly repository: GoogleIntegrationRepository,
    @inject(IntegrationTypes.GoogleWorkspaceGateway) private readonly gateway: GoogleWorkspaceGateway,
  ) {}

  async prepareRead(
    userId: string,
    operation: Exclude<GoogleOperation, 'gmail.send'>,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const capability = operation.startsWith('gmail.') ? 'gmail.read' : 'drive.read';

    const credential = await this.integrations.authorizedCredential(userId, capability, optionalAccount(args));

    return { ...args, providerAccountId: credential.providerAccountId };
  }

  async execute(
    userId: string,
    operation: Exclude<GoogleOperation, 'gmail.send'>,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const service = operation.startsWith('gmail.') ? 'gmail' : 'drive';

    const credential = await this.integrations.authorizedCredential(userId, `${service}.read`, optionalAccount(args));

    return this.integrations.withAuthorization(credential, async token => {
      let result: Record<string, unknown>;

      if (operation === 'gmail.search')
        result = await this.searchMail(token, args);
      else if (operation === 'gmail.message')
        result = {
          message: googleMessage(
            await this.gateway.json(token, 'gmail', `/messages/${resourceId(args.messageId)}`, { format: 'full' }),
            requestedRange(args)
          )
        };
      else if (operation === 'gmail.thread')
        result = await this.thread(token, args);
      else if (operation === 'gmail.attachment')
        result = { download: await this.attachment(userId, credential.providerAccountId, token, args) };
      else if (operation === 'drive.search')
        result = await this.searchDrive(token, args);
      else if (operation === 'drive.metadata')
        result = { file: driveFile(await this.metadata(token, resourceId(args.fileId))) };
      else result = await this.readDrive(userId, credential.providerAccountId, token, args, operation === 'drive.download');

      return {
        ...result,
        providerAccountId: credential.providerAccountId,
        source: 'google-workspace'
      };
    });
  }

  private async searchMail(token: string, args: Record<string, unknown>) {
    const response = await this.gateway.json(token, 'gmail', '/messages', {
      maxResults: pageSize(args),
      ...(args.query !== undefined ? { q: boundedString(args.query, 2048, 'Gmail query') } : {}),
      ...pageToken(args)
    });

    const items = Array.isArray(response.messages) ? response.messages.slice(0, 50).map(object) : [];
    const messages = [];

    let incomplete = response.messages !== undefined && !Array.isArray(response.messages);
    for (const item of items) {
      if (!isResourceId(item.id)) {
        incomplete = true;
        continue;
      }
      const message = await this.gateway.json(token, 'gmail', `/messages/${resourceId(item.id)}`, { format: 'metadata' });

      messages.push(googleMessage(message));
    }

    return {
      messages,
      ...(incomplete ? { incomplete: true, notice: 'Some Gmail search results could not be retrieved because their IDs were missing or invalid.' } : {}),
      nextPageToken: text(response.nextPageToken),
      resultSizeEstimate: Number(response.resultSizeEstimate) || 0
    };
  }

  private async thread(token: string, args: Record<string, unknown>) {
    const { messageOffset, maxMessages } = threadPage(args);

    const thread = await this.gateway.json(token, 'gmail', `/threads/${resourceId(args.threadId)}`, { format: 'full' });

    const messages = Array.isArray(thread.messages) ? thread.messages : [];
    const page = messages.slice(messageOffset, messageOffset + maxMessages);
    const nextMessageOffset = messageOffset + page.length;
    const truncated = nextMessageOffset < messages.length;

    return {
      id: text(thread.id),
      messages: page.map(message => googleMessage(message, { offset: 0, limit: 1000 })),
      messageOffset,
      totalMessages: messages.length,
      truncated,
      ...(truncated ? { nextMessageOffset } : {})
    };
  }

  private async attachment(
    userId: string,
    accountId: string,
    token: string,
    args: Record<string, unknown>
  ): Promise<GoogleDownloadDto> {
    const messageId = resourceId(args.messageId);
    const partId = args.partId === undefined ? undefined : boundedString(args.partId, 256, 'message part ID');
    const attachmentId = partId === undefined ? resourceId(args.attachmentId) : undefined;

    const metadata = await this.attachmentMetadata(token, messageId, attachmentId, partId);

    const currentAttachmentId = resourceId(metadata.attachmentId ?? attachmentId);
    const reference: NewDownloadReference = {
      userId,
      providerAccountId: accountId,
      service: 'gmail',
      resource: { messageId, attachmentId: currentAttachmentId, ...(partId !== undefined ? { partId } : {}) },
      name: text(metadata.name, 255) ?? 'attachment',
      mimeType: text(metadata.mimeType, 127) ?? 'application/octet-stream'
    };

    return this.persistDownload(reference, await this.fetchAttachmentBytes(token, messageId, currentAttachmentId));
  }

  private async attachmentMetadata(
    token: string,
    messageId: string,
    attachmentId: string | undefined,
    partId?: string
  ): Promise<Record<string, unknown>> {
    const message = googleMessage(await this.gateway.json(token, 'gmail', `/messages/${messageId}`, { format: 'full' }));

    const attachments = Array.isArray(message.attachments) ? message.attachments.map(object) : [];
    const metadata = attachments.find(item => partId !== undefined ? item.partId === partId : item.attachmentId === attachmentId);

    if (partId !== undefined && !metadata) {
      throw new AppError(404, 'Gmail attachment not found.', { code: 'google_resource_not_found' });
    }
    if (Number(metadata?.size) > GOOGLE_MAX_CONTENT_BYTES) throw resourceTooLarge();

    // Legacy IDs are validated by Gmail against the exact message, without guessing another part's metadata.
    return metadata ?? {};
  }

  private async searchDrive(token: string, args: Record<string, unknown>) {
    const response = await this.gateway.json(token, 'drive', '/files', {
      pageSize: pageSize(args),
      q: args.query !== undefined ? `trashed = false and (${boundedString(args.query, 2048, 'Drive query')})` : 'trashed = false',
      fields: `nextPageToken,incompleteSearch,files(${DRIVE_FIELDS})`,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      ...pageToken(args)
    });

    return {
      files: Array.isArray(response.files) ? response.files.slice(0, 50).map(driveFile) : [],
      nextPageToken: text(response.nextPageToken),
      incompleteSearch: response.incompleteSearch === true
    };
  }

  private metadata(token: string, fileId: string) {
    return this.gateway.json(token, 'drive', `/files/${fileId}`, { fields: DRIVE_FIELDS, supportsAllDrives: 'true' });
  }

  private async readDrive(
    userId: string,
    accountId: string,
    token: string,
    args: Record<string, unknown>,
    download: boolean
  ) {
    const fileId = resourceId(args.fileId);

    const metadata = await this.metadata(token, fileId);
    if (metadata.trashed === true)
      throw new AppError(404, 'Google Drive file not found.', { code: 'google_resource_not_found' });
    if (Number(metadata.size) > GOOGLE_MAX_CONTENT_BYTES) throw resourceTooLarge();

    const nativeMime = text(metadata.mimeType, 127) ?? 'application/octet-stream';
    const exported = exportMimeType(
      nativeMime,
      args.mimeType !== undefined ? boundedString(args.mimeType, 127, 'export MIME type') : undefined
    );
    const mimeType = exported ?? nativeMime;
    const reference = {
      userId,
      providerAccountId: accountId,
      service: 'drive' as const,
      resource: { fileId, exportMimeType: exported },
      name: exportDownloadName(text(metadata.name, 255) ?? 'file', exported),
      mimeType
    };

    const bytes = await this.fetchReferenceBytes(reference, token);
    if (!download && isTextMime(mimeType)) return {
      file: driveFile(metadata),
      mimeType,
      ...excerptRange(bytes.toString('utf8'), requestedRange(args))
    };

    return {
      file: driveFile(metadata),
      download: await this.persistDownload(reference, bytes),
      ...(!download ? {
        status: 'download_required',
        contentRead: false,
        message: 'This binary file was not read. Use the private download to inspect its contents.'
      } : {})
    };
  }

  async getDownload(userId: string, id: string): Promise<GoogleDownloadReference> {
    const reference = await this.repository.getDownload(userId, resourceId(id));
    if (!reference)
      throw new AppError(404, 'Google download expired or was not found.', { code: 'google_download_not_found' });

    await this.integrations.authorizedCredential(userId, `${reference.service}.read`, reference.providerAccountId);

    return reference;
  }

  async download(userId: string, id: string): Promise<{ reference: GoogleDownloadReference; bytes: Buffer }> {
    const reference = await this.getDownload(userId, id);
    const credential = await this.integrations.authorizedCredential(userId, `${reference.service}.read`, reference.providerAccountId);
    const bytes = await this.integrations.withAuthorization(credential, token =>
      this.fetchReferenceBytes(reference, token));

    if (bytes.length !== reference.size || sha256(bytes) !== reference.sha256) {
      throw new AppError(409, 'Google file changed. Create a new download reference.', { code: 'google_resource_changed' });
    }

    return { reference, bytes };
  }

  downloadDto(reference: GoogleDownloadReference): GoogleDownloadDto {
    return {
      id: reference.id,
      url: `/integrations/google/downloads/${reference.id}`,
      expiresAt: new Date(reference.expiresAt).toISOString(),
      name: reference.name,
      mimeType: reference.mimeType,
      size: reference.size,
      sha256: reference.sha256
    };
  }

  private async persistDownload(reference: NewDownloadReference, bytes: Buffer): Promise<GoogleDownloadDto> {
    const stored: GoogleDownloadReference = {
      ...reference,
      id: randomBytes(24).toString('base64url'),
      size: bytes.length,
      sha256: sha256(bytes),
      expiresAt: Date.now() + 60 * 60_000
    };

    await this.repository.createDownload(stored);

    return this.downloadDto(stored);
  }

  private async fetchReferenceBytes(reference: NewDownloadReference, token: string): Promise<Buffer> {
    if (reference.service === 'drive') {
      return reference.resource.exportMimeType
        ? this.gateway.bytes(
          token,
          'drive',
          `/files/${resourceId(reference.resource.fileId)}/export`,
          { mimeType: reference.resource.exportMimeType }
        )
        : this.gateway.bytes(
          token,
          'drive',
          `/files/${resourceId(reference.resource.fileId)}`,
          { alt: 'media', supportsAllDrives: 'true' }
        );
    }

    const messageId = resourceId(reference.resource.messageId);
    let attachmentId = resourceId(reference.resource.attachmentId);

    if (reference.resource.partId !== undefined) {
      const metadata = await this.attachmentMetadata(token, messageId, attachmentId, reference.resource.partId);

      attachmentId = resourceId(metadata.attachmentId);
    }

    return this.fetchAttachmentBytes(token, messageId, attachmentId);
  }

  private async fetchAttachmentBytes(token: string, messageId: string, attachmentId: string): Promise<Buffer> {
    const attachment = await this.gateway.json(token, 'gmail', `/messages/${messageId}/attachments/${attachmentId}`);
    if (typeof attachment.data !== 'string' || attachment.data.length > GOOGLE_MAX_CONTENT_BYTES * 1.4)
      throw resourceTooLarge();

    const bytes = Buffer.from(attachment.data, 'base64url');
    if (bytes.length > GOOGLE_MAX_CONTENT_BYTES) throw resourceTooLarge();

    return bytes;
  }
}

type NewDownloadReference = Omit<GoogleDownloadReference, 'id' | 'size' | 'sha256' | 'expiresAt'>;

function threadPage(args: Record<string, unknown>): { messageOffset: number; maxMessages: number } {
  const messageOffset = args.messageOffset ?? 0;
  const maxMessages = args.maxMessages ?? 20;

  if (args.offset !== undefined || args.limit !== undefined) {
    throw new AppError(
      400,
      'Use messageOffset/maxMessages for thread paging and gmail_read_message for body ranges.',
      { code: 'google_invalid_arguments' }
    );
  }

  if (typeof messageOffset !== 'number' || !Number.isSafeInteger(messageOffset) || messageOffset < 0
    || typeof maxMessages !== 'number' || !Number.isSafeInteger(maxMessages) || maxMessages < 1 || maxMessages > 20) {
    throw new AppError(
      400,
      'Use a nonnegative messageOffset and maxMessages between 1 and 20.',
      { code: 'google_invalid_arguments' }
    );
  }

  return { messageOffset, maxMessages };
}

function pageSize(args: Record<string, unknown>): string {
  const size = args.maxResults === undefined ? 10 : Number(args.maxResults);
  if (!Number.isInteger(size) || size < 1 || size > 50)
    throw new AppError(400, 'maxResults must be between 1 and 50.', { code: 'google_invalid_arguments' });

  return String(size);
}

function pageToken(args: Record<string, unknown>): Record<string, string> {
  return args.pageToken !== undefined ? { pageToken: boundedString(args.pageToken, 2048, 'page token') } : {};
}

export function optionalAccount(args: Record<string, unknown>): string | undefined {
  return args.providerAccountId === undefined ? undefined : resourceId(args.providerAccountId);
}

function resourceTooLarge() {
  return new AppError(413, 'Google file exceeds the 10 MiB limit.', { code: 'google_resource_too_large' });
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isTextMime(mimeType: string): boolean {
  return mimeType.startsWith('text/') || ['application/json', 'application/xml'].includes(mimeType);
}
