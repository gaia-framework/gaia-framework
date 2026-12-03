import dotenv from "dotenv";

dotenv.config();

const { migrateGaiaDatabase } = await import("@gaia-framework/backend-core");

await migrateGaiaDatabase().catch(error => {
  console.error(
    "Database migration command failed:",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
