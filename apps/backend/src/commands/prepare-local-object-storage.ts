import "../config/env.js";

const { prepareLocalObjectStorage } = await import("@gaia-framework/backend-core");

await prepareLocalObjectStorage()
  .then(result => {
    if (result.status === "created") {
      console.info("Local object-storage target created.");
    } else if (result.status === "existing") {
      console.info("Local object-storage target is ready.");
    }
  })
  .catch(error => {
    console.error(
      "Local object-storage preparation failed. Verify the configured target is reachable and writable.",
      error instanceof Error ? error.name : "UnknownError",
    );
    process.exitCode = 1;
  });
