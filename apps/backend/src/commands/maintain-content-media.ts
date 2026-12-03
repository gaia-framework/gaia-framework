import "../config/env.js";

const mode = process.argv[2];
if (mode !== "audit" && mode !== "remediate") {
  console.error("Usage: content-media:<audit|remediate>");
  process.exitCode = 2;
} else {
  const { maintainContentMedia } = await import("@gaia-framework/backend-core");
  try {
    const result = await maintainContentMedia(mode);
    console.info(JSON.stringify(result));
  } catch (error) {
    console.error(
      "Content-media maintenance failed.",
      error instanceof Error ? error.name : "UnknownError",
    );
    process.exitCode = 1;
  }
}
