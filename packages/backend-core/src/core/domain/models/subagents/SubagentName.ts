export const MAX_SUBAGENT_NAME_LENGTH = 80;

/** A visible worker identity, independent from its changing assignments. */
export function isValidSubagentName(value: string): boolean {
  return value.length > 0 && value.length <= MAX_SUBAGENT_NAME_LENGTH && value === value.trim()
    && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}
