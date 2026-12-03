import { expect } from "chai";
import { NewsTool } from "./NewsTool.js";
import { searchToolSchemas } from "./schemas.js";
import { BingSearchService } from "./BingSearchService.js";

describe("NewsTool", () => {
  it("can derive schemas for every search function without missing handlers", () => {
    const tool = new NewsTool({} as BingSearchService);

    expect(tool.getSchemas().map((schema) => schema.name)).to.deep.equal(
      Object.values(searchToolSchemas).map((schema) => schema.name),
    );
  });
});
