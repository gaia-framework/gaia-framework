import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { ConversationRecallPreferenceRepository } from "../../../domain/ports/repositories/conversations/ConversationRecallPreferenceRepository.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { ConversationRecallPreferenceAppService, ConversationRecallPreferenceResponse } from "./ConversationRecallPreferenceAppService.js";

@injectable()
export class ConversationRecallPreferenceAppServiceImpl implements ConversationRecallPreferenceAppService {
  constructor(
    @inject(CoreTypes.ConversationRecallPreferenceRepository)
    private readonly repository: ConversationRecallPreferenceRepository,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  async get(userId: string): Promise<ConversationRecallPreferenceResponse> {
    const available = this.isAvailable();
    const preference = await this.repository.get(userId);
    return { enabled: preference?.enabled ?? this.defaultEnabled(), available };
  }

  async update(userId: string, enabled: boolean): Promise<ConversationRecallPreferenceResponse> {
    const preference = await this.repository.set(userId, enabled);
    if (enabled && this.isAvailable()) await this.repository.markAccessibleConversationsDirty(userId, 10_000);
    return { enabled: preference.enabled, available: this.isAvailable() };
  }

  async isEnabled(userId: string): Promise<boolean> {
    if (!this.isAvailable()) return false;
    return (await this.repository.get(userId))?.enabled ?? this.defaultEnabled();
  }

  private isAvailable(): boolean {
    return this.configService.getOptionalBoolean("conversationRecall.enabled") ?? false;
  }

  private defaultEnabled(): boolean {
    return this.configService.getOptionalBoolean("conversationRecall.userDefaultEnabled") ?? true;
  }
}

