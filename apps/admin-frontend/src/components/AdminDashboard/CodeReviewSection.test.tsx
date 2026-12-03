import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CodeReviewSection from "./CodeReviewSection";

const {
  listInstallationsMock,
  listAccessibleRepositoriesMock,
  listRepositoriesMock,
  listReviewsMock,
  saveRepositoryMock,
  reconcileInstallationsMock,
  rerunMock,
  cancelMock,
  toastSuccessMock,
  codeReviewServiceMock,
} = vi.hoisted(() => ({
  listInstallationsMock: vi.fn(),
  listAccessibleRepositoriesMock: vi.fn(),
  listRepositoriesMock: vi.fn(),
  listReviewsMock: vi.fn(),
  saveRepositoryMock: vi.fn(),
  reconcileInstallationsMock: vi.fn(),
  rerunMock: vi.fn(),
  cancelMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  codeReviewServiceMock: {} as Record<string, unknown>,
}));

Object.assign(codeReviewServiceMock, {
  listInstallations: listInstallationsMock,
  listAccessibleRepositories: listAccessibleRepositoriesMock,
  listRepositories: listRepositoriesMock,
  listReviews: listReviewsMock,
  saveRepository: saveRepositoryMock,
  reconcileInstallations: reconcileInstallationsMock,
  rerun: rerunMock,
  cancel: cancelMock,
});

vi.mock("../../hooks/useServices", () => ({
  useServices: () => ({ codeReviewService: codeReviewServiceMock }),
}));

vi.mock("react-toastify", () => ({
  toast: { success: toastSuccessMock, error: vi.fn(), info: vi.fn() },
}));

vi.mock("@mui/material", () => ({
  Alert: ({ children, action }: any) => <div>{children}{action}</div>,
  Box: ({ children }: any) => <div>{children}</div>,
  Button: ({ "aria-label": ariaLabel, children, disabled, onClick }: any) => (
    <button aria-label={ariaLabel} disabled={disabled} onClick={onClick}>{children}</button>
  ),
  Chip: ({ label }: any) => <span>{label}</span>,
  CircularProgress: () => <span>Loading</span>,
  Divider: () => <hr />,
  FormControl: ({ children }: any) => <div>{children}</div>,
  InputLabel: ({ children }: any) => <span>{children}</span>,
  MenuItem: ({ children, value, disabled }: any) => <option value={value} disabled={disabled}>{children}</option>,
  Select: ({ children, disabled, label, onChange, value }: any) => (
    <select aria-label={label} disabled={disabled} onChange={onChange} value={value}>{children}</select>
  ),
  Stack: ({ children }: any) => <div>{children}</div>,
  Switch: ({ checked, onChange, slotProps }: any) => (
    <input
      aria-label={slotProps?.input?.["aria-label"] ?? "Enabled"}
      checked={checked}
      onChange={onChange}
      type="checkbox"
    />
  ),
  Table: ({ children }: any) => <table>{children}</table>,
  TableBody: ({ children }: any) => <tbody>{children}</tbody>,
  TableCell: ({ children }: any) => <td>{children}</td>,
  TableContainer: ({ children }: any) => <div>{children}</div>,
  TableHead: ({ children }: any) => <thead>{children}</thead>,
  TableRow: ({ children }: any) => <tr>{children}</tr>,
  TextField: ({ label, onChange, value }: any) => <input aria-label={label} onChange={onChange} value={value} />,
  Tooltip: ({ children }: any) => <>{children}</>,
  Typography: ({ children }: any) => <p>{children}</p>,
}));

vi.mock("@mui/icons-material/CancelOutlined", () => ({ default: () => null }));
vi.mock("@mui/icons-material/Refresh", () => ({ default: () => null }));
vi.mock("@mui/icons-material/Replay", () => ({ default: () => null }));
vi.mock("@mui/icons-material/Save", () => ({ default: () => null }));

