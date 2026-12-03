#!/usr/bin/env node
import { runDeviceRuntimeCli } from "../cli.js";

runDeviceRuntimeCli(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
