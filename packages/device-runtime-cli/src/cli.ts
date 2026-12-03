import { parseCliArgs, readBooleanOption, readStringOption } from "./args.js";
import { initEmbeddedProject } from "./commands/initEmbedded.js";
import { provisionEmbeddedWifi } from "./commands/provisionEmbeddedWifi.js";
import { embeddedTargets } from "./targets/embeddedTargets.js";

export async function runDeviceRuntimeCli(argv: string[]): Promise<void> {
  const { command, options } = parseCliArgs(argv);
  if (command[0] === "list-targets") {
    for (const target of embeddedTargets) {
      console.log(`${target.id}\t${target.label}`);
    }
    return;
  }

  if (command[0] === "init" && command[1] === "embedded") {
    const output = await initEmbeddedProject({
      target: readStringOption(options, "target"),
      name: readStringOption(options, "name"),
      out: readStringOption(options, "out"),
    });
    console.log(`Created embedded firmware project at ${output}`);
    return;
  }

  if (command[0] === "provision" && command[1] === "embedded-wifi") {
    const output = await provisionEmbeddedWifi({
      target: readStringOption(options, "target"),
      backend: readStringOption(options, "backend"),
      code: readStringOption(options, "code"),
      ssid: readStringOption(options, "ssid"),
      password: readStringOption(options, "password"),
      project: readStringOption(options, "project"),
      output: readStringOption(options, "output"),
      deviceName: readStringOption(options, "deviceName"),
      allowInsecureHttp: readBooleanOption(options, "allow-insecure-http"),
    });
    console.log(`Wrote embedded Wi-Fi config to ${output}`);
    return;
  }

  throw new Error([
    "Usage:",
    "  gaia-device-runtime list-targets",
    "  gaia-device-runtime init embedded --target <target> --out <path>",
    "  gaia-device-runtime provision embedded-wifi --target <target> --project <path> --backend <api-url> --code <pairing-code> --ssid <wifi-ssid> --password <wifi-password>",
  ].join("\n"));
}
