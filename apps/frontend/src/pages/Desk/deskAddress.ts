import { z } from 'zod';

// Browser email fields also accept local domains such as name@company.
// Use the Desk API's address rules for typed and provider-supplied values.
const address = z.string().email().max(254);

export function validDeskAddress(value: string) {
  return address.safeParse(value).success;
}

export const splitAddresses = (text: string) => text.split(/[,;]/).map(value => value.trim()).filter(Boolean);

export function addressValidity(text: string, limit: number) {
  const entries = splitAddresses(text);
  if (entries.length > limit) return 'Enter up to ' + limit + ' addresses.';
  if (!entries.every(validDeskAddress)) return 'Check each email address. Use a complete address such as name@example.com.';

  return '';
}
