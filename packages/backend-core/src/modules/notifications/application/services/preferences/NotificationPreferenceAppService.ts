import type {
  NotificationPreferences,
  UpdateNotificationPreferencesInput,
} from "../../../domain/models/NotificationPreference.js";

export interface NotificationPreferenceAppService {
  getPreferences(userId: string): Promise<NotificationPreferences>;
  updatePreferences(userId: string, input: UpdateNotificationPreferencesInput): Promise<NotificationPreferences>;
}