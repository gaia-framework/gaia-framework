/** Framing headroom shared by admission and portable text request estimates. */
export function withTextRequestOverhead(tokens: number): number {
  return Math.ceil(tokens * 1.1) + 64;
}
