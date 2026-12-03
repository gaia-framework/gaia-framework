import { useState } from "react";
import type { LLMInfo, ReasoningEffort } from "@gaia-framework/browser-sdk";

const preferenceKey = (model: string) => `gaia.reasoningEffort:${model}`;

export function useModelReasoningEffort(model?: LLMInfo, conversationEffort?: ReasoningEffort) {
  const [preferences, setPreferences] = useState<Record<string, string>>({});
  const allowed = model?.supportedReasoningEfforts ?? [];
  let saved: string | null = null;
  try {
    saved = model ? localStorage.getItem(preferenceKey(model.id)) : null;
  } catch {
    // Browser storage may be disabled.
  }
  const selected = model && Object.hasOwn(preferences, model.id) ? preferences[model.id] : saved ?? conversationEffort;
  const effort = allowed.find(value => value === selected);
  const setEffort = (value: string) => {
    if (!model || (value && !allowed.includes(value as ReasoningEffort))) return;
    setPreferences(previous => ({ ...previous, [model.id]: value }));
    try {
      localStorage.setItem(preferenceKey(model.id), value);
    } catch {
      // Keep the in-memory selection when persistent browser storage is disabled.
    }
  };
  return { allowed, effort, setEffort };
}
