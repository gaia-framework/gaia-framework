import { inject, injectable } from "inversify";
import type { NotificationPreferenceAppService } from "./NotificationPreferenceAppService.js";
import {
  createDefaultNotificationPreferences,
  mergeNotificationPreferenceCategories,
  type NotificationPreferences,
  type UpdateNotificationPreferencesInput,
} from "../../../domain/models/NotificationPreference.js";
import type { UserPreferencesRepository } from "../../../../user/domain/ports/repositories/UserPreferencesRepository.js";
import type { UserPreferences } from "../../../../user/domain/models/UserPreferences.js";
import UserTypes from "../../../../user/infrastructure/di/types.js";

const NOTIFICATION_PREFERENCES_NAMESPACE = 'notifications';

@injectable()
export class NotificationPreferenceAppServiceImpl implements NotificationPreferenceAppService {
  constructor(
    @inject(UserTypes.UserPreferencesRepository)
    private readonly userPreferencesRepository: UserPreferencesRepository,
  ) {}

  async getPreferences(userId: string): Promise<NotificationPreferences> {
    const stored = await this.userPreferencesRepository.getByUserId(userId);

    if (!stored) {
      return createDefaultNotificationPreferences(userId);
    }

    const categories = stored.preferences[NOTIFICATION_PREFERENCES_NAMESPACE];

    if (!categories || typeof categories !== 'object' || Array.isArray(categories)) {
      return createDefaultNotificationPreferences(userId, stored.updatedAt);
    }

    return {
      userId,
      categories: mergeNotificationPreferenceCategories(
        createDefaultNotificationPreferences(userId, stored.updatedAt).categories,
        categories as UpdateNotificationPreferencesInput['categories'],
      ),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  async updatePreferences(userId: string, input: UpdateNotificationPreferencesInput): Promise<NotificationPreferences> {
    const existing = await this.getPreferences(userId);
    const updated: NotificationPreferences = {
      ...existing,
      categories: mergeNotificationPreferenceCategories(existing.categories, input.categories),
      updatedAt: new Date(),
    };

    const stored = await this.userPreferencesRepository.getByUserId(userId);
    const nextUserPreferences: UserPreferences = {
      userId,
      preferences: {
        ...(stored?.preferences ?? {}),
        [NOTIFICATION_PREFERENCES_NAMESPACE]: updated.categories,
      },
      createdAt: stored?.createdAt ?? existing.createdAt,
      updatedAt: updated.updatedAt,
    };

    await this.userPreferencesRepository.save(nextUserPreferences);

    return updated;
  }
}