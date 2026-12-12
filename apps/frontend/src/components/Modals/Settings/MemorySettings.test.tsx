import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemorySettings from "./MemorySettings";

const {
  listMock,
  updateMock,
  deleteMock,
  clearMock,
  memoryServiceMock,
  conversationServiceMock,
  getRecallPreferenceMock,
  updateRecallPreferenceMock,
} = vi.hoisted(() => {
  const list = vi.fn();
  const update = vi.fn();
  const remove = vi.fn();
  const clear = vi.fn();
  const getRecallPreference = vi.fn();
  const updateRecallPreference = vi.fn();
  return {
    listMock: list,
    updateMock: update,
    deleteMock: remove,
    clearMock: clear,
    memoryServiceMock: {
      getChatDefault: vi.fn().mockResolvedValue({ fresh: false }),
      setChatDefault: vi.fn(),
      getLearning: vi.fn().mockResolvedValue({ enabled: false, available: true }),
      setLearning: vi.fn(),
      listLearned: vi.fn(),
      manageLearned: vi.fn(),
      organize: vi.fn(),
      forgetLearned: vi.fn(),
      list,
      update,
      delete: remove,
      clear,
    },
    conversationServiceMock: { getRecallPreference, updateRecallPreference },
    getRecallPreferenceMock: getRecallPreference,
    updateRecallPreferenceMock: updateRecallPreference,
  };
});

const projectFixture = { list: async () => [] };
vi.mock("../../../hooks/useServices", () => ({
  useServices: () => ({
    projectsService: projectFixture,
    memoryService: memoryServiceMock,
    conversationService: conversationServiceMock,
  }),
}));

vi.mock("../../../hooks/useTheme", () => ({
  useTheme: () => ({ theme: "light" }),
}));

const storedMemories = [
  {
    id: "memory-1",
    userId: "user-1",
    content: "Use PowerShell",
    createdAt: new Date("2026-07-13T14:00:00Z"),
    updatedAt: new Date("2026-07-14T15:00:00Z"),
  },
  {
    id: "memory-2",
    userId: "user-1",
    content: "Uses Windows",
    createdAt: new Date("2026-07-12T13:00:00Z"),
    updatedAt: new Date("2026-07-13T14:00:00Z"),
  },
];

async function openManager() {
  fireEvent.click(await screen.findByRole("button", { name: "Manage memories" }));
  return screen.findByRole("dialog", { name: "Saved memories" });
}

