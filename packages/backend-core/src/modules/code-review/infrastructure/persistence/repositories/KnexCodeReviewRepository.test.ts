import { expect } from "chai";
import { isUniqueViolation } from "./KnexCodeReviewRepository.js";

describe("KnexCodeReviewRepository constraint classification", () => {
  it("recognizes only PostgreSQL and SQLite uniqueness violations", () => {
    expect(isUniqueViolation({ code: "23505" })).to.equal(true);
    expect(isUniqueViolation({ code: "SQLITE_CONSTRAINT_UNIQUE" })).to.equal(true);
    expect(isUniqueViolation({ code: "SQLITE_CONSTRAINT_PRIMARYKEY" })).to.equal(true);
    expect(isUniqueViolation({ errno: 2_067 })).to.equal(true);
    expect(isUniqueViolation({
      code: "SQLITE_CONSTRAINT",
      message: "UNIQUE constraint failed: code_reviews.id",
    })).to.equal(true);
  });

  it("does not hide foreign-key, not-null, check, or trigger failures", () => {
    for (const error of [
      { code: "SQLITE_CONSTRAINT_FOREIGNKEY", message: "FOREIGN KEY constraint failed" },
      { code: "SQLITE_CONSTRAINT_NOTNULL", message: "NOT NULL constraint failed" },
      { code: "SQLITE_CONSTRAINT_CHECK", message: "CHECK constraint failed" },
      { code: "SQLITE_CONSTRAINT_TRIGGER", message: "trigger constraint failed" },
      { code: "SQLITE_CONSTRAINT", message: "FOREIGN KEY constraint failed" },
    ]) {
      expect(isUniqueViolation(error)).to.equal(false);
    }
  });
});
