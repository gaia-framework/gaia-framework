export const EMBEDDED_TARGET_UNO_R4_WIFI = "uno-r4-wifi";
export const EMBEDDED_TARGET_ESP32 = "esp32";
export const EMBEDDED_TARGET_UNO_R4_SERIAL = "uno-r4-serial";

export interface EmbeddedTarget {
  id: string;
  label: string;
  deviceName: string;
  deviceKind: string;
  platform: string;
  clientKind: string;
  firmwareVersion: string;
  templateDirectory: string;
  templateSketchFile: string;
  includeFirmwareKitSources?: boolean;
  defaultProjectName: string;
  commandLabel: string;
}

export const embeddedTargets: readonly EmbeddedTarget[] = [
  {
    id: EMBEDDED_TARGET_UNO_R4_WIFI,
    label: "Arduino UNO R4 WiFi",
    deviceName: "Arduino UNO R4 WiFi",
    deviceKind: "arduino_uno_r4_wifi",
    platform: "arduino",
    clientKind: "embedded-http",
    firmwareVersion: "0.1.0",
    templateDirectory: "uno-r4-wifi",
    templateSketchFile: "UnoR4WifiLed.ino",
    includeFirmwareKitSources: true,
    defaultProjectName: "workbench-uno",
    commandLabel: "Arduino UNO R4 WiFi",
  },
  {
    id: EMBEDDED_TARGET_UNO_R4_SERIAL,
    label: "Arduino UNO R4 Serial Bridge",
    deviceName: "Arduino UNO R4 Serial Bridge",
    deviceKind: "arduino_uno_r4_serial",
    platform: "arduino",
    clientKind: "serial-json-lines",
    firmwareVersion: "1.0.0",
    templateDirectory: "uno-r4-serial",
    templateSketchFile: "UnoR4SerialBridge.ino",
    includeFirmwareKitSources: false,
    defaultProjectName: "workbench-uno-serial",
    commandLabel: "Arduino UNO R4 Serial Bridge",
  },
  {
    id: EMBEDDED_TARGET_ESP32,
    label: "ESP32",
    deviceName: "ESP32",
    deviceKind: "esp32",
    platform: "esp32",
    clientKind: "embedded-http",
    firmwareVersion: "0.1.0",
    templateDirectory: "esp32",
    templateSketchFile: "Esp32Led.ino",
    includeFirmwareKitSources: true,
    defaultProjectName: "workbench-esp32",
    commandLabel: "ESP32",
  },
];

export function findEmbeddedTarget(id: string | undefined): EmbeddedTarget | undefined {
  return embeddedTargets.find(target => target.id === (id ?? EMBEDDED_TARGET_UNO_R4_WIFI));
}

export function getEmbeddedTarget(id: string | undefined): EmbeddedTarget {
  const target = findEmbeddedTarget(id);
  if (!target) {
    throw new Error([
      `Unknown embedded target: ${id}`,
      `Available targets: ${embeddedTargets.map(candidate => candidate.id).join(", ")}`,
    ].join("\n"));
  }
  return target;
}
