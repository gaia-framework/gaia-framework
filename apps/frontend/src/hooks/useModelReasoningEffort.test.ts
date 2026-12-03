import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { LLMInfo } from "@gaia-framework/browser-sdk";
import { useModelReasoningEffort } from "./useModelReasoningEffort";

const astra: LLMInfo = { id: "openai/gpt-6-astra", type: "llm", provider: "OpenAI", providerModel: "gpt-6-astra", displayName: "Astra", supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"] };
const original: LLMInfo = { id: "openai/gpt-5", type: "llm", provider: "OpenAI", providerModel: "gpt-5", displayName: "GPT-5", supportedReasoningEfforts: ["minimal", "low", "medium", "high"] };

describe("model-specific reasoning preferences", () => {
  beforeEach(() => localStorage.clear());
  it("starts with model default, saves per model, and restores compatible choices", () => {
    const { result, rerender } = renderHook(({ model }) => useModelReasoningEffort(model), { initialProps: { model: astra } });
    expect(result.current.effort).toBeUndefined();
    act(() => result.current.setEffort("max"));
    expect(result.current.effort).toBe("max");
    rerender({ model: original });
    expect(result.current.effort).toBeUndefined();
    act(() => result.current.setEffort("max"));
    expect(result.current.effort).toBeUndefined();
    act(() => result.current.setEffort("minimal"));
    rerender({ model: astra });
    expect(result.current.effort).toBe("max");
    act(() => result.current.setEffort(""));
    expect(result.current.effort).toBeUndefined();
    expect(localStorage.getItem("gaia.reasoningEffort:openai/gpt-6-astra")).toBe("");
  });
  it("ignores stale incompatible preferences and models without capabilities", () => {
    localStorage.setItem("gaia.reasoningEffort:openai/gpt-6-astra", "none");
    const { result, rerender } = renderHook(({ model }: { model?: LLMInfo }) => useModelReasoningEffort(model), { initialProps: { model: astra } as { model?: LLMInfo } });
    expect(result.current.effort).toBeUndefined();
    rerender({ model: undefined });
    expect(result.current.allowed).toEqual([]);
  });
  it("preserves compatible conversation effort until model default is selected", () => {
    const { result } = renderHook(() => useModelReasoningEffort(astra, "high"));
    expect(result.current.effort).toBe("high");
    act(() => result.current.setEffort(""));
    expect(result.current.effort).toBeUndefined();
    const reloaded = renderHook(() => useModelReasoningEffort(astra, "high"));
    expect(reloaded.result.current.effort).toBeUndefined();
  });
});
