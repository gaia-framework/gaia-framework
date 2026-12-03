import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../../../infrastructure/di/types.js';
import type { MicrosoftGraphGateway } from '../../../ports/providers/MicrosoftGraphGateway.js';
import type { MicrosoftSendPreview } from '../../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import type { ExternalOperationContext } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { ApprovedExternalOperationService } from '../../ApprovedExternalOperationService.js';
import { externalOperationDigest } from '../../ExternalOperationDigest.js';
import { MicrosoftIntegrationAppService } from '../MicrosoftIntegrationAppService.js';
import { MicrosoftWorkspaceOperations } from '../MicrosoftWorkspaceOperations.js';
import { boundedString, encodedId, id, invalid } from '../MicrosoftContent.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

@injectable()
export class MicrosoftMailSendService {
  constructor(
    @inject(IntegrationTypes.MicrosoftIntegrationAppService)
    private readonly integrations: MicrosoftIntegrationAppService,
    @inject(IntegrationTypes.MicrosoftWorkspaceOperations)
    private readonly operations: MicrosoftWorkspaceOperations,
    @inject(IntegrationTypes.MicrosoftGraphGateway) private readonly graph: MicrosoftGraphGateway,
    @inject(IntegrationTypes.ApprovedExternalOperationService)
    private readonly approved: ApprovedExternalOperationService,
  ) {}

  async prepareSend(userId: string, args: Record<string, unknown>): Promise<MicrosoftSendPreview> {
    const providerAccountId = id(args.providerAccountId);

    if (args.replyToMessageId !== undefined) {
      await this.integrations.withAccess(userId, providerAccountId, 'outlook.read', (token) =>
        this.graph.request(
          token,
          'GET',
          `/me/messages/${encodedId(args.replyToMessageId)}?$select=id`,
        ),
      );
    }

    const sender = await this.integrations.withAccess(
      userId,
      providerAccountId,
      'outlook.send',
      async (token) => {
        const profile = await this.graph.request(
          token,
          'GET',
          '/me?$select=id,mail,userPrincipalName',
        );

        return address(profile.mail || profile.userPrincipalName);
      },
    );
    const preview = {
      providerAccountId,
      senderAccount: { providerAccountId, email: sender },
      to: addresses(args.to, true),
      cc: addresses(args.cc),
      bcc: addresses(args.bcc),
      subject: boundedString(args.subject, 998, 'subject'),
      body: boundedString(args.body, 128_000, 'message body'),
      ...(args.replyToMessageId !== undefined
        ? { replyToMessageId: id(args.replyToMessageId) }
        : {}),
      attachments: await this.prepareAttachments(userId, args.attachments),
    };
    if (
      preview.to.length + preview.cc.length + preview.bcc.length > 100 ||
      /[\r\n]/.test(preview.subject)
    )
      throw invalid('Use at most 100 recipients and a single-line subject.');

    return { ...preview, digest: externalOperationDigest(preview) };
  }

  private async prepareAttachments(
    userId: string,
    value: unknown,
  ): Promise<MicrosoftSendPreview['attachments']> {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 10)
      throw invalid('At most 10 attachments are supported.');

    const result: MicrosoftSendPreview['attachments'] = [];
    let size = 0;

    for (const item of value) {
      const downloadId = id(
        item && typeof item === 'object' && 'downloadId' in item ? item.downloadId : undefined,
      );

      const reference = await this.operations.getDownload(userId, downloadId);

      size += reference.size;
      if (size > 2 * 1024 * 1024) throw invalid('Attachments exceed the 2 MiB total limit.');

      result.push({
        downloadId,
        name: reference.name,
        mimeType: reference.mimeType,
        size: reference.size,
        sha256: reference.sha256,
      });
    }

    return result;
  }

  async send(
    userId: string,
    args: Record<string, unknown>,
    context?: ExternalOperationContext,
  ): Promise<Record<string, unknown>> {
    if (!context)
      throw new AppError(403, 'Approve the exact email in GAIA.', {
        code: 'external_approval_required',
      });

    const providerAccountId = id(args.providerAccountId);
    const approvedDigest = boundedString(args.digest, 64, 'approved digest');
    if (!/^[a-f0-9]{64}$/.test(approvedDigest) || context.approvedDigest !== approvedDigest)
      throw approvalChanged();

    let preview: MicrosoftSendPreview;

    return this.approved.execute(
      {
        userId,
        operationKey: context.operationKey,
        provider: 'microsoft',
        providerAccountId,
        operation: 'outlook.send',
        digest: approvedDigest,
      },
      context,
      async () => {
        preview = await this.prepareSend(userId, args);
        if (preview.digest !== approvedDigest) throw approvalChanged();
      },
      async (markDispatched) => {
        const attachments: Record<string, unknown>[] = [];

        for (const attachment of preview.attachments) {
          const { bytes } = await this.operations.download(userId, attachment.downloadId);

          attachments.push({
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: attachment.name,
            contentType: attachment.mimeType,
            contentBytes: bytes.toString('base64'),
          });
        }

        return this.integrations.withAccess(
          userId,
          preview.providerAccountId,
          'outlook.send',
          async (token, _account, assertAuthority) => {
            const profile = await this.graph.request(
              token,
              'GET',
              '/me?$select=mail,userPrincipalName',
            );
            if (address(profile.mail || profile.userPrincipalName) !== preview.senderAccount.email)
              throw approvalChanged();

            await this.integrations.authorizedAccount(
              userId,
              'outlook.send',
              preview.providerAccountId,
            );
            await context.authorizeDispatch!();
            await assertAuthority();
            context.abortSignal!.throwIfAborted();
            const message = {
              subject: preview.subject,
              body: { contentType: 'Text', content: preview.body },
              toRecipients: recipientObjects(preview.to),
              ccRecipients: recipientObjects(preview.cc),
              bccRecipients: recipientObjects(preview.bcc),
              attachments,
            };
            markDispatched();

            const response = preview.replyToMessageId
              ? await this.graph.request(
                token,
                'POST',
                `/me/messages/${encodedId(preview.replyToMessageId)}/reply`,
                { message },
                context.abortSignal,
              )
              : await this.graph.request(
                token,
                'POST',
                '/me/sendMail',
                { message, saveToSentItems: true },
                context.abortSignal,
              );
            if (response.httpStatus !== 202)
              throw new Error('Microsoft did not acknowledge the send request');

            return {
              providerAccountId: preview.providerAccountId,
              status: 'accepted',
              deliveryConfirmed: false,
              source: 'microsoft-graph',
            };
          },
        );
      },
    );
  }
}

function address(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 254 ||
    !/^[A-Za-z0-9.!#$%&'*+\x2f=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(
      value,
    )
  )
    throw invalid('Use plain email addresses.');

  return value;
}

function addresses(value: unknown, required = false): string[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.length > 100 || (required && value.length === 0))
    throw invalid('Recipients must be an array of email addresses.');

  return value.map(address);
}

function recipientObjects(value: string[]) {
  return value.map((item) => ({ emailAddress: { address: item } }));
}

function approvalChanged(): AppError {
  return new AppError(409, 'Email changed after approval. Request approval again.', {
    code: 'microsoft_send_approval_changed',
  });
}
