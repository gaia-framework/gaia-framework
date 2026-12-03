import path from "node:path";
import { fileURLToPath } from "node:url";
import { tools } from "./tools.js";
import { packageTools } from "./packageTools.js";

const starterRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.env.GAIA_FRAMEWORK_CONFIG_DIR ??= starterRoot;

try {
  console.log("Starting GAIA backend app starter...");
  console.log(`Using config directory: ${process.env.GAIA_FRAMEWORK_CONFIG_DIR}`);

  const { startGaiaBackend } = await import("@gaia-framework/backend-core");
  await startGaiaBackend({ tools: [...tools, ...packageTools] });
} catch (error: unknown) {
  console.error("Fatal error during backend startup:", error);
  process.exit(1);
}
