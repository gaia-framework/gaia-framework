export type DatabaseTimestamp = Date | string | number;

export function readDatabaseTimestamp(value: DatabaseTimestamp): Date {
  // SQLite CURRENT_TIMESTAMP is UTC but does not include a timezone suffix.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)) {
    return new Date(`${value.replace(' ', 'T')}Z`);
  }
  return new Date(value);
}
