import { expect } from "chai";
import sinon from "sinon";
import type { Knex } from "knex";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import {
  applyKnexMigrationMode,
  validateKnexMigrations,
} from "./runKnexMigrations.js";

describe("runKnexMigrations modes", () => {
  const logger: LoggerService = {
    debug() {},
    error() {},
    info() {},
    warn() {},
  };

  it("rejects pending migrations in validate mode", async () => {
    const list = sinon.stub().resolves([
      [],
      [{ file: "20260726000100_pending.ts" }],
    ]);
    const knex = { migrate: { list } } as unknown as Knex;

    let caught: Error | undefined;
    try {
      await validateKnexMigrations(logger, knex);
    } catch (error) {
      caught = error as Error;
    }

    expect(caught?.message).to.contain("1 pending migration");
  });

  it("does not inspect or mutate migrations in disabled mode", async () => {
    const list = sinon.stub();
    const latest = sinon.stub();
    const knex = { migrate: { list, latest } } as unknown as Knex;

    await applyKnexMigrationMode(logger, knex, "disabled");

    sinon.assert.notCalled(list);
    sinon.assert.notCalled(latest);
  });
});
