import { expect } from "chai";
import { parseCodeReviewJson } from "./parseCodeReviewJson.js";

describe("parseCodeReviewJson", () => {
  it("accepts a bare JSON object or a standard JSON code fence", () => {
    expect(parseCodeReviewJson('{"findings":[]}')).to.deep.equal({ findings: [] });
    expect(parseCodeReviewJson('```json\n{"findings":[]}\n```')).to.deep.equal({ findings: [] });
    expect(parseCodeReviewJson('```\n{"findings":[]}\n```')).to.deep.equal({ findings: [] });
  });

  it("rejects prose, multiple objects, and non-object JSON", () => {
    expect(() => parseCodeReviewJson('Result: {"findings":[]}')).to.throw("exactly one JSON object");
    expect(() => parseCodeReviewJson('{} {}')).to.throw(SyntaxError);
    expect(() => parseCodeReviewJson('[]')).to.throw("exactly one JSON object");
    expect(() => parseCodeReviewJson('```typescript\n{}\n```')).to.throw("exactly one JSON object");
  });
});
