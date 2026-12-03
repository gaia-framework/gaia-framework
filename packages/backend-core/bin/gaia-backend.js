#!/usr/bin/env node
const usage = "Usage: gaia-backend <migrate|prepare-local-object-storage>";
const [command, ...extra] = process.argv.slice(2);

if (command === "--help" && extra.length === 0) {
  console.log(usage);
} else if (extra.length || !["migrate", "prepare-local-object-storage"].includes(command)) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const { migrateGaiaDatabase, prepareLocalObjectStorage } = await import("../build/src/index.js");

    if (command === "migrate") {
      await migrateGaiaDatabase();
    } else {
      const { status } = await prepareLocalObjectStorage();
      console.log(`Local object storage: ${status}.`);
    }
  } catch (error) {
    const kind = error instanceof Error ? error.name : "UnknownError";
    console.error(`gaia-backend ${command} failed (${kind}). Check the application configuration and service connectivity.`);
    process.exitCode = 1;
  }
}
