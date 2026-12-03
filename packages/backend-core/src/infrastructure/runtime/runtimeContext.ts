import { Container } from "inversify";

import { ConfigService } from "@gaia-framework/config";
import { GaiaPromptTemplates } from "../../core/domain/models/prompts/GaiaPromptTemplates.js";

export interface GaiaRuntimeContextState {
  container: Container;
  configService: ConfigService;
  promptTemplates: GaiaPromptTemplates;
}

let activeRuntimeContext: GaiaRuntimeContextState | undefined;

export function setActiveRuntimeContext(context: GaiaRuntimeContextState): void {
  activeRuntimeContext = context;
}

export function clearActiveRuntimeContext(): void {
  activeRuntimeContext = undefined;
}

export function getActiveRuntimeContext(): GaiaRuntimeContextState {
  if (!activeRuntimeContext) {
    throw new Error(
      "GAIA runtime context has not been initialized. Initialize the backend runtime before accessing container-backed services.",
    );
  }

  return activeRuntimeContext;
}

export function getActiveContainer(): Container {
  return getActiveRuntimeContext().container;
}

export function getActiveConfigService(): ConfigService {
  return getActiveRuntimeContext().configService;
}