describe("MemorySettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMock.mockResolvedValue({ memories: storedMemories, total: 2 });
    getRecallPreferenceMock.mockResolvedValue({ enabled: true, available: true });
    updateRecallPreferenceMock.mockImplementation(async (enabled) => ({ enabled, available: true }));
  });

  it("explains an observation, completes its commitment and forgets it", async () => {
    const item = {
      id: "commitment",
      kind: "prospective",
      state: "open",
      quote: "Check backups tomorrow.",
      projectId: null,
      basis: "owner_statement",
      observedAt: 1000,
      conversationId: "source-chat",
      messageId: "current message",
      support: [
        {
          messageId: "step",
          conversationId: "prior-chat",
          role: "context",
          quote: "Backup rotation changed.",
        },
      ],
      actions: [],
    };
    memoryServiceMock.listLearned
      .mockResolvedValueOnce({ memories: [item] })
      .mockResolvedValue({ memories: [{ ...item, state: "completed" }] });
    render(<MemorySettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByText("Check backups tomorrow.")).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: /Open source message/ }).map((e) => e.getAttribute("href")),
    ).toEqual([
      "/conversations/source-chat?messageId=current%20message",
      "/conversations/prior-chat?messageId=step",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Mark completed" }));
    await waitFor(() =>
      expect(memoryServiceMock.manageLearned).toHaveBeenCalledWith("commitment", { state: "completed" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Mark completed" })).not.toBeInTheDocument(),
    );
    memoryServiceMock.listLearned.mockResolvedValueOnce({ memories: [] });
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    expect(memoryServiceMock.forgetLearned).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm forget" }));
    await waitFor(() => expect(screen.queryByText("Check backups tomorrow.")).not.toBeInTheDocument());
  });

  it("keeps learned memory review separate and cancels removal without a mutation", async () => {
    const entry = {
      id: "learned",
      kind: "semantic",
      state: "reported",
      quote: "Use dark mode.",
      projectId: null,
      observedAt: 1000,
      conversationId: "chat",
      actions: [],
    };
    memoryServiceMock.listLearned.mockResolvedValue({ memories: [entry] });
    render(<MemorySettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByRole("dialog", { name: "Learned memories" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Confirm forget" })).not.toBeInTheDocument();
    expect(screen.getByText(entry.quote)).toBeInTheDocument();
    expect(memoryServiceMock.forgetLearned).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await openManager()).toBeInTheDocument();
    expect(screen.queryByText(entry.quote)).not.toBeInTheDocument();
  });

  it("cancels the inline correction with Escape and returns focus to its button", async () => {
    memoryServiceMock.listLearned.mockResolvedValueOnce({
      memories: [
        {
          id: "entry",
          kind: "semantic",
          state: "reported",
          quote: "My study faces north.",
          observedAt: 1000,
          conversationId: "chat",
        },
      ],
    });
    render(<MemorySettings />);
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    const correct = await screen.findByRole("button", { name: "Correct" });
    fireEvent.click(correct);
    const editor = screen.getByRole("textbox", { name: "Corrected memory" });
    fireEvent.keyDown(editor, { key: "Escape", code: "Escape", keyCode: 27 });
    await waitFor(() => expect(editor).not.toBeInTheDocument());
    expect(correct).toHaveFocus();
    expect(memoryServiceMock.manageLearned).not.toHaveBeenCalled();
  });

  it("keeps a verified procedure intact when the correction has not changed", async () => {
    memoryServiceMock.listLearned.mockResolvedValueOnce({
      memories: [
        {
          id: "procedure",
          kind: "procedural",
          state: "verified",
          quote: "Check the mount.",
          verification: "The telescope tracked correctly.",
          observedAt: 1000,
          conversationId: "chat",
        },
      ],
    });
    render(<MemorySettings />);
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    fireEvent.click(await screen.findByRole("button", { name: "Correct" }));
    const editor = screen.getByRole("textbox", { name: "Corrected memory" });
    const save = screen.getByRole("button", { name: "Save correction" });
    expect(screen.getByText(/will need verification again/)).toBeVisible();
    expect(save).toBeDisabled();
    fireEvent.change(editor, { target: { value: " Check the mount. " } });
    expect(save).toBeDisabled();
    fireEvent.change(editor, { target: { value: "Check the tripod." } });
    expect(save).toBeEnabled();
    expect(memoryServiceMock.manageLearned).not.toHaveBeenCalled();
  });

  it("can close a slow review without reopening it on top of the saved manager", async () => {
    let finish!: (page: { memories: never[] }) => void;
    memoryServiceMock.listLearned.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<MemorySettings />);
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByText("Loading learned memories...")).toBeVisible();
    fireEvent.click(screen.getByText("Close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const manager = await openManager();
    await act(async () => finish({ memories: [] }));
    expect(screen.getAllByRole("dialog")).toEqual([manager]);
    expect(screen.queryByText("No learned memories yet.")).not.toBeInTheDocument();
  });

  it("allows retrying a failed review without showing an empty journal", async () => {
    memoryServiceMock.listLearned
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ memories: [] });
    render(<MemorySettings />);
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByText("Learned memories could not be loaded.")).toBeVisible();
    expect(screen.queryByText("No learned memories yet.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No learned memories yet.")).toBeVisible();
  });

  it("loads older learned records using the returned cursor", async () => {
    const row = {
      id: "new",
      kind: "semantic",
      state: "reported",
      quote: "Recent observation",
      projectId: null,
      basis: "owner_statement",
      observedAt: 1000,
      conversationId: "c",
      actions: [],
    };
    memoryServiceMock.listLearned
      .mockResolvedValueOnce({ memories: [row], nextCursor: "next" })
      .mockResolvedValueOnce({ memories: [{ ...row, id: "old", quote: "Older observation" }] });
    render(<MemorySettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Review learned memories" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load older learned memories" }));
    expect(await screen.findByText("Older observation")).toBeInTheDocument();
    expect(screen.getByText("Recent observation")).toBeInTheDocument();
    expect(memoryServiceMock.listLearned).toHaveBeenCalledWith("next");
    fireEvent.click(screen.getAllByRole("button", { name: "Pin" })[1]);
    await screen.findByRole("button", { name: "Unpin" });
    expect(memoryServiceMock.manageLearned).toHaveBeenCalledWith("old", { pinned: true });
    expect(screen.getByText("Older observation")).toBeVisible();
    expect(memoryServiceMock.listLearned).toHaveBeenCalledTimes(2);
  });

  it("loads and updates the conversation recall preference", async () => {
    render(<MemorySettings />);

    const toggle = await screen.findByRole("checkbox", { name: "Reference conversation history" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    await waitFor(() => expect(updateRecallPreferenceMock).toHaveBeenCalledWith(false));
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(screen.getByText(/Turn on Reference conversation history/)).toBeInTheDocument();
    getRecallPreferenceMock.mockResolvedValueOnce({ enabled: false, available: true });
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    expect(memoryServiceMock.listLearned).not.toHaveBeenCalled();
    expect(await screen.findByText(/Learned memories are hidden/)).toBeInTheDocument();
    expect(screen.queryByText("No learned memories yet.")).not.toBeInTheDocument();
  });

  it("rechecks empty results when another device pauses or resumes history", async () => {
    render(<MemorySettings />);
    await waitFor(() => expect(screen.getByLabelText("Reference conversation history")).toBeChecked());
    getRecallPreferenceMock.mockResolvedValueOnce({ enabled: false, available: true });
    memoryServiceMock.listLearned.mockResolvedValueOnce({ memories: [] });
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByText(/Learned memories are hidden/)).toBeVisible();
    fireEvent.click(screen.getByText("Close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    getRecallPreferenceMock.mockResolvedValueOnce({ enabled: true, available: true });
    memoryServiceMock.listLearned.mockResolvedValueOnce({
      memories: [
        {
          id: "restored",
          kind: "semantic",
          state: "reported",
          quote: "History is back.",
          observedAt: 1000,
          conversationId: "source",
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByText("History is back.")).toBeVisible();
  });

  it("explains a paused learning preference without silently changing it", async () => {
    memoryServiceMock.getLearning.mockResolvedValueOnce({ enabled: true, available: true });
    getRecallPreferenceMock.mockResolvedValueOnce({ enabled: false, available: true });
    render(<MemorySettings />);
    expect(await screen.findByText(/Learning is paused until/)).toBeVisible();
    expect(screen.getByLabelText("Learn from future conversations")).toBeChecked();
    expect(screen.queryByRole("button", { name: "Organize now" })).not.toBeInTheDocument();
    expect(memoryServiceMock.setLearning).not.toHaveBeenCalled();
  });

  it("distinguishes an observed choice from a stated preference and an earlier version", async () => {
    const item = {
      kind: "user_model",
      state: "observed",
      quote: "You chose dark mode.",
      observedAt: 1000,
      conversationId: "source",
    };
    memoryServiceMock.listLearned.mockResolvedValueOnce({
      memories: [
        { ...item, id: "last" },
        { ...item, id: "first", state: "stated", quote: "You prefer light mode.", supersededAt: 2000 },
      ],
    });
    render(<MemorySettings />);
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    expect(await screen.findByText("Observed choice")).toBeVisible();
    expect(screen.getByText("Preference")).toBeVisible();
    expect(screen.getByText("Earlier version")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Correct" })).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Forget" })[1]);
    expect(screen.getByText(/current version and earlier versions/)).toBeVisible();
    expect(screen.getByText(/same evidence may also be removed/)).toBeVisible();
    expect(memoryServiceMock.forgetLearned).not.toHaveBeenCalled();
  });

  it("replaces an old organize receipt when learning becomes unavailable", async () => {
    memoryServiceMock.getLearning.mockResolvedValueOnce({ enabled: true, available: true });
    memoryServiceMock.organize.mockResolvedValueOnce({ queued: 2 }).mockRejectedValueOnce({ status: 409 });
    render(<MemorySettings />);
    const organize = await screen.findByRole("button", { name: "Organize now" });
    fireEvent.click(organize);
    expect(await screen.findByText(/2 pending memories/)).toBeVisible();
    fireEvent.click(organize);
    expect(await screen.findByText(/Organizing requires background learning/)).toBeVisible();
    expect(screen.queryByText(/2 pending memories/)).not.toBeInTheDocument();
  });

  it("discards the previous search cursor when a new query fails", async () => {
    listMock.mockResolvedValue({ memories: [storedMemories[0]], total: 2, nextCursor: "previous" });
    render(<MemorySettings />);
    await openManager();
    expect(await screen.findByRole("button", { name: "Load more" })).toBeEnabled();
    const search = screen.getByRole("searchbox");
    expect(search).toHaveAttribute("maxlength", "512");
    listMock.mockRejectedValueOnce(new Error("offline"));
    fireEvent.change(search, { target: { value: "windows" } });
    await screen.findByText("Memories could not be loaded. Try again.");
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(screen.queryByText("Use PowerShell")).not.toBeInTheDocument();
    listMock.mockResolvedValueOnce({ memories: [storedMemories[1]], total: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Uses Windows")).toBeVisible();
    expect(listMock).toHaveBeenLastCalledWith({ query: "windows", limit: 50, cursor: undefined });
  });

  it("makes the full scope of clear explicit while searching and lets you reset an empty search", async () => {
    listMock.mockImplementation(async ({ query }) =>
      query ? { memories: [], total: 0 } : { memories: storedMemories, total: 2 },
    );
    render(<MemorySettings />);
    await openManager();
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "nothing" } });
    await screen.findByText("0 of 2 memories");
    fireEvent.click(screen.getByRole("button", { name: "Clear all memories" }));
    expect(screen.getByText(/outside your search results/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear search" }));
    expect(await screen.findByText("Use PowerShell")).toBeVisible();
    expect(search).toHaveValue("");
    expect(clearMock).not.toHaveBeenCalled();
  });

  it("loads only a summary until the bounded manager opens", async () => {
    render(<MemorySettings />);

    expect(await screen.findByText("2 memories")).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith({ limit: 1 });
    expect(screen.queryByRole("searchbox", { name: "Search memories" })).not.toBeInTheDocument();
    expect(screen.queryByText("Use PowerShell")).not.toBeInTheDocument();

    await openManager();

    expect(await screen.findByText("Use PowerShell")).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith({ query: undefined, limit: 50, cursor: undefined });
    expect(document.querySelector(".memory-manager-backdrop")).toBeInTheDocument();
    expect(screen.getAllByText(/^Updated:/)).toHaveLength(2);
    expect(screen.getAllByText(/^Created:/)).toHaveLength(2);
  });

  it("does not let a late summary overwrite a newer full-list count", async () => {
    let resolveSummary!: (page: { memories: typeof storedMemories; total: number }) => void;
    const summary = new Promise<{ memories: typeof storedMemories; total: number }>((resolve) => {
      resolveSummary = resolve;
    });
    listMock.mockImplementation(({ limit }: { limit?: number }) =>
      limit === 1 ? summary : Promise.resolve({ memories: storedMemories, total: 2 }),
    );
    render(<MemorySettings />);

    fireEvent.click(screen.getByRole("button", { name: "Manage memories" }));
    await waitFor(() =>
      expect(listMock).toHaveBeenCalledWith({ query: undefined, limit: 50, cursor: undefined }),
    );
    expect(await screen.findByText("Use PowerShell")).toBeInTheDocument();
    expect(screen.getAllByText("2 memories").length).toBeGreaterThan(0);

    await act(async () => {
      resolveSummary({ memories: [storedMemories[0]], total: 1 });
      await summary;
    });
    expect(screen.queryByText("1 memory")).not.toBeInTheDocument();
    expect(screen.getAllByText("2 memories").length).toBeGreaterThan(0);
  });

  it("keeps duplicate conflicts inside the edit dialog", async () => {
    updateMock.mockRejectedValue({ status: 409 });
    render(<MemorySettings />);
    await openManager();

    expect(await screen.findByText("Use PowerShell")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit memory" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Memory content" }), {
      target: { value: "Uses Windows" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/identical memory already exists/i)).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit memory" })).toBeInTheDocument();
    expect(updateMock).toHaveBeenCalledWith("memory-1", "Uses Windows");
  });

  it("moves an edited memory to the newest-first position", async () => {
    updateMock.mockResolvedValue({
      ...storedMemories[1],
      content: "Uses Windows 11",
      updatedAt: new Date("2026-07-14T16:00:00Z"),
    });
    render(<MemorySettings />);
    await openManager();

    expect(await screen.findByText("Use PowerShell")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit memory" })[1]);
    fireEvent.change(screen.getByRole("textbox", { name: "Memory content" }), {
      target: { value: "Uses Windows 11" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledOnce());
    const cards = document.querySelectorAll(".memory-settings__item");
    expect(cards[0]).toHaveTextContent("Uses Windows 11");
    expect(cards[1]).toHaveTextContent("Use PowerShell");
  });

  it("keeps an idempotent edit in its canonical timestamp order", async () => {
    updateMock.mockResolvedValue(storedMemories[1]);
    render(<MemorySettings />);
    await openManager();

    expect(await screen.findByText("Use PowerShell")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit memory" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledOnce());
    const cards = document.querySelectorAll(".memory-settings__item");
    expect(cards[0]).toHaveTextContent("Use PowerShell");
    expect(cards[1]).toHaveTextContent("Uses Windows");
  });

  it("locks manager controls until an edit mutation settles", async () => {
    let resolveUpdate!: (memory: (typeof storedMemories)[number]) => void;
    updateMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    render(<MemorySettings />);
    await openManager();

    expect(await screen.findByText("Use PowerShell")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit memory" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Memory content" }), {
      target: { value: "Use PowerShell 7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledOnce());
    expect(screen.getByRole("textbox", { name: "Memory content" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("searchbox", { name: "Search memories" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Refresh memories" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();

    resolveUpdate({ ...storedMemories[0], content: "Use PowerShell 7" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit memory" })).not.toBeInTheDocument(),
    );
  });

  it("loads the next cursor page without replacing the current page", async () => {
    listMock.mockImplementation(({ cursor, limit }: { cursor?: string; limit?: number }) => {
      if (limit === 1) return Promise.resolve({ memories: [storedMemories[0]], total: 2 });
      return Promise.resolve(
        cursor
          ? {
              memories: [
                {
                  id: "memory-2",
                  userId: "user-1",
                  content: "Second",
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              ],
              total: 2,
            }
          : {
              memories: [
                {
                  id: "memory-1",
                  userId: "user-1",
                  content: "First",
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              ],
              total: 2,
              nextCursor: "cursor-2",
            },
      );
    });
    render(<MemorySettings />);
    await openManager();

    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Second")).toBeInTheDocument();
    expect(screen.getByText("First")).toBeInTheDocument();
    expect(listMock).toHaveBeenLastCalledWith({ query: undefined, limit: 50, cursor: "cursor-2" });
  });

  it("shows the same scope in learned review and removes stale entries after clearing", async () => {
    clearMock.mockResolvedValue({ deletedCount: 3 });
    memoryServiceMock.listLearned.mockResolvedValueOnce({
      memories: [
        {
          id: "fact",
          kind: "semantic",
          state: "reported",
          quote: "Meeting in Oslo",
          observedAt: 1000,
          conversationId: "chat",
        },
      ],
    });
    render(<MemorySettings />);
    fireEvent.click(screen.getByRole("button", { name: "Review learned memories" }));
    await screen.findByText("Meeting in Oslo");
    fireEvent.click(screen.getByRole("button", { name: "Clear all memories" }));
    expect(
      screen.getByText(/all saved and learned memories from Personal and every project/),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await screen.findByText("Saved and learned memories cleared.");
    expect(screen.queryByText("Meeting in Oslo")).not.toBeInTheDocument();
    expect(screen.getByText("0 memories")).toBeInTheDocument();
  });

  it("allows clearing learned memories when no saved memories remain", async () => {
    listMock.mockResolvedValue({ memories: [], total: 0 });
    clearMock.mockResolvedValue({ deletedCount: 1 });
    render(<MemorySettings />);
    await openManager();
    await screen.findByText("No saved memories yet.");
    fireEvent.click(screen.getByRole("button", { name: "Clear all memories" }));
    expect(screen.queryByText(/Saved memories: 0/)).not.toBeInTheDocument();
    expect(screen.getByText(/learned memories hidden while conversation history is off/)).toBeVisible();
    expect(screen.getByText(/all saved and learned memories/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await screen.findByText("Saved and learned memories cleared.");
    expect(clearMock).toHaveBeenCalledOnce();
  });

  it("confirms and clears the complete account memory count", async () => {
    clearMock.mockResolvedValue({ deletedCount: 2 });
    render(<MemorySettings />);
    await openManager();

    fireEvent.click(await screen.findByRole("button", { name: "Clear all memories" }));
    expect(
      screen.getByText(/all saved and learned memories from Personal and every project/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

    await waitFor(() => expect(clearMock).toHaveBeenCalledOnce());
    expect(await screen.findByText("Saved and learned memories cleared.")).toBeInTheDocument();
    expect(screen.getAllByText("0 memories").length).toBeGreaterThan(0);
  });

  it("lists and clears only the selected project's memories without changing the global recall preference", async () => {
    clearMock.mockResolvedValue({ deletedCount: 2 });
    render(<MemorySettings projectId="private-project" />);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith({ limit: 1, projectId: "private-project" }));
    expect(getRecallPreferenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Manage memories" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear all memories" }));
    expect(screen.getByText(/Memories outside this project are kept/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(clearMock).toHaveBeenCalledWith("private-project"));
  });

  it("clears a stale list error after a successful account clear", async () => {
    listMock.mockImplementation(({ limit }: { limit?: number }) =>
      limit === 1
        ? Promise.resolve({ memories: [storedMemories[0]], total: 2 })
        : Promise.reject(new Error("load failed")),
    );
    clearMock.mockResolvedValue({ deletedCount: 2 });
    render(<MemorySettings />);
    await openManager();

    expect(await screen.findByText("Memories could not be loaded. Try again.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all memories" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));

    await waitFor(() => expect(clearMock).toHaveBeenCalledOnce());
    expect(screen.queryByText("Memories could not be loaded. Try again.")).not.toBeInTheDocument();
    expect(await screen.findByText("Saved and learned memories cleared.")).toBeInTheDocument();
  });

  it("shows delete failures inside the active confirmation dialog", async () => {
    deleteMock.mockRejectedValue(new Error("request failed"));
    render(<MemorySettings />);
    await openManager();

    fireEvent.click((await screen.findAllByRole("button", { name: "Delete memory" }))[0]);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("The memory could not be deleted. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Delete memory?" })).toBeInTheDocument();
  });

  it("ignores an in-flight next page after a memory mutation", async () => {
    let resolveNextPage!: (page: { memories: typeof storedMemories; total: number }) => void;
    const nextPage = new Promise<{ memories: typeof storedMemories; total: number }>((resolve) => {
      resolveNextPage = resolve;
    });
    listMock.mockImplementation(({ cursor, limit }: { cursor?: string; limit?: number }) => {
      if (limit === 1) return Promise.resolve({ memories: [storedMemories[0]], total: 1 });
      if (cursor) return nextPage;
      return Promise.resolve({ memories: [storedMemories[0]], total: 1, nextCursor: "stale-page" });
    });
    deleteMock.mockResolvedValue(undefined);
    render(<MemorySettings />);
    await openManager();

    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete memory" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith("memory-1"));

    resolveNextPage({ memories: storedMemories, total: 1 });
    await waitFor(() => expect(screen.queryByText("Use PowerShell")).not.toBeInTheDocument());
  });
});
