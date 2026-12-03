export class MemoryNotFoundError extends Error {
  constructor() {
    super("Memory not found");
    this.name = "MemoryNotFoundError";
  }
}

export class DuplicateMemoryError extends Error {
  constructor() {
    super("A memory with this content already exists");
    this.name = "DuplicateMemoryError";
  }
}

export class InvalidMemoryCursorError extends Error {
  constructor() {
    super("The memory page cursor is invalid for this query");
    this.name = "InvalidMemoryCursorError";
  }
}
