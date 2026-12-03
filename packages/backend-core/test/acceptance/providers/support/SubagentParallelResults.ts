import assert from 'node:assert/strict';

export function assertParallelChildResult(text: string, marker: string): number {
  const result = readFinalResult(text);
  assert.equal(typeof result.marker, 'string');
  const index = Array.from({ length: 10 }, (_, value) => value + 1)
    .find(value => result.marker === `${marker}-worker-${String(value).padStart(2, '0')}`);
  assert(index, 'The final result must identify its exact child assignment');
  assert.deepEqual(result, { marker: result.marker, n: index * 10, total: sumOfSquares(index * 10) });

  return index;
}

export function assertParallelParentResult(text: string, marker: string): void {
  const result = readFinalResult(text);
  assert.equal(result.marker, marker);
  assert(Array.isArray(result.totals), 'The final parent result must contain a totals array');
  assert.equal(result.totals.length, 10);
  const totals = result.totals as Array<{ n: number; total: number }>;
  assert(totals.every(item => item && typeof item === 'object' && Number.isSafeInteger(item.n)));
  assert.deepEqual({ ...result, totals: [...totals].sort((left, right) => left.n - right.n) }, {
    marker,
    totals: Array.from({ length: 10 }, (_, index) => ({ n: (index + 1) * 10, total: sumOfSquares((index + 1) * 10) })),
  });
}

function readFinalResult(text: string): Record<string, unknown> {
  const blocks = [...text.matchAll(/<subagent_result>([\s\S]*?)<\/subagent_result>/g)];
  assert.equal(blocks.length, 1, 'Require exactly one explicitly framed final JSON result');
  const result: unknown = JSON.parse(blocks[0][1]);
  assert(result && typeof result === 'object' && !Array.isArray(result));

  return result as Record<string, unknown>;
}

function sumOfSquares(count: number): number {
  return count * (count + 1) * (2 * count + 1) / 6;
}
