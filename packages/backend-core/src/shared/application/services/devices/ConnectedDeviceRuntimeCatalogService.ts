import { injectable } from "inversify";

export type ConnectedDeviceRuntimeTransport =
  | "local_agent_websocket"
  | "mqtt"
  | "usb_serial_bridge"
  | "embedded_http";

export interface ConnectedDeviceRuntime {
  name: string;
  displayName: string;
  runtimeKind?: "local_agent" | "embedded_http";
  identityMode?: "standalone" | "bridged" | "subdevice";
  transport?: ConnectedDeviceRuntimeTransport;
  supportedTransports?: ConnectedDeviceRuntimeTransport[];
  physicalLink?: string | null;
  gatewayDeviceId?: string | null;
  description?: string;
  defaultDeviceKind?: string;
  defaultLabel?: string;
  exampleDeviceName?: string;
}

export interface ConnectedDeviceRuntimeCatalogService {
  listRuntimes(): ConnectedDeviceRuntime[];
  setRuntimes(runtimes: ConnectedDeviceRuntime[]): void;
}

const runtimeNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

@injectable()
export class InMemoryConnectedDeviceRuntimeCatalogService implements ConnectedDeviceRuntimeCatalogService {
  private runtimes: ConnectedDeviceRuntime[] = [];

  listRuntimes(): ConnectedDeviceRuntime[] {
    return this.runtimes.map(runtime => ({
      ...runtime,
      supportedTransports: runtime.supportedTransports ? [...runtime.supportedTransports] : undefined,
    }));
  }

  setRuntimes(runtimes: ConnectedDeviceRuntime[]): void {
    const seen = new Set<string>();
    const normalized = runtimes.map(runtime => this.validateRuntime(runtime));

    for (const runtime of normalized) {
      if (seen.has(runtime.name)) {
        throw new Error(`Device runtime conflict: A runtime named "${runtime.name}" is already registered.`);
      }
      seen.add(runtime.name);
    }

    this.runtimes = normalized;
  }

  private validateRuntime(runtime: ConnectedDeviceRuntime): ConnectedDeviceRuntime {
    const name = typeof runtime.name === "string" ? runtime.name.trim() : "";
    const displayName = typeof runtime.displayName === "string" ? runtime.displayName.trim() : "";

    if (!runtimeNamePattern.test(name)) {
      throw new Error("Device runtime name must be 1-64 characters and contain only letters, numbers, underscores, or hyphens.");
    }
    if (!displayName) {
      throw new Error(`Device runtime "${name}" must have a displayName.`);
    }

    const runtimeKind = runtime.runtimeKind === "embedded_http" ? "embedded_http" : "local_agent";
    const transport = this.normalizeTransport(runtime.transport, runtimeKind);
    const supportedTransports = this.normalizeSupportedTransports(runtime.supportedTransports, transport, runtimeKind);
    return {
      name,
      displayName,
      runtimeKind,
      identityMode: this.normalizeIdentityMode(runtime.identityMode),
      transport,
      supportedTransports,
      physicalLink: this.normalizeOptionalString(runtime.physicalLink, 80),
      gatewayDeviceId: this.normalizeOptionalString(runtime.gatewayDeviceId, 120),
      ...(runtime.description?.trim() ? { description: runtime.description.trim() } : {}),
      ...(runtime.defaultDeviceKind?.trim() ? { defaultDeviceKind: runtime.defaultDeviceKind.trim() } : {}),
      ...(runtime.defaultLabel?.trim() ? { defaultLabel: runtime.defaultLabel.trim() } : {}),
      ...(runtime.exampleDeviceName?.trim() ? { exampleDeviceName: runtime.exampleDeviceName.trim() } : {}),
    };
  }

  private normalizeIdentityMode(identityMode: ConnectedDeviceRuntime["identityMode"]): NonNullable<ConnectedDeviceRuntime["identityMode"]> {
    return identityMode === "bridged" || identityMode === "subdevice" ? identityMode : "standalone";
  }

  private normalizeTransport(
    transport: ConnectedDeviceRuntime["transport"],
    runtimeKind: ConnectedDeviceRuntime["runtimeKind"],
  ): NonNullable<ConnectedDeviceRuntime["transport"]> {
    if (transport === "usb_serial_bridge" || transport === "embedded_http" || transport === "local_agent_websocket" || transport === "mqtt") {
      return transport;
    }
    return runtimeKind === "embedded_http" ? "embedded_http" : "local_agent_websocket";
  }

  private normalizeSupportedTransports(
    values: ConnectedDeviceRuntime["supportedTransports"],
    defaultTransport: ConnectedDeviceRuntimeTransport,
    runtimeKind: ConnectedDeviceRuntime["runtimeKind"],
  ): ConnectedDeviceRuntimeTransport[] {
    const supported = values?.length ? [...new Set(values)] : [defaultTransport];
    if (!supported.includes(defaultTransport)) {
      throw new Error("Device runtime supportedTransports must include its default transport.");
    }
    const allowed = runtimeKind === "embedded_http"
      ? new Set<ConnectedDeviceRuntimeTransport>(["embedded_http"])
      : new Set<ConnectedDeviceRuntimeTransport>(["local_agent_websocket", "mqtt", "usb_serial_bridge"]);
    if (supported.some(transport => !allowed.has(transport))) {
      throw new Error("Device runtime includes a transport that is incompatible with its runtime kind.");
    }
    return supported;
  }

  private normalizeOptionalString(value: string | null | undefined, maxLength: number): string | null | undefined {
    if (value === null) return null;
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed ? trimmed.slice(0, maxLength) : undefined;
  }
}
