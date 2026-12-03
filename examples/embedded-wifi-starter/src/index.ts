console.info([
  "GAIA embedded Wi-Fi starter",
  "",
  "This example uses @gaia-framework/device-runtime-cli to generate and provision",
  "standalone UNO R4 WiFi or ESP32 firmware projects.",
  "",
  "Start with:",
  "  yarn device:firmware:targets",
  "  yarn device:firmware:init --target uno-r4-wifi --name demo-uno-wifi --out ./firmware/demo-uno-wifi",
  "  yarn device:provision:embedded-wifi --target uno-r4-wifi --project ./firmware/demo-uno-wifi ...",
  "",
  "See README.md for the full upload and manual test flow.",
].join("\n"));
