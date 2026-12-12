import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useServices } from "../hooks/useServices";
import { ModelsContext, type ModelCatalogStatus } from "./ModelsContext";
import logger from "../utils/logger";
import { hostedModelRouteLabel } from "../utils/hostedModelRoute";
import type { LLMInfo } from "@gaia-framework/browser-sdk";

interface ModelsProviderProps {
  children: React.ReactNode;
}

const FALLBACK_MODEL = "openai/gpt-6.2-sol";

function readDefaultModel() {
  try {
    return localStorage.getItem("defaultModel");
  } catch {
    return null;
  }
}

const keepExplicitRoute = (model: string) => model.startsWith("ollama/") || Boolean(hostedModelRouteLabel(model));

function retainSavedModel(savedModel: string, modelIds: readonly string[]) {
  if (modelIds.includes(savedModel) || keepExplicitRoute(savedModel)) return true;

  // A partial catalog cannot distinguish a provider outage from a retired route.
  const separator = savedModel.indexOf("/");
  if (separator < 1 || separator === savedModel.length - 1) return false;
  const providerPrefix = savedModel.slice(0, separator + 1);
  return !modelIds.some(id => id.startsWith(providerPrefix));
}

const resolveCatalogSelection = (
  modelIds: string[],
  savedModel: string | null,
  backendDefault: string | undefined,
): string | null => {
  if (savedModel && retainSavedModel(savedModel, modelIds)) {
    return savedModel;
  }

  const fallback = backendDefault && (modelIds.includes(backendDefault) || keepExplicitRoute(backendDefault))
    ? backendDefault : modelIds[0] ?? null;
  if (hostedModelRouteLabel(fallback)) {
    const localModel = [savedModel, backendDefault].find(model => model?.startsWith("lmstudio/") || model?.startsWith("foundry-local/"));
    if (localModel) return localModel;
  }
  return fallback;
};

export const ModelsProvider: React.FC<ModelsProviderProps> = ({ children }) => {
  const { modelService } = useServices();
  const [models, setModels] = useState<string[]>([]);
  const [modelCatalog, setModelCatalog] = useState<LLMInfo[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<ModelCatalogStatus>("loading");
  const [attempt, setAttempt] = useState(0);
  const retryCatalog = useCallback(() => {
    setCatalogStatus("loading");
    setAttempt(previous => previous + 1);
  }, []);

  const [selectedModel, _setSelectedModel] = useState(() => {
    return readDefaultModel() ?? FALLBACK_MODEL;
  });
  const unsavedModel = useRef<string | null>(null);

  const setSelectedModel = useCallback((model: string) => {
    _setSelectedModel(model);
    try {
      localStorage.setItem("defaultModel", model);
      unsavedModel.current = null;
    } catch {
      unsavedModel.current = model;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const fetchModels = async () => {
      try {
        const catalog = await modelService.fetchModelCatalog();
        if (!active) return;

        const modelIds = catalog.models.map(model => model.id);
        const catalogSelection = resolveCatalogSelection(
          modelIds,
          unsavedModel.current ?? readDefaultModel(),
          catalog.defaultModel,
        );

        setModels(modelIds);
        setModelCatalog(catalog.models);
        setCatalogStatus("ready");
        if (catalogSelection) {
          setSelectedModel(catalogSelection);
        }
      } catch (error) {
        if (!active) return;
        setCatalogStatus("error");
        logger.error("Failed to load model catalog; using the local fallback model.", error);
      }
    };

    void fetchModels();
    return () => { active = false; };
  }, [modelService, attempt, setSelectedModel]);

  const contextValue = useMemo(() => ({
    models, modelCatalog, catalogStatus, retryCatalog, selectedModel, setSelectedModel,
  }), [models, modelCatalog, catalogStatus, retryCatalog, selectedModel, setSelectedModel]);
  return (
    <ModelsContext.Provider value={contextValue}>
      {children}
    </ModelsContext.Provider>
  );
};
