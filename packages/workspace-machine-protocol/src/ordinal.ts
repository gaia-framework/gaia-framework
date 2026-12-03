/** Compare opaque identifiers and canonical JSON keys by UTF-16 code units, independent of locale. */
export function compareOrdinalStrings(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
