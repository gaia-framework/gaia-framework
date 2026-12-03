import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import TestVoiceModal from "./TestVoiceModal";

const state = vi.hoisted(() => ({
  synthesize: vi.fn(),
  voice: {
    currentVoice: { name: "Kore", platform: "google" },
    selectedSpeechModel: "google/gemini-3.8-flash-lite-tts" as string | undefined,
    speechModels: [{ id: "google/gemini-3.8-flash-lite-tts", supportsInstructions: true }],
  },
}));
vi.mock("../../hooks/useVoices", () => ({ default: () => state.voice }));
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ theme: "dark" }) }));
vi.mock("../../hooks/useServices", () => ({
  useServices: () => ({ speechService: { synthesize: state.synthesize } }),
}));

describe("complete-file voice testing", () => {
  beforeEach(() => {
    state.synthesize.mockReset();
    state.voice.selectedSpeechModel = "google/gemini-3.8-flash-lite-tts";
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:fixture"),
        revokeObjectURL: vi.fn(),
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  function start() {
    fireEvent.change(screen.getByLabelText("Text to speak"), { target: { value: "  Hello!  " } });
    fireEvent.change(screen.getByLabelText("Delivery instructions (optional)"), {
      target: { value: "Warm" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Test Voice" }));
  }
  it("preserves transcript, model and WAV download metadata; revokes the URL on close", async () => {
    state.synthesize.mockResolvedValue(new Blob(["fixture"], { type: "audio/wav" }));
    const view = render(<TestVoiceModal show onHide={() => undefined} />);
    start();
    await screen.findByRole("link", { name: "Download audio" });
    expect(state.synthesize).toHaveBeenCalledWith(
      "  Hello!  ",
      "Kore",
      "google",
      "Warm",
      "google/gemini-3.8-flash-lite-tts",
      expect.any(AbortSignal),
    );
    expect(screen.getByRole("link", { name: "Download audio" })).toHaveAttribute(
      "download",
      "speech.wav",
    );
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:fixture");
  });
  it("cancels abandoned requests and ignores their late output", async () => {
    let finish!: (blob: Blob) => void;
    state.synthesize.mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          finish = resolve;
        }),
    );
    render(<TestVoiceModal show onHide={() => undefined} />);
    start();
    expect(screen.getByRole("status")).toHaveTextContent("Generating speech");
    const signal = state.synthesize.mock.calls[0][5] as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    expect(signal.aborted).toBe(true);
    await act(async () => finish(new Blob(["late"], { type: "audio/wav" })));
    expect(screen.queryByRole("link", { name: "Download audio" })).not.toBeInTheDocument();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
  it("keeps the generated transcript paired with audio when the next draft is edited", async () => {
    state.synthesize.mockResolvedValue(new Blob(["fixture"], { type: "audio/wav" }));
    render(<TestVoiceModal show onHide={() => undefined} />);
    start();
    await screen.findByRole("link", { name: "Download audio" });
    fireEvent.change(screen.getByLabelText("Text to speak"), { target: { value: "A different draft" } });
    const audio = screen.getByLabelText("Generated speech");
    expect(audio).toHaveAttribute("src", "blob:fixture");
    expect(audio).toHaveAccessibleDescription("Spoken text: Hello!");
    expect(screen.getByLabelText("Text to speak")).toHaveValue("A different draft");
    expect(state.synthesize).toHaveBeenCalledTimes(1);
  });
  it("omits model for provider default and shows a safe actionable failure", async () => {
    state.voice.selectedSpeechModel = undefined;
    state.synthesize.mockRejectedValue(new Error("private provider response"));
    render(<TestVoiceModal show onHide={() => undefined} />);
    start();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Check the selected provider and model"),
    );
    expect(state.synthesize.mock.calls[0][4]).toBeUndefined();
    expect(screen.queryByText("private provider response")).not.toBeInTheDocument();
  });
});
