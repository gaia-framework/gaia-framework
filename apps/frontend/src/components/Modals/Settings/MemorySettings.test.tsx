import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemorySettings from "./MemorySettings";

const { listMock, updateMock, deleteMock, clearMock, memoryServiceMock, conversationServiceMock, getRecallPreferenceMock, updateRecallPreferenceMock } = vi.hoisted(() => {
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
    memoryServiceMock: { getChatDefault: vi.fn().mockResolvedValue({fresh:false}), setChatDefault: vi.fn(), getLearning: vi.fn().mockResolvedValue({ enabled: false, available: true }), setLearning: vi.fn(), listLearned: vi.fn(), manageLearned:vi.fn(), organize:vi.fn(), forgetLearned: vi.fn(), list, update, delete: remove, clear },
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
  return screen.findByRole("dialog", { name: "Manage memories" });
}

describe("MemorySettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMock.mockResolvedValue({ memories: storedMemories, total: 2 });
    getRecallPreferenceMock.mockResolvedValue({ enabled: true, available: true });
    updateRecallPreferenceMock.mockImplementation(async enabled => ({ enabled, available: true }));
  });

  it("explains an observation, completes its commitment and forgets it", async () => {
    const item={id:'commitment',kind:'prospective',state:'open',quote:'Check backups tomorrow.',projectId:null,basis:'owner_statement',
      observedAt:1000,conversationId:'source-chat',support:[{messageId:'step',conversationId:'prior-chat',role:'context',quote:'Backup rotation changed.'}],actions:[]};
    memoryServiceMock.listLearned.mockResolvedValueOnce({memories:[item]}).mockResolvedValue({memories:[{...item,state:'completed'}]});
    render(<MemorySettings />);
    fireEvent.click(await screen.findByRole('button',{name:'Review learned memories'}));
    expect(await screen.findByText('Check backups tomorrow.')).toBeInTheDocument();
    expect(screen.getAllByRole('link',{name:'Source conversation'}).map(e=>e.getAttribute('href'))).toEqual(['/conversations/source-chat','/conversations/prior-chat']);
    fireEvent.click(screen.getByRole('button',{name:'Mark completed'}));
    await waitFor(()=>expect(memoryServiceMock.manageLearned).toHaveBeenCalledWith('commitment',{state:'completed'}));
    await waitFor(()=>expect(screen.queryByRole('button',{name:'Mark completed'})).not.toBeInTheDocument());
    memoryServiceMock.listLearned.mockResolvedValueOnce({memories:[]});
    fireEvent.click(screen.getByRole('button',{name:'Forget'}));
    await waitFor(()=>expect(screen.queryByText('Check backups tomorrow.')).not.toBeInTheDocument());
  });

  it("loads older learned records using the returned cursor",async()=>{
    const row={id:'new',kind:'semantic',state:'reported',quote:'Recent observation',projectId:null,basis:'owner_statement',observedAt:1000,conversationId:'c',actions:[]};
    memoryServiceMock.listLearned.mockResolvedValueOnce({memories:[row],nextCursor:'next'}).mockResolvedValueOnce({memories:[{...row,id:'old',quote:'Older observation'}]});
    render(<MemorySettings/>);
    fireEvent.click(await screen.findByRole('button',{name:'Review learned memories'}));
    fireEvent.click(await screen.findByRole('button',{name:'Load older learned memories'}));
    expect(await screen.findByText('Older observation')).toBeInTheDocument();
    expect(screen.getByText('Recent observation')).toBeInTheDocument();
    expect(memoryServiceMock.listLearned).toHaveBeenCalledWith('next');
  });

  it("loads and updates the conversation recall preference", async () => {
    render(<MemorySettings />);

    const toggle = await screen.findByRole("checkbox", { name: "Reference conversation history" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    await waitFor(() => expect(updateRecallPreferenceMock).toHaveBeenCalledWith(false));
    await waitFor(() => expect(toggle).not.toBeChecked());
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
    const summary = new Promise<{ memories: typeof storedMemories; total: number }>(resolve => {
      resolveSummary = resolve;
    });
    listMock.mockImplementation(({ limit }: { limit?: number }) => limit === 1
      ? summary
      : Promise.resolve({ memories: storedMemories, total: 2 }));
    render(<MemorySettings />);

    fireEvent.click(screen.getByRole("button", { name: "Manage memories" }));
    await waitFor(() => expect(listMock).toHaveBeenCalledWith({ query: undefined, limit: 50, cursor: undefined }));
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
    let resolveUpdate!: (memory: typeof storedMemories[number]) => void;
    updateMock.mockImplementation(() => new Promise(resolve => {
      resolveUpdate = resolve;
    }));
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
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit memory" })).not.toBeInTheDocument());
  });

  it("loads the next cursor page without replacing the current page", async () => {
    listMock.mockImplementation(({ cursor, limit }: { cursor?: string; limit?: number }) => {
      if (limit === 1) return Promise.resolve({ memories: [storedMemories[0]], total: 2 });
      return Promise.resolve(cursor ? {
        memories: [{ id: "memory-2", userId: "user-1", content: "Second", createdAt: new Date(), updatedAt: new Date() }],
        total: 2,
      } : {
        memories: [{ id: "memory-1", userId: "user-1", content: "First", createdAt: new Date(), updatedAt: new Date() }],
        total: 2,
        nextCursor: "cursor-2",
      });
    });
    render(<MemorySettings />);
    await openManager();

    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Second")).toBeInTheDocument();
    expect(screen.getByText("First")).toBeInTheDocument();
    expect(listMock).toHaveBeenLastCalledWith({ query: undefined, limit: 50, cursor: "cursor-2" });
  });

  it("confirms and clears the complete account memory count", async () => {
    clearMock.mockResolvedValue({ deletedCount: 2 });
    render(<MemorySettings />);
    await openManager();

    fireEvent.click(await screen.findByRole("button", { name: "Clear all" }));
    expect(screen.getByText("This permanently deletes all 2 memories stored for your account, including project memories.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all" }).at(-1)!);

    await waitFor(() => expect(clearMock).toHaveBeenCalledOnce());
    expect(await screen.findByText("GAIA has not stored any memories yet.")).toBeInTheDocument();
    expect(screen.getAllByText("0 memories").length).toBeGreaterThan(0);
  });

  it("lists and clears only the selected project's memories without changing the global recall preference", async () => {
    clearMock.mockResolvedValue({ deletedCount: 2 });
    render(<MemorySettings projectId="private-project" />);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith({ limit: 1, projectId: 'private-project' }));
    expect(getRecallPreferenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Manage memories' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear all' }));
    expect(screen.getByText(/Memories outside this project are kept/)).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' }).at(-1)!);
    await waitFor(() => expect(clearMock).toHaveBeenCalledWith('private-project'));
  });

  it("clears a stale list error after a successful account clear", async () => {
    listMock.mockImplementation(({ limit }: { limit?: number }) => limit === 1
      ? Promise.resolve({ memories: [storedMemories[0]], total: 2 })
      : Promise.reject(new Error("load failed")));
    clearMock.mockResolvedValue({ deletedCount: 2 });
    render(<MemorySettings />);
    await openManager();

    expect(await screen.findByText("Memories could not be loaded. Try again.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all" }).at(-1)!);

    await waitFor(() => expect(clearMock).toHaveBeenCalledOnce());
    expect(screen.queryByText("Memories could not be loaded. Try again.")).not.toBeInTheDocument();
    expect(await screen.findByText("GAIA has not stored any memories yet.")).toBeInTheDocument();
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
    const nextPage = new Promise<{ memories: typeof storedMemories; total: number }>(resolve => {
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
