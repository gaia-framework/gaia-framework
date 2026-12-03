import { expect } from "chai";
import createKnex from "knex";
import fs from "node:fs";
import path from "node:path";
import { ConfigReader } from "@gaia-framework/config";
import { ConfigService } from "@gaia-framework/config";
import { createKnexConfig } from "./knexConfig.js";
import { ConcurrentSqliteClient } from "./ConcurrentSqliteClient.js";

describe("createKnexConfig", () => {
  function createConfig(filename: string, options: { durable?: boolean; live?: boolean; rollback?: boolean } = {}): ConfigService {
    return new ConfigService(new ConfigReader({
      database: {
        sqlite: { filename },
        postgres: { ssl: {} },
      },
      ai: {
        llm: { options: { execution: { enabled: options.durable } } },
        speech: { live: { enabled: options.live } },
      },
      voiceMedia: { primaryWebSocketRollback: options.rollback },
    }));
  }

  it("preserves memory and absolute SQLite paths while resolving relative names under data", () => {
    const absolutePath = path.resolve("persistent", "gaia.sqlite");

    expect(createKnexConfig(createConfig(":memory:")).sqlite.connection).to.deep.equal({
      filename: ":memory:",
    });
    expect(createKnexConfig(createConfig(absolutePath)).sqlite.connection).to.deep.equal({
      filename: absolutePath,
    });
    expect(createKnexConfig(createConfig("gaia.sqlite")).sqlite.connection).to.deep.equal({
      filename: path.join("data", "gaia.sqlite"),
    });
  });

  for (const [name, options, expected] of [
    ["ordinary tasks with no execution configuration", {}, ConcurrentSqliteClient],
    ["deprecated disabled execution alias", { durable: false }, ConcurrentSqliteClient],
    ["durable execution with voice disabled", { durable: true, live: false }, ConcurrentSqliteClient],
    ["durable execution with the voice rollback", { durable: true, live: true, rollback: true }, ConcurrentSqliteClient],
    ["live media persistence", { live: true, rollback: false }, ConcurrentSqliteClient],
    ["the legacy voice rollback with checkpointed tasks", { live: true, rollback: true }, ConcurrentSqliteClient],
  ] as const) {
    it(`selects the compatible SQLite transaction client for ${name}`, () => {
      expect(createKnexConfig(createConfig(":memory:", options)).sqlite.client).to.equal(expected);
    });
  }

  it("discovers migration directories from absolute paths on the current platform", () => {
    const directories = createKnexConfig(createConfig(":memory:")).sqlite.migrations?.directory;

    expect(directories).to.be.an("array").that.is.not.empty;

    for (const directory of directories as string[])
      expect(fs.statSync(directory).isDirectory()).to.equal(true);
  });

  it("enables SQLite foreign key enforcement on pooled connections", async () => {
    const configService = createConfig(":memory:");
    const knex = createKnex(createKnexConfig(configService).sqlite);

    try {
      const result = await knex.raw("PRAGMA foreign_keys") as Array<{ foreign_keys: number }>;

      expect(result).to.deep.equal([{ foreign_keys: 1 }]);
    } finally {
      await knex.destroy();
    }
  });
});
