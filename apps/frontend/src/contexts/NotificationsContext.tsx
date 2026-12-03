import { createContext } from 'react';
import type {
  CreateNotificationRequest,
  Notification,
  NotificationPreferenceCategory,
  NotificationPreferences,
} from '../services/NotificationService';

export interface NotificationsContextValue {
  notifications: Notification[];
  unreadCount: number;
  notificationPreferences: NotificationPreferences | null;
  preferencesLoading: boolean;
  refreshNotifications: () => Promise<void>;
  refreshNotificationPreferences: () => Promise<void>;
  createNotification: (request: CreateNotificationRequest) => Promise<Notification>;
  updateNotificationChannelPreference: (
    category: NotificationPreferenceCategory,
    channel: 'toast' | 'push',
    enabled: boolean,
  ) => Promise<NotificationPreferences>;
  markAllNotificationsRead: () => Promise<void>;
  markNotificationRead: (notificationId: string) => Promise<void>;
  markNotificationUnread: (notificationId: string) => Promise<void>;
  archiveNotification: (notificationId: string) => Promise<void>;
  deleteNotification: (notificationId: string) => Promise<void>;
}

export const NotificationsContext = createContext<NotificationsContextValue | null>(null);