import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useServices } from "../hooks/useServices";
import { ModelsContext } from "./ModelsContext";
import logger from "../utils/logger";
import type { LLMInfo } from "@gaia-framework/browser-sdk";

interface ModelsProviderProps {
  children: React.ReactNode;
}

const FALLBACK_MODEL = "openai/gpt-6.2-sol";

const isOpenCodeOrOllamaCloud = (model: string) => model.startsWith("opencode/") || model.startsWith("ollama-cloud/");
const keepExplicitRoute = (model: string) => model.startsWith("ollama/") || isOpenCodeOrOllamaCloud(model);

const resolveCatalogSelection = (
  modelIds: string[],
  savedModel: string | null,
  backendDefault: string | undefined,
): string | null => {
  if (savedModel && (modelIds.includes(savedModel) || keepExplicitRoute(savedModel))) {
    return savedModel;
  }

  const fallback = backendDefault && (modelIds.includes(backendDefault) || keepExplicitRoute(backendDefault))
    ? backendDefault : modelIds[0] ?? null;
  if (fallback && isOpenCodeOrOllamaCloud(fallback)) {
    const localModel = [savedModel, backendDefault].find(model => model?.startsWith("lmstudio/") || model?.startsWith("foundry-local/"));
    if (localModel) return localModel;
  }
  return fallback;
};

export const ModelsProvider: React.FC<ModelsProviderProps> = ({ children }) => {
  const { modelService } = useServices();
  const [models, setModels] = useState<string[]>([]);
  const [modelCatalog, setModelCatalog] = useState<LLMInfo[]>([]);

  const [selectedModel, _setSelectedModel] = useState(() => {
    return localStorage.getItem("defaultModel") ?? FALLBACK_MODEL;
  });

  const setSelectedModel = useCallback((model: string) => {
    _setSelectedModel(model);
    localStorage.setItem("defaultModel", model);
  }, []);

  useEffect(() => {
    const fetchModels = async () => {
      try {
        const catalog = await modelService.fetchModelCatalog();
        const modelIds = catalog.models.map(model => model.id);
        const catalogSelection = resolveCatalogSelection(
          modelIds,
          localStorage.getItem("defaultModel"),
          catalog.defaultModel,
        );

        setModels(modelIds);
        setModelCatalog(catalog.models);
        if (catalogSelection) {
          _setSelectedModel(catalogSelection);
          localStorage.setItem("defaultModel", catalogSelection);
        }
      } catch (error) {
        logger.error("Failed to load model catalog; using the local fallback model.", error);
      }
    };

    void fetchModels();
  }, [modelService]);

  const contextValue = useMemo(() => ({ models, modelCatalog, selectedModel, setSelectedModel }),
    [models, modelCatalog, selectedModel, setSelectedModel]);
  return (
    <ModelsContext.Provider value={contextValue}>
      {children}
    </ModelsContext.Provider>
  );
};
