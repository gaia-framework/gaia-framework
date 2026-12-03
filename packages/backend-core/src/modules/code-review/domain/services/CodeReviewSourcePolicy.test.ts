import { expect } from "chai";
import {
  classifyCodeReviewPath,
  isCompleteCodeReviewPatch,
  matchesSimpleGlob,
} from "./CodeReviewSourcePolicy.js";

describe("CodeReviewSourcePolicy", () => {
  it("matches generated directories at the repository root or below it", () => {
    expect(matchesSimpleGlob("dist/app.js", "**/dist/**")).to.equal(true);
    expect(matchesSimpleGlob("packages/api/dist/app.js", "**/dist/**")).to.equal(true);
  });

  it("matches generated suffixes without excluding similar source names", () => {
    expect(matchesSimpleGlob("public/app.min.js", "**/*.min.js")).to.equal(true);
    expect(matchesSimpleGlob("src/app.js", "**/*.min.js")).to.equal(false);
    expect(matchesSimpleGlob("Dist/app.js", "**/dist/**")).to.equal(false);
  });

  it("keeps canonical Git paths literal while normalizing configured patterns", () => {
    expect(classifyCodeReviewPath("packages\\api\\build\\app.js", ["**/build/**"]))
      .to.be.undefined;
    expect(classifyCodeReviewPath("packages/api/build/app.js", ["**\\build\\**"]))
      .to.equal("generated_or_vendor");
  });

  it("treats question marks as literal characters in simple glob patterns", () => {
    expect(matchesSimpleGlob("src/file?.ts", "src/file?.ts")).to.equal(true);
    expect(matchesSimpleGlob("src/file1.ts", "src/file?.ts")).to.equal(false);
    expect(matchesSimpleGlob("?", "?")).to.equal(true);
  });

  it("proves patch completeness from canonical GitHub line counts", () => {
    const patch = "@@ -1,2 +1,2 @@\n-old\n+new\n unchanged";
    expect(isCompleteCodeReviewPatch(patch, 1, 1)).to.equal(true);
    expect(isCompleteCodeReviewPatch(patch, 2, 1)).to.equal(false);
    expect(isCompleteCodeReviewPatch(undefined, 0, 0)).to.equal(false);
    expect(isCompleteCodeReviewPatch("metadata only", 0, 0)).to.equal(false);
  });

  it("rejects a truncated hunk even when changed-line totals match", () => {
    const truncatedAfterChangedLines = "@@ -1,3 +1,3 @@\n-old\n+new\n context";

    expect(isCompleteCodeReviewPatch(truncatedAfterChangedLines, 1, 1)).to.equal(false);
  });

  it("validates every declared hunk length", () => {
    const patch = [
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "@@ -10,2 +10,3 @@",
      " context",
      "+added",
      " final",
    ].join("\n");

    expect(isCompleteCodeReviewPatch(patch, 2, 1)).to.equal(true);
    expect(isCompleteCodeReviewPatch(`${patch}\n+extra`, 3, 1)).to.equal(false);
  });

  it("counts changed source whose content begins with diff marker characters", () => {
    const patch = [
      "--- a/src/counter.ts",
      "+++ b/src/counter.ts",
      "@@ -1,2 +1,2 @@",
      "---retries;",
      "+++index;",
      " unchanged",
    ].join("\n");
    expect(isCompleteCodeReviewPatch(patch, 1, 1)).to.equal(true);
  });
});
