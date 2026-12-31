// Some provider output has no IDs and can repeat verbatim. Count only equal
// values so inserting an unrelated entry preserves the other React children.
export function occurrenceKeys() {
  const counts = new Map<string, number>();
  return (value: string) => {
    const count = counts.get(value) ?? 0;
    counts.set(value, count + 1);
    return count + ':' + value;
  };
}
