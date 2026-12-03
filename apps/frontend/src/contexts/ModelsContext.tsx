import React from "react";
import type { LLMInfo } from "@gaia-framework/browser-sdk";

interface ModelsContextValue {
  models: string[];
  modelCatalog?: LLMInfo[];
  selectedModel: string;
  setSelectedModel: (model: string) => void;
}

export const ModelsContext = React.createContext<ModelsContextValue | undefined>(undefined);
