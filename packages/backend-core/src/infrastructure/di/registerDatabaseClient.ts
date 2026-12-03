import { Container } from "inversify";
import type { Knex } from "knex";
import { ConfigService } from "@gaia-framework/config";
import { createKnexClient } from "../../shared/persistence/knex/knexClient.js";
import { SharedTypes } from "../../shared/di/types.js";

export function registerDatabaseClient(container: Container, configService: ConfigService) {
  const databaseType = configService.getString("database.type");

  if (databaseType === "pg" || databaseType === "sqlite") {
    container
      .bind<Knex>(SharedTypes.KnexClient)
      .toDynamicValue(() => createKnexClient(configService))
      .inSingletonScope();
  }
}
