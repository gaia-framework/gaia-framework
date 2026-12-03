import { expect } from "chai";
import { InvalidMemoryCursorError } from "../../../domain/errors/MemoryManagementErrors.js";
import { decodeMemoryCursor, encodeMemoryCursor } from "./MemoryManagementCursor.js";

describe("MemoryManagementCursor", () => {
  const memory = {
    id: "memory-1",
    userId: "user-1",
    content: "Use PowerShell",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  };

  it("round trips the deterministic sort position", () => {
    const cursor = encodeMemoryCursor(memory, "shell");

    expect(decodeMemoryCursor(cursor, "shell")).to.deep.equal({
      id: "memory-1",
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    });
  });

  it("binds a cursor to its normalized management filter", () => {
    const cursor = encodeMemoryCursor(memory, "shell");

    expect(() => decodeMemoryCursor(cursor, "terminal"))
      .to.throw(InvalidMemoryCursorError);
  });

  it("rejects malformed cursors", () => {
    expect(() => decodeMemoryCursor("not-a-cursor", undefined))
      .to.throw(InvalidMemoryCursorError);
  });
});