describe("CodeReviewSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listInstallationsMock.mockResolvedValue([
      installation("installation-a", "account-a"),
      installation("installation-b", "account-b"),
      installation("installation-c", "account-c"),
    ]);
    listRepositoriesMock.mockResolvedValue([]);
    listReviewsMock.mockResolvedValue([]);
    listAccessibleRepositoriesMock.mockResolvedValue([]);
    saveRepositoryMock.mockResolvedValue(undefined);
    reconcileInstallationsMock.mockResolvedValue({ activeCount: 1 });
    rerunMock.mockResolvedValue(undefined);
    cancelMock.mockResolvedValue(undefined);
  });

  it("keeps empty-installation guidance when only review history fails", async () => {
    listInstallationsMock.mockResolvedValue([]);
    listReviewsMock.mockRejectedValueOnce(new Error("Review history unavailable"));
    render(<CodeReviewSection users={[]} />);
    expect(await screen.findByText(/No GitHub App installations are available/)).toBeInTheDocument();
    expect(screen.getByLabelText("Installation")).toBeDisabled();
    expect(screen.queryByText("No reviews yet")).not.toBeInTheDocument();
  });

  it.each(["installations", "repositories"])("retains review history when %s configuration fails", async source => {
    const failedRequest = source === "installations" ? listInstallationsMock : listRepositoriesMock;
    failedRequest.mockRejectedValueOnce(new Error("Configuration request failed"));
    listReviewsMock.mockResolvedValueOnce([{
      id: "review-1", repositoryId: "history-repository", pullRequestNumber: 42,
      status: "completed", coverageStatus: "complete", updatedAt: "2026-10-14T00:00:00.000Z",
    }]);
    render(<CodeReviewSection users={[]} />);
    expect(await screen.findByText("Configuration request failed")).toBeInTheDocument();
    expect(screen.getByText("history-repository")).toBeInTheDocument();
    expect(screen.queryByText("No reviews yet")).not.toBeInTheDocument();
    expect(screen.queryByText("Review history unavailable")).not.toBeInTheDocument();
  });

  it("disables installation selection when only inactive rows remain", async () => {
    listInstallationsMock.mockResolvedValue([
      { ...installation("suspended", "suspended-account"), status: "suspended" },
      { ...installation("deleted", "deleted-account"), status: "deleted" },
    ]);
    render(<CodeReviewSection users={[]} />);
    expect(await screen.findByText(/No active GitHub App installations are available/)).toBeInTheDocument();
    expect(screen.getByLabelText("Installation")).toBeDisabled();
    expect(screen.getByLabelText("Repository")).toBeDisabled();
    expect(screen.getByRole("option", { name: "suspended-account (suspended)" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "deleted-account (deleted)" })).toBeDisabled();
    expect(listAccessibleRepositoriesMock).not.toHaveBeenCalled();
  });

  it("keeps inactive options disabled alongside an active installation", async () => {
    listInstallationsMock.mockResolvedValue([
      { ...installation("suspended", "suspended-account"), status: "suspended" },
      installation("active", "active-account"),
    ]);
    render(<CodeReviewSection users={[]} />);
    await screen.findByText("Code Review");
    expect(screen.getByLabelText("Installation")).toHaveValue("active");
    expect(screen.getByRole("option", { name: "suspended-account (suspended)" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "active-account (active)" })).not.toBeDisabled();
    expect(listAccessibleRepositoriesMock).toHaveBeenCalledExactlyOnceWith("active");
  });

  it("distinguishes failed repository loading from an empty result and retries it", async () => {
    listAccessibleRepositoriesMock.mockRejectedValueOnce(new Error("Repository request failed"));
    render(<CodeReviewSection users={[]} />);
    expect(await screen.findByText("Repository request failed")).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "No repositories available for this installation" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Repository")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry repositories" }));
    expect(await screen.findByRole("option", { name: "No repositories available for this installation" })).toBeInTheDocument();
    expect(listInstallationsMock).toHaveBeenCalledOnce();
  });

  it("ignores an older accessible-repository response after the installation changes", async () => {
    const installationB = deferred<readonly unknown[]>();
    const installationC = deferred<readonly unknown[]>();
    listAccessibleRepositoriesMock.mockImplementation((installationId: string) => {
      if (installationId === "installation-b") return installationB.promise;
      if (installationId === "installation-c") return installationC.promise;
      return Promise.resolve([]);
    });

    render(<CodeReviewSection users={[]} />);
    await screen.findByText("Code Review");

    selectOption("Installation", "installation-b");
    selectOption("Installation", "installation-c");
    await act(async () => {
      installationC.resolve([repository("repository-c", "repo-c")]);
      await installationC.promise;
    });
    await screen.findByRole("option", { name: "owner/repo-c" });
    await act(async () => {
      installationB.resolve([repository("repository-b", "repo-b")]);
      await installationB.promise;
    });
    expect(screen.getByRole("option", { name: "owner/repo-c" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "owner/repo-b" })).not.toBeInTheDocument();
  });

  it("clears stale repositories and disables saving while a new installation loads", async () => {
    listAccessibleRepositoriesMock.mockResolvedValueOnce([repository("repository-a", "repo-a")]);
    const installationB = deferred<readonly unknown[]>();
    listAccessibleRepositoriesMock.mockImplementationOnce(() => installationB.promise);

    render(<CodeReviewSection users={[]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });

    selectOption("Installation", "installation-b");

    expect(screen.queryByRole("option", { name: "owner/repo-a" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Repository")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save binding" })).toBeDisabled();

    await act(async () => {
      installationB.resolve([repository("repository-b", "repo-b")]);
      await installationB.promise;
    });
    expect(await screen.findByRole("option", { name: "owner/repo-b" })).toBeInTheDocument();
    expect(screen.getByLabelText("Repository")).not.toBeDisabled();
  });

  it("clears a selected repository when refreshed access no longer includes it", async () => {
    listAccessibleRepositoriesMock
      .mockResolvedValueOnce([repository("repository-a", "repo-a")])
      .mockResolvedValueOnce([]);

    render(<CodeReviewSection users={[]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });
    selectOption("Repository", "repository-a");
    expect(screen.getByLabelText("Repository")).toHaveValue("repository-a");

    fireEvent.click(screen.getByRole("button", { name: "Sync installations" }));

    await waitFor(() => expect(screen.getByLabelText("Repository")).toHaveValue(""));
    expect(screen.queryByRole("option", { name: "owner/repo-a" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save binding" })).toBeDisabled();
  });

  it("clears stale repository access when a same-installation refresh fails", async () => {
    listAccessibleRepositoriesMock
      .mockResolvedValueOnce([repository("repository-a", "repo-a")])
      .mockRejectedValueOnce(new Error("Repository access unavailable"));

    render(<CodeReviewSection users={[]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });
    selectOption("Repository", "repository-a");

    fireEvent.click(screen.getByRole("button", { name: "Sync installations" }));

    expect(await screen.findByText("Repository access unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "owner/repo-a" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Repository")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save binding" })).toBeDisabled();
  });

  it("clears a repository-load error after another installation loads successfully", async () => {
    listAccessibleRepositoriesMock
      .mockRejectedValueOnce(new Error("Repository access unavailable"))
      .mockResolvedValueOnce([repository("repository-b", "repo-b")]);

    render(<CodeReviewSection users={[]} />);
    expect(await screen.findByText("Repository access unavailable")).toBeInTheDocument();

    selectOption("Installation", "installation-b");

    expect(await screen.findByRole("option", { name: "owner/repo-b" })).toBeInTheDocument();
    expect(screen.queryByText("Repository access unavailable")).not.toBeInTheDocument();
  });

  it("retains repository administration when recent review loading fails", async () => {
    listRepositoriesMock.mockResolvedValue([{
      ...repository("repository-a", "repo-a"),
      installationId: "installation-a",
      appProfile: "codeReview",
      enabled: true,
      executionServiceUserId: "service-1",
      policy: DEFAULT_POLICY,
    }]);
    listAccessibleRepositoriesMock.mockResolvedValue([repository("repository-a", "repo-a")]);
    listReviewsMock.mockRejectedValue(new Error("Recent reviews unavailable"));

    render(<CodeReviewSection users={[]} />);

    expect(await screen.findByText("Recent reviews unavailable")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "owner/repo-a" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /account-a/ })).toBeInTheDocument();
  });

  it("clears stale recent reviews when a later review refresh fails", async () => {
    listReviewsMock
      .mockResolvedValueOnce([{
        id: "review-stale",
        provider: "github",
        repositoryId: "repository-a",
        pullRequestNumber: 42,
        revision: {
          baseRevision: "a".repeat(40),
          headRevision: "b".repeat(40),
          mergeBaseRevision: "c".repeat(40),
        },
        effectivePolicyHash: "d".repeat(64),
        reviewGeneration: 1,
        status: "reviewing",
        coverageStatus: "partial",
        mode: "advisory",
        model: "azure/gpt-5.6-sol",
        createdAt: "2026-07-24T12:59:55.000Z",
        updatedAt: "2026-07-24T13:00:00.000Z",
      }])
      .mockRejectedValueOnce(new Error("Recent reviews unavailable"));

    render(<CodeReviewSection users={[]} />);
    expect(await screen.findByText("#42")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sync installations" }));

    expect(await screen.findByText("Recent reviews unavailable")).toBeInTheDocument();
    expect(screen.queryByText("#42")).not.toBeInTheDocument();
  });

  it("gives the repository-enabled switch a descriptive accessible name", async () => {
    render(<CodeReviewSection users={[]} />);

    expect(await screen.findByRole("checkbox", {
      name: "Enable code review for this repository",
    })).toBeInTheDocument();
  });

  it("shows the durable review duration from lifecycle timestamps", async () => {
    listReviewsMock.mockResolvedValue([{
      id: "review-1",
      provider: "github",
      repositoryId: "repository-a",
      pullRequestNumber: 42,
      revision: {
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        mergeBaseRevision: "c".repeat(40),
      },
      effectivePolicyHash: "d".repeat(64),
      reviewGeneration: 1,
      status: "completed",
      coverageStatus: "complete",
      mode: "advisory",
      model: "azure/gpt-5.6-sol",
      createdAt: "2026-07-24T12:59:55.000Z",
      startedAt: "2026-07-24T13:00:00.000Z",
      completedAt: "2026-07-24T13:01:05.000Z",
      updatedAt: "2026-07-24T13:01:05.000Z",
    }]);

    render(<CodeReviewSection users={[]} />);

    expect(await screen.findByText("1m 5s")).toBeInTheDocument();
  });

  it("falls back to an active installation after reconciliation removes the selection", async () => {
    listInstallationsMock
      .mockResolvedValueOnce([
        installation("installation-a", "account-a"),
        installation("installation-b", "account-b"),
      ])
      .mockResolvedValueOnce([installation("installation-b", "account-b")]);
    listAccessibleRepositoriesMock.mockImplementation((selectedInstallation: string) => Promise.resolve(
      selectedInstallation === "installation-a"
        ? [repository("repository-a", "repo-a")]
        : [repository("repository-b", "repo-b")],
    ));

    render(<CodeReviewSection users={[]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });
    selectOption("Repository", "repository-a");
    expect(screen.getByLabelText("Repository")).toHaveValue("repository-a");

    fireEvent.click(screen.getByRole("button", { name: "Sync installations" }));

    await waitFor(() => expect(screen.getByLabelText("Installation")).toHaveValue("installation-b"));
    expect(await screen.findByRole("option", { name: "owner/repo-b" })).toBeInTheDocument();
    expect(screen.getByLabelText("Repository")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save binding" })).toBeDisabled();
    expect(screen.queryByRole("option", { name: /account-a/ })).not.toBeInTheDocument();
  });

  it("loads and preserves the complete stored policy when editing a repository binding", async () => {
    const policy = {
      version: 7,
      mode: "blocking",
      model: "openai/review-model",
      evidenceMode: "refetch",
      verifier: "required-for-blocking",
      limits: {
        maximumChangedFiles: 301,
        maximumFileBytes: 1_000,
        maximumFetchedSourceBytes: 2_000,
        maximumChangedLines: 3_000,
        maximumEvidenceTokensPerWorkUnit: 4_000,
        maximumFilesPerWorkUnit: 5,
        maximumAgentAttempts: 2,
        maximumAgentOutputTokens: 6_000,
        maximumFindings: 7,
        maximumInlineComments: 8,
        maximumRepositoryInstructionBytes: 9_000,
        maximumRepositoryInstructionTotalBytes: 10_000,
        maximumRepositoryInstructionDepth: 11,
        maximumRepositoryInstructionCandidates: 12,
        maximumReportInputTokens: 13_000,
        maximumReviewBodyCharacters: 14_000,
        maximumSuggestionLines: 15,
        maximumSuggestionBytes: 16_000,
      },
      generatedPathPatterns: ["**/generated/**"],
    } as const;
    const accessible = repository("repository-a", "repo-a");
    listAccessibleRepositoriesMock.mockResolvedValue([accessible]);
    listRepositoriesMock.mockResolvedValue([{
      ...accessible,
      installationId: "installation-a",
      appProfile: "codeReview",
      enabled: false,
      executionServiceUserId: "service-1",
      policy,
    }]);

    render(<CodeReviewSection users={[{
      id: "service-1",
      type: "service",
      status: "active",
      name: "Review service",
    } as never]} />);
    await screen.findByText("Code Review");
    selectOption("Repository", "repository-a");
    await waitFor(() => expect(screen.getByLabelText("Model")).toHaveValue("openai/review-model"));

    fireEvent.click(screen.getByRole("button", { name: "Save binding" }));

    await waitFor(() => expect(saveRepositoryMock).toHaveBeenCalledTimes(1));
    expect(saveRepositoryMock.mock.calls[0][1].policy).toEqual(policy);
    expect(toastSuccessMock).toHaveBeenCalledWith("Code-review repository saved");
  });

  it("submits a repository binding only once while the save is in flight", async () => {
    const accessible = repository("repository-a", "repo-a");
    const pendingSave = deferred<void>();
    listAccessibleRepositoriesMock.mockResolvedValue([accessible]);
    listRepositoriesMock.mockResolvedValue([]);
    saveRepositoryMock.mockReturnValue(pendingSave.promise);

    render(<CodeReviewSection users={[{
      id: "service-1",
      type: "service",
      status: "active",
      name: "Review service",
    } as never]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });
    selectOption("Repository", "repository-a");
    selectOption("Service user", "service-1");
    const saveButton = screen.getByRole("button", { name: "Save binding" });
    await waitFor(() => expect(saveButton).not.toBeDisabled());

    fireEvent.click(saveButton);
    fireEvent.click(saveButton);

    expect(saveRepositoryMock).toHaveBeenCalledTimes(1);
    expect(saveButton).toBeDisabled();
    pendingSave.resolve(undefined);
    await waitFor(() => expect(saveButton).not.toBeDisabled());
  });

  it("resets repository-specific fields before configuring an unbound repository", async () => {
    const bound = repository("repository-a", "repo-a");
    const unbound = repository("repository-b", "repo-b");
    listAccessibleRepositoriesMock.mockResolvedValue([bound, unbound]);
    listRepositoriesMock.mockResolvedValue([{
      ...bound,
      installationId: "installation-a",
      appProfile: "codeReview",
      enabled: false,
      executionServiceUserId: "service-1",
      policy: {
        ...DEFAULT_POLICY,
        mode: "blocking",
        model: "openai/review-model",
      },
    }]);

    render(<CodeReviewSection users={[{
      id: "service-1",
      type: "service",
      status: "active",
      name: "Review service",
    } as never]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });

    selectOption("Repository", "repository-a");
    await waitFor(() => expect(screen.getByLabelText("Policy")).toHaveValue("blocking"));
    expect(screen.getByLabelText("Model")).toHaveValue("openai/review-model");
    expect(screen.getByLabelText("Enable code review for this repository")).not.toBeChecked();

    selectOption("Repository", "repository-b");

    await waitFor(() => {
      expect(screen.getByLabelText("Service user")).toHaveValue("");
      expect(screen.getByLabelText("Policy")).toHaveValue("advisory");
      expect(screen.getByLabelText("Model")).toHaveValue("openai/gpt-6-astra");
      expect(screen.getByLabelText("Enable code review for this repository")).toBeChecked();
      expect(screen.getByRole("button", { name: "Save binding" })).toBeDisabled();
    });
  });

  it("does not save a binding whose stored service user is no longer active", async () => {
    const bound = repository("repository-a", "repo-a");
    listAccessibleRepositoriesMock.mockResolvedValue([bound]);
    listRepositoriesMock.mockResolvedValue([{
      ...bound,
      installationId: "installation-a",
      appProfile: "codeReview",
      enabled: true,
      executionServiceUserId: "inactive-service",
      policy: DEFAULT_POLICY,
    }]);

    render(<CodeReviewSection users={[{
      id: "active-service",
      type: "service",
      status: "active",
      name: "Active review service",
    } as never]} />);
    await screen.findByRole("option", { name: "owner/repo-a" });
    selectOption("Repository", "repository-a");

    expect(screen.getByRole("button", { name: "Save binding" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save binding" }));
    expect(saveRepositoryMock).not.toHaveBeenCalled();
  });

  it("disables redundant cancellation while a review is already cancelling", async () => {
    listReviewsMock.mockResolvedValue([{
      id: "review-1",
      repositoryId: "repository-a",
      pullRequestNumber: 7,
      status: "cancelling",
      coverageStatus: "complete",
      updatedAt: "2026-07-23T00:00:00.000Z",
    }]);

    render(<CodeReviewSection users={[]} />);

    expect(await screen.findByRole("button", { name: "Cancel review" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Rerun current revision" })).not.toBeDisabled();
  });

  it("disables both review actions while a mutation is in flight", async () => {
    const rerun = deferred<void>();
    rerunMock.mockReturnValue(rerun.promise);
    listReviewsMock.mockResolvedValue([{
      id: "review-1",
      repositoryId: "repository-a",
      pullRequestNumber: 7,
      status: "completed",
      coverageStatus: "complete",
      updatedAt: "2026-07-23T00:00:00.000Z",
    }]);

    render(<CodeReviewSection users={[]} />);
    const rerunButton = await screen.findByRole("button", { name: "Rerun current revision" });
    const cancelButton = screen.getByRole("button", { name: "Cancel review" });

    fireEvent.click(rerunButton);
    fireEvent.click(rerunButton);

    expect(rerunMock).toHaveBeenCalledTimes(1);
    expect(rerunButton).toBeDisabled();
    expect(cancelButton).toBeDisabled();
    rerun.resolve();
    await waitFor(() => expect(rerunButton).not.toBeDisabled());
  });
});

const DEFAULT_POLICY = {
  version: 2,
  mode: "advisory",
  model: "openai/gpt-5.6-terra",
  evidenceMode: "refetch",
  verifier: "required-for-blocking",
  limits: {
    maximumChangedFiles: 500,
    maximumFileBytes: 1_048_576,
    maximumFetchedSourceBytes: 52_428_800,
    maximumChangedLines: 100_000,
    maximumEvidenceTokensPerWorkUnit: 32_000,
    maximumFilesPerWorkUnit: 20,
    maximumAgentAttempts: 2,
    maximumAgentOutputTokens: 16_384,
    maximumFindings: 100,
    maximumInlineComments: 50,
    maximumRepositoryInstructionBytes: 65_536,
    maximumRepositoryInstructionTotalBytes: 262_144,
    maximumRepositoryInstructionDepth: 32,
    maximumRepositoryInstructionCandidates: 512,
    maximumReportInputTokens: 24_000,
    maximumReviewBodyCharacters: 60_000,
    maximumSuggestionLines: 20,
    maximumSuggestionBytes: 8_192,
  },
  generatedPathPatterns: ["**/dist/**"],
} as const;

function installation(providerInstallationId: string, providerAccountLogin: string) {
  return { providerInstallationId, providerAccountLogin, status: "active" };
}

function repository(repositoryId: string, name: string) {
  return { repositoryId, owner: "owner", name, private: true };
}

function selectOption(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolver => { resolve = resolver; });
  return { promise, resolve };
}
