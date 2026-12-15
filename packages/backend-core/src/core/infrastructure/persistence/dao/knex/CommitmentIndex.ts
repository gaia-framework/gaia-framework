// A broad prefilter for first-person statements, never proof of a commitment.
// Use the same expression for the partial index and the eligible view. The index
// holds keys only. Edits, imports and deletions update it in the writer transaction.
export function savedPledgePredicate(postgres: boolean) {
  const find = postgres ? 'strpos' : 'instr';
  const hints = ['i ', "i'", 'i’', 'my ', '\t', '\n', '\r', '\u00a0'];
  return (
    '(' +
    hints.map((hint) => find + "(lower(content), '" + hint.replaceAll("'", "''") + "') > 0").join(' OR ') +
    ')'
  );
}
