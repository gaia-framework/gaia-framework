export interface CodeReviewTokenCounter {
  count(text: string, model: string): number;
}
