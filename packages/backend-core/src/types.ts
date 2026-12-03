import { GaiaBackendBuilder } from "./main.js";
import { Services } from "./services.js";

export type PluginFunction = (builder: GaiaBackendBuilder, services: Services) => void;

export interface PluginObject {
  name?: string;
  version?: string;
  description?: string;
  register: (builder: GaiaBackendBuilder, services: Services) => void;
}

export type Plugin = PluginFunction | PluginObject;