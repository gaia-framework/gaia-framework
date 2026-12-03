import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../../../infrastructure/di/types.js';
import type { GoogleIntegrationRepository, GoogleSendOutcome } from '../../../../domain/ports/repositories/GoogleIntegrationRepository.js';
import type { GoogleWorkspaceGateway } from '../../../ports/providers/GoogleWorkspaceGateway.js';
import type { GoogleMailAttachment, GoogleMailComposer } from '../../../ports/providers/GoogleMailComposer.js';
import { IntegrationApplicationTypes } from '../../../di/types.js';
import type { GoogleOperationContext, GoogleSendPreview } from '../../../../../../shared/integrations/google/GoogleIntegrationService.js';
import { GoogleIntegrationAppService } from '../GoogleIntegrationAppService.js';
import { externalOperationDigest } from '../../ExternalOperationDigest.js';
import { GoogleWorkspaceOperations } from '../GoogleWorkspaceOperations.js';
import { boundedString, GOOGLE_MAX_CONTENT_BYTES, resourceId } from '../GoogleWorkspaceContent.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

@injectable()
export class GoogleMailSendService {
  constructor(
    @inject(IntegrationTypes.GoogleIntegrationAppService) private readonly integrations: GoogleIntegrationAppService,
    @inject(IntegrationTypes.GoogleIntegrationRepository) private readonly repository: GoogleIntegrationRepository,
    @inject(IntegrationTypes.GoogleWorkspaceGateway) private readonly gateway: GoogleWorkspaceGateway,
    @inject(IntegrationTypes.GoogleWorkspaceOperations) private readonly operations: GoogleWorkspaceOperations,
    @inject(IntegrationApplicationTypes.GoogleMailComposer) private readonly composer: GoogleMailComposer,
  ) {}

  async prepareSend(userId: string, args: Record<string, unknown>): Promise<GoogleSendPreview> {
    const providerAccountId = resourceId(args.providerAccountId);

    const credential = await this.integrations.authorizedCredential(userId, 'gmail.send', providerAccountId);

    const email = typeof credential.metadata?.email === 'string' ? credential.metadata.email : credential.providerAccountUsername;

    const attachments = await this.prepareAttachments(userId, args.attachments);

    const preview = {
      providerAccountId,
      senderAccount: { providerAccountId, email: address(email) },
      to: addresses(args.to, true),
      cc: addresses(args.cc),
      bcc: addresses(args.bcc),
      subject: boundedString(args.subject, 998, 'subject'),
      body: boundedString(args.body, 128_000, 'message body'),
      ...(args.threadId !== undefined ? { threadId: resourceId(args.threadId) } : {}),
      ...(args.inReplyTo !== undefined ? { inReplyTo: replyHeader(args.inReplyTo) } : {}),
      attachments,
    };

    if (preview.to.length + preview.cc.length + preview.bcc.length > 100) {
      throw invalid('At most 100 recipients are supported.');
    }

    if (/[\r\n]/.test(preview.subject)) {
      throw invalid('Subject cannot contain header delimiters.');
    }

    return { ...preview, digest: externalOperationDigest(preview) };
  }

  private async prepareAttachments(userId: string, value: unknown): Promise<GoogleSendPreview['attachments']> {
    if (value === undefined) {
      return [];
    }

    if (!Array.isArray(value) || value.length > 10) {
      throw invalid('At most 10 Google download attachments are supported.');
    }

    const attachments = [];
    let size = 0;

    for (const item of value) {
      const downloadId = item && typeof item === 'object' && 'downloadId' in item
        ? resourceId(item.downloadId)
        : resourceId(undefined);

      const reference = await this.operations.getDownload(userId, downloadId);

      size += reference.size;

      if (size > GOOGLE_MAX_CONTENT_BYTES) {
        throw invalid('Attachments exceed the 10 MiB limit.');
      }

      attachments.push({
        downloadId,
        name: reference.name,
        mimeType: reference.mimeType,
        size: reference.size,
        sha256: reference.sha256,
      });
    }

    return attachments;
  }

