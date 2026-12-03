import { expect } from "chai";
import {
  MAX_MEMORY_CONTENT_CHARACTERS,
  MAX_MEMORY_SEARCH_QUERY_CHARACTERS,
  MAX_MEMORY_SEARCH_RESULTS,
} from "../../../../../domain/services/memory/MemoryPolicy.js";
import { memoryToolSchemas } from "./schemas.js";

describe("memoryToolSchemas", () => {
  it("uses the domain memory content limit", () => {
    expect(memoryToolSchemas.create_memory.parameters.properties.content.maxLength)
      .to.equal(MAX_MEMORY_CONTENT_CHARACTERS);
  });

  it("exposes bounded model-directed memory search", () => {
    expect(memoryToolSchemas.search_memories.parameters.properties.query.maxLength)
      .to.equal(MAX_MEMORY_SEARCH_QUERY_CHARACTERS);
    expect(memoryToolSchemas.search_memories.parameters.properties.maxResults.maximum)
      .to.equal(MAX_MEMORY_SEARCH_RESULTS);
  });

  it("requires exact opaque IDs for updates and deletes", () => {
    expect(memoryToolSchemas.update_memory.parameters.required)
      .to.deep.equal(["memoryId", "content"]);
    expect(memoryToolSchemas.update_memory.parameters.properties.content.maxLength)
      .to.equal(MAX_MEMORY_CONTENT_CHARACTERS);
    expect(memoryToolSchemas.delete_memory.parameters.required)
      .to.deep.equal(["memoryId"]);
  });
});
