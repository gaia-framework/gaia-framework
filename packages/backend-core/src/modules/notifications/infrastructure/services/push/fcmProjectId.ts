const FCM_PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export function isValidFcmProjectId(value: string | undefined): value is string {
  return typeof value === 'string' && FCM_PROJECT_ID_PATTERN.test(value);
}
