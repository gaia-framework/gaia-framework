export const USER_SESSION_PLATFORMS = ['web', 'ios', 'android', 'winui'] as const;
export type UserSessionPlatform = (typeof USER_SESSION_PLATFORMS)[number];

export const USER_SESSION_CLIENT_CLASSES = ['web', 'mobile', 'desktop'] as const;
export type UserSessionClientClass = (typeof USER_SESSION_CLIENT_CLASSES)[number];

export const USER_SESSION_APP_STATES = ['foreground', 'background', 'inactive'] as const;
export type UserSessionAppState = (typeof USER_SESSION_APP_STATES)[number];

export const USER_SESSION_VISIBILITY_STATES = ['visible', 'hidden', 'prerender'] as const;
export type UserSessionVisibilityState = (typeof USER_SESSION_VISIBILITY_STATES)[number];

export interface UserSessionPresenceSnapshot {
  userId: string;
  deviceId: string;
  sessionId: string;
  platform: UserSessionPlatform;
  clientClass: UserSessionClientClass;
  appState: UserSessionAppState;
  activeConversationId: string | null;
  visibilityState: UserSessionVisibilityState | null;
  hasFocus: boolean;
  lastInteractionAt: Date | null;
  seq: number;
  serverSeenAt: Date;
}

export interface RecordUserSessionPresenceInput {
  userId: string;
  deviceId: string;
  sessionId: string;
  platform: UserSessionPlatform;
  clientClass: UserSessionClientClass;
  appState: UserSessionAppState;
  activeConversationId: string | null;
  visibilityState: UserSessionVisibilityState | null;
  hasFocus: boolean;
  lastInteractionAt: Date | null;
  seq: number;
}

export interface RecordUserSessionPresenceResult {
  accepted: boolean;
  reason?: 'stale_sequence';
  snapshot: UserSessionPresenceSnapshot;
}

export interface UserSessionPresenceService {
  recordSnapshot(input: RecordUserSessionPresenceInput): Promise<RecordUserSessionPresenceResult>;
  listSnapshotsForUser(userId: string): Promise<UserSessionPresenceSnapshot[]>;
  removeSnapshot(userId: string, deviceId: string, sessionId: string): Promise<void>;
}
