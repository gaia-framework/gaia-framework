import { v4 as uuidv4 } from "uuid";
import { inject, injectable, optional } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { Message, TextContentItem } from "../../../domain/models/messages/Message.js";
import { DeliveryChannel } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskDeliveryAttempt } from "../../../domain/models/tasks/TaskDeliveryAttempt.js";
import { TaskDeliveryAttemptRepository } from "../../../domain/ports/repositories/tasks/TaskDeliveryAttemptRepository.js";
import { EmailService } from "../../../domain/ports/services/EmailService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  ScheduledTaskLiveDeliveryService,
  ScheduledTaskLiveDeliveryResult,
} from "../../../domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { UserAccessService } from "../../../../shared/application/services/authorization/UserAccessService.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";

export interface ScheduledTaskDeliveryRequest {
  executionId: string;
  taskDefinitionId: string;
  userId: string;
  conversationId: string;
  message: Message;
  channels: DeliveryChannel[];
}

@injectable()
export class ScheduledTaskDeliveryRouter {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metricsService?: MetricsService;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.EmailService) private readonly emailService: EmailService,
    @inject(CoreTypes.TaskDeliveryAttemptRepository)
    private readonly taskDeliveryAttemptRepository: TaskDeliveryAttemptRepository,
    @inject(CoreTypes.ScheduledTaskLiveDeliveryService)
    private readonly scheduledTaskLiveDeliveryService: ScheduledTaskLiveDeliveryService,
    @inject(SharedTypes.UserAccessService)
    private readonly userAccessService: UserAccessService,
  ) {}

  async deliver(request: ScheduledTaskDeliveryRequest): Promise<void> {
    const uniqueChannels = [...new Set(request.channels)];

    for (const channel of uniqueChannels) {
      const now = new Date();
      const leaseToken = uuidv4();
      const attempt = await this.taskDeliveryAttemptRepository.claim({
        id: uuidv4(),
        taskExecutionId: request.executionId,
        channel,
        status: "pending",
        attemptedAt: now,
        createdAt: now,
        updatedAt: now,
      }, leaseToken, now, new Date(now.getTime() + 60_000));
      if (!attempt) {
        this.metricsService?.incrementCounter("scheduled_task_delivery_claim_conflicts_total", 1, { channel });
        continue;
      }

      try {
        switch (channel) {
          case "conversation":
            await this.markAttempt(attempt, "sent");
            break;
          case "websocket": {
            if (!attempt.leaseToken) throw new Error('Scheduled websocket claim is missing its lease token');
            const started = await this.taskDeliveryAttemptRepository.beginDelivery(
              attempt.id,
              attempt.leaseToken,
              new Date(),
            );
            if (!started) throw new Error('Scheduled websocket delivery claim was lost before delivery started');
            try {
              const deliveryResult = await this.scheduledTaskLiveDeliveryService.deliver({
                deliveryAttemptId: attempt.id,
                deliveryAttemptNumber: attempt.attemptCount ?? 1,
                taskDefinitionId: request.taskDefinitionId,
                userId: request.userId,
                conversationId: request.conversationId,
                message: request.message,
                preferredChannels: [channel],
              });
              await this.completeFromLiveResult(attempt, deliveryResult);
            } catch {
              await this.markAttempt(
                attempt,
                'outcome_unknown',
                'Scheduled websocket delivery acknowledgement is unknown',
                'delivery_acknowledgement_unknown',
              );
            }
            break;
          }
          case "email":
            await this.deliverEmail(attempt, request);
            break;
          default:
            await this.markAttempt(attempt, "skipped", `Unsupported delivery channel: ${channel}`);
            break;
        }
      } catch (error: any) {
        this.loggerService.error("[ScheduledTaskDeliveryRouter] Delivery failed", {
          channel,
          category: error instanceof Error ? error.name : "unknown_error",
        });
        await this.markAttempt(
          attempt,
          "pending",
          "Scheduled delivery failed",
          "delivery_failed",
          new Date(Date.now() + 30_000),
        );
      }
    }
  }

  private async completeFromLiveResult(
    attempt: TaskDeliveryAttempt,
    result: ScheduledTaskLiveDeliveryResult,
  ): Promise<void> {
    if (result.delivered) {
      await this.markAttempt(attempt, "sent");
      return;
    }
    switch (result.outcome) {
      case 'retryable_failure':
        await this.markAttempt(
          attempt,
          'pending',
          'Scheduled websocket delivery was not sent',
          result.errorCode ?? 'delivery_not_sent',
          new Date(Date.now() + 30_000),
        );
        return;
      case 'failed':
        await this.markAttempt(attempt, 'failed', 'Scheduled websocket delivery was rejected', result.errorCode);
        return;
      case 'outcome_unknown':
        await this.markAttempt(
          attempt,
          'outcome_unknown',
          'Scheduled websocket delivery acknowledgement is unknown',
          result.errorCode ?? 'delivery_acknowledgement_unknown',
        );
        return;
      default:
        await this.markAttempt(attempt, 'skipped', result.skippedReason ?? 'No active websocket connection');
    }
  }

  private async deliverEmail(
    attempt: TaskDeliveryAttempt,
    request: ScheduledTaskDeliveryRequest,
  ): Promise<void> {
    if (!(this.configService.getOptionalBoolean("email.enabled") ?? false)) {
      await this.markAttempt(attempt, "skipped", "Email delivery is disabled by configuration");
      return;
    }

    const userProfile = await this.userAccessService.getProfile(request.userId);
    if (!userProfile) {
      await this.markAttempt(attempt, "failed", "User profile not found");
      return;
    }

    if (userProfile.status !== "active") {
      await this.markAttempt(attempt, "skipped", `User status ${userProfile.status} is not eligible for email delivery`);
      return;
    }

    if (!userProfile.email) {
      await this.markAttempt(attempt, "skipped", "User does not have an email address configured");
      return;
    }

    const subject = this.deriveEmailSubject(request.message);
    const html = this.renderEmailHtml(request.message, request.conversationId);
    if (!attempt.leaseToken) throw new Error("Scheduled email claim is missing its lease token");
    const started = await this.taskDeliveryAttemptRepository.beginDelivery(
      attempt.id,
      attempt.leaseToken,
      new Date(),
    );
    if (!started) throw new Error("Scheduled email delivery claim was lost before delivery started");
    try {
      await this.emailService.sendEmail(userProfile.email, subject, html);
    } catch {
      await this.markAttempt(
        attempt,
        "outcome_unknown",
        "Scheduled email delivery acknowledgement is unknown",
        "delivery_acknowledgement_unknown",
      );
      return;
    }
    await this.markAttempt(attempt, "sent");
  }

  private deriveEmailSubject(message: Message): string {
    const text = this.flattenMessageText(message);
    if (!text) {
      return "Scheduled update from GAIA";
    }

    const trimmed = text.length > 80 ? `${text.slice(0, 77)}...` : text;
    return `Scheduled update: ${trimmed}`;
  }

  private renderEmailHtml(message: Message, conversationId: string): string {
    const plainText = this.flattenMessageText(message) || "You have a new scheduled update.";
    const frontendBaseUrl = this.configService.getOptionalString("frontendBaseUrl");
    const deepLink = frontendBaseUrl
      ? `${frontendBaseUrl.replace(/\/$/, "")}/conversations/${conversationId}`
      : undefined;

    return [
      `<p>${this.escapeHtml(plainText)}</p>`,
      deepLink ? `<p><a href="${deepLink}">Open conversation</a></p>` : undefined,
    ].filter(Boolean).join("");
  }

  private flattenMessageText(message: Message): string {
    return message.content
      .filter((item): item is TextContentItem => item.type === "text" || item.type === "reasoning_text")
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join("\n\n");
  }

  private escapeHtml(value: string): string {
    return value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("\"", "&quot;")
      .replaceAll("'", "&#39;")
      .replaceAll("\n", "<br/>");
  }

  private async markAttempt(
    attempt: TaskDeliveryAttempt,
    status: TaskDeliveryAttempt["status"],
    errorMessage?: string,
    lastErrorCode?: string,
    nextAttemptAt?: Date | null,
  ): Promise<void> {
    if (!attempt.leaseToken) throw new Error("Scheduled delivery claim is missing its lease token");
    const completed = await this.taskDeliveryAttemptRepository.complete(
      attempt.id,
      attempt.leaseToken,
      status,
      new Date(),
      errorMessage,
      lastErrorCode,
      nextAttemptAt,
    );
    if (!completed) throw new Error("Scheduled delivery claim was lost");
    this.metricsService?.incrementCounter("scheduled_task_delivery_attempts_total", 1, {
      channel: attempt.channel,
      outcome: status,
    });
    if (status === "outcome_unknown") {
      this.metricsService?.incrementCounter("scheduled_task_delivery_outcome_unknown_total", 1, {
        channel: attempt.channel,
      });
    }
  }

}
