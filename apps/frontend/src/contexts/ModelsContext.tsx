import React from "react";
import type { LLMInfo } from "@gaia-framework/browser-sdk";

export type ModelCatalogStatus = "loading" | "ready" | "error";

interface ModelsContextValue {
  models: string[];
  modelCatalog?: LLMInfo[];
  catalogStatus?: ModelCatalogStatus;
  retryCatalog?: () => void;
  selectedModel: string;
  setSelectedModel: (model: string) => void;
}

export const ModelsContext = React.createContext<ModelsContextValue | undefined>(undefined);
