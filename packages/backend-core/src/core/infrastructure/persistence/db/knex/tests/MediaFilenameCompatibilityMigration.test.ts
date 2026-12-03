import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import knex, { type Knex } from "knex";
import { up } from "../migrations/media/20260904000200_align_media_filename.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("Media filename compatibility migration", () => {
  let database: Knex;

  beforeEach(async () => {
    database = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await database.schema.createTable("media", table => {
      table.string("id").primary();
      table.text("key").notNullable();
    });
    await database("media").insert({ id: "media-1", key: "users/user-1/captures/original.mp4" });
  });

  afterEach(async () => database.destroy());

  it("adds the required filename without discarding legacy Media rows", async () => {
    await up(database);

    expect((await database("media").where({ id: "media-1" }).first()).fileName).to.equal("media");
    expect((await database("media").columnInfo("fileName")).nullable).to.equal(false);
    await expect(up(database)).to.be.fulfilled;
  });
});