  async send(
    userId: string,
    args: Record<string, unknown>,
    context?: GoogleOperationContext
  ): Promise<Record<string, unknown>> {
    if (!context?.operationKey || context.operationKey.length > 256 || !context.approvedDigest
      || !context.abortSignal || !context.authorizeDispatch) {
      throw new AppError(403, 'Gmail send requires an approved, durable invocation.', { code: 'google_send_approval_required' });
    }

    const previous = await this.repository.getSend(userId, context.operationKey);

    if (previous) {
      return this.recoverSend(userId, args, context, previous);
    }

    const prepared = await this.prepareSend(userId, args);

    if (prepared.digest !== context.approvedDigest || prepared.digest !== args.digest) {
      throw new AppError(
        409,
        'Gmail message changed after approval. Request approval again.',
        { code: 'google_send_approval_changed' }
      );
    }

    const attachments: GoogleMailAttachment[] = [];

    for (const attachment of prepared.attachments) {
      const { bytes } = await this.operations.download(userId, attachment.downloadId);

      attachments.push({ ...attachment, bytes });
    }

    const raw = (await this.composer.compose(prepared, attachments, context.operationKey)).toString('base64url');
    // Authorization is rechecked after downloading attachments, immediately before taking dispatch authority.
    await this.integrations.authorizedCredential(userId, 'gmail.send', prepared.providerAccountId);
    await assertDispatchAuthority(context);
    const claim = await this.repository.claimSend(userId, context.operationKey, prepared.digest);

    if (claim.digest !== prepared.digest) {
      throw new AppError(
        409,
        'Invocation already belongs to a different Gmail message.',
        { code: 'google_send_operation_conflict' }
      );
    }

    if (!claim.claimed) {
      if (claim.status === 'sent') {
        return { ...claim.result, deduplicated: true, source: 'google-workspace' };
      }

      throw new AppError(
        409,
        'Gmail delivery is pending or uncertain. Check Sent mail before sending again.',
        { code: 'google_send_outcome_unknown' }
      );
    }

    await assertDispatchAuthority(context);
    // The claim can await storage while this sender is disabled, disconnected, or refreshed.
    // Another connected account's send permission cannot authorize the approved sender.
    const credential = await this.integrations.authorizedCredential(userId, 'gmail.send', prepared.providerAccountId);

    const senderEmail = typeof credential.metadata?.email === 'string' ? credential.metadata.email : credential.providerAccountUsername;

    if (address(senderEmail) !== prepared.senderAccount.email) {
      throw new AppError(
        409,
        'Gmail sender changed after approval. Request approval again.',
        { code: 'google_send_approval_changed' }
      );
    }

    context.abortSignal.throwIfAborted();

    try {
      const response = await this.integrations.withAuthorization(credential, token =>
        this.gateway.json(token, 'gmail', '/messages/send', {
          fields: 'id,threadId,labelIds',
        }, { raw, ...(prepared.threadId ? { threadId: prepared.threadId } : {}) }, context.abortSignal));

      if (typeof response.id !== 'string') {
        throw new Error('Gmail send response did not include a message ID');
      }

      const result = {
        id: response.id,
        threadId: typeof response.threadId === 'string' ? response.threadId : undefined,
        providerAccountId: prepared.providerAccountId,
        status: 'sent',
      };

      await this.repository.finishSend(userId, context.operationKey, 'sent', result);

      return { ...result, source: 'google-workspace' };
    } catch {
      await this.repository.finishSend(userId, context.operationKey, 'unknown').catch(() => undefined);

      throw new AppError(
        409,
        'Gmail delivery outcome is uncertain. Check Sent mail before sending again.',
        { code: 'google_send_outcome_unknown' }
      );
    }
  }

  private async recoverSend(
    userId: string,
    args: Record<string, unknown>,
    context: GoogleOperationContext,
    previous: GoogleSendOutcome,
  ): Promise<Record<string, unknown>> {
    if (previous.digest !== context.approvedDigest || previous.digest !== args.digest) {
      throw new AppError(
        409,
        'Invocation already belongs to a different Gmail message.',
        { code: 'google_send_operation_conflict' }
      );
    }

    const providerAccountId = resourceId(args.providerAccountId);

    await this.integrations.authorizedCredential(userId, 'gmail.send', providerAccountId);
    await assertDispatchAuthority(context);

    // Recover the durable receipt without refetching expired attachments or composing another message.
    if (previous.status === 'sent' && previous.result?.providerAccountId === providerAccountId) {
      return { ...previous.result, deduplicated: true, source: 'google-workspace' };
    }

    throw new AppError(
      409,
      'Gmail delivery is pending or uncertain. Check Sent mail before sending again.',
      { code: 'google_send_outcome_unknown' }
    );
  }
}

async function assertDispatchAuthority(context: GoogleOperationContext): Promise<void> {
  context.abortSignal!.throwIfAborted();
  await context.authorizeDispatch!();
  context.abortSignal!.throwIfAborted();
}

function address(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254
    || !/^[a-zA-Z0-9.!#$%&'*+\x2f=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}$/.test(value)) {
    throw invalid('Use plain email addresses for Gmail recipients.');
  }

  return value.trim();
}

function addresses(value: unknown, required = false): string[] {
  if (value === undefined && !required) {
    return [];
  }

  if (!Array.isArray(value) || value.length > 100 || (required && value.length === 0)) {
    throw invalid('Gmail recipients must be an array of email addresses.');
  }

  return value.map(address);
}

function replyHeader(value: unknown): string {
  if (typeof value !== 'string' || value.length > 998 || !/^<[^<>\s]+>$/.test(value)) {
    throw invalid('Invalid reply message ID.');
  }

  return value;
}

function invalid(message: string): AppError {
  return new AppError(400, message, { code: 'google_invalid_arguments' });
}
