import { injectable } from "inversify";
import { encoding_for_model, type Tiktoken } from "tiktoken";
import type { CodeReviewTokenCounter } from "../../application/ports/CodeReviewTokenCounter.js";

@injectable()
export class TiktokenCodeReviewTokenCounter implements CodeReviewTokenCounter {
  private readonly o200kEncoder: Tiktoken = encoding_for_model("gpt-4o");
  private readonly cl100kEncoder: Tiktoken = encoding_for_model("gpt-4");

  count(text: string, model: string): number {
    const normalizedModel = model.split("/").at(-1)?.toLocaleLowerCase("en-US") ?? "";
    if (/^gpt-(?:4o|4\.1|5)/.test(normalizedModel)) {
      return this.o200kEncoder.encode(text).length;
    }
    if (/^gpt-(?:3\.5|4)(?:-|$)/.test(normalizedModel)) {
      return this.cl100kEncoder.encode(text).length;
    }
    return Math.max(
      this.o200kEncoder.encode(text).length,
      this.cl100kEncoder.encode(text).length,
      Buffer.byteLength(text, "utf8"),
    );
  }
}
