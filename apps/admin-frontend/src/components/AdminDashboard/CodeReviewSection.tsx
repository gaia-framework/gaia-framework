import { AdminPageHeader, AdminSectionCard, AdminEmptyState } from './AdminPresentation';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import CancelOutlinedIcon from "@mui/icons-material/CancelOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import ReplayIcon from "@mui/icons-material/Replay";
import SaveIcon from "@mui/icons-material/Save";
import type {
  AccessibleCodeReviewRepository,
  CodeReview,
  CodeReviewInstallation,
  CodeReviewRepositorySettings,
} from "@gaia-framework/browser-sdk";
import { toast } from "react-toastify";
import type { User } from "../../types";
import { useServices } from "../../hooks/useServices";

interface CodeReviewSectionProps {
  users: readonly User[];
}

const DEFAULT_CODE_REVIEW_POLICY: CodeReviewRepositorySettings["policy"] = {
  version: 2,
  mode: "advisory",
  model: "openai/gpt-6-astra",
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
  generatedPathPatterns: [
    "**/dist/**",
    "**/build/**",
    "**/coverage/**",
    "**/node_modules/**",
    "**/*.min.js",
    "**/*.map",
    "**/package-lock.json",
    "**/yarn.lock",
  ],
};

export default function CodeReviewSection({ users }: Readonly<CodeReviewSectionProps>) {
  const { codeReviewService } = useServices();
  const [installations, setInstallations] = useState<CodeReviewInstallation[]>([]);
  const [repositories, setRepositories] = useState<CodeReviewRepositorySettings[]>([]);
  const [accessible, setAccessible] = useState<AccessibleCodeReviewRepository[]>([]);
  const [reviews, setReviews] = useState<CodeReview[]>([]);
  const [installationId, setInstallationId] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const [serviceUserId, setServiceUserId] = useState("");
  const [mode, setMode] = useState<"advisory" | "blocking">("advisory");
  const [model, setModel] = useState("openai/gpt-6-astra");
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadingAccessible, setLoadingAccessible] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [configurationError, setConfigurationError] = useState("");
  const [reviewHistoryError, setReviewHistoryError] = useState("");
  const [repositoryLoadError, setRepositoryLoadError] = useState("");
  const [durationNow, setDurationNow] = useState(() => Date.now());
  const [pendingReviewIds, setPendingReviewIds] = useState<ReadonlySet<string>>(() => new Set());
  const accessibleRequestVersion = useRef(0);
  const refreshRequestVersion = useRef(0);
  const installationIdRef = useRef("");
  const repositoryIdRef = useRef("");
  const saveInFlightRef = useRef(false);
  const pendingReviewIdsRef = useRef(new Set<string>());

  const serviceUsers = useMemo(
    () => users.filter(user => user.type === "service" && user.status === "active"),
    [users],
  );
  const hasActiveServiceUser = serviceUsers.some(user => user.id === serviceUserId);
  const hasActiveInstallation = installations.some(item => item.status === "active");

  const resetRepositorySelection = useCallback(() => {
    repositoryIdRef.current = "";
    setRepositoryId("");
    setServiceUserId("");
    setMode(DEFAULT_CODE_REVIEW_POLICY.mode);
    setModel(DEFAULT_CODE_REVIEW_POLICY.model);
    setEnabled(true);
  }, []);

  const loadAccessibleRepositories = useCallback(async (selectedInstallation: string) => {
    const requestVersion = ++accessibleRequestVersion.current;
    if (!selectedInstallation) {
      setAccessible([]);
      setRepositoryLoadError("");
      setLoadingAccessible(false);
      return;
    }
    setLoadingAccessible(true);
    try {
      const rows = await codeReviewService.listAccessibleRepositories(selectedInstallation);
      if (requestVersion === accessibleRequestVersion.current) {
        setAccessible(rows);
        setRepositoryLoadError("");
        if (repositoryIdRef.current
          && !rows.some(repository => repository.repositoryId === repositoryIdRef.current)) {
          resetRepositorySelection();
        }
      }
    } catch (cause) {
      if (requestVersion === accessibleRequestVersion.current) {
        setAccessible([]);
        resetRepositorySelection();
        setRepositoryLoadError(
          cause instanceof Error ? cause.message : "Unable to load accessible repositories",
        );
      }
    } finally {
      if (requestVersion === accessibleRequestVersion.current) setLoadingAccessible(false);
    }
  }, [codeReviewService, resetRepositorySelection]);

  const refresh = useCallback(async () => {
    const requestVersion = ++refreshRequestVersion.current;
    setLoading(true);
    setError("");
    setConfigurationError("");
    setReviewHistoryError("");
    try {
      const [configurationResult, reviewResult] = await Promise.allSettled([
        Promise.all([
          codeReviewService.listInstallations(),
          codeReviewService.listRepositories(),
        ]),
        codeReviewService.listReviews(),
      ]);
      if (requestVersion !== refreshRequestVersion.current) return;
      if (reviewResult.status === "fulfilled") {
        setReviews(reviewResult.value);
      } else {
        setReviews([]);
        setReviewHistoryError(reviewResult.reason instanceof Error
          ? reviewResult.reason.message
          : "Unable to load recent code reviews");
      }
      if (configurationResult.status === "rejected") {
        setConfigurationError(configurationResult.reason instanceof Error
          ? configurationResult.reason.message
          : "Unable to load code-review administration");
        return;
      }
      const [installationRows, repositoryRows] = configurationResult.value;
      setInstallations(installationRows);
      setRepositories(repositoryRows);
      const retainedInstallation = installationRows.find(item => (
        item.providerInstallationId === installationIdRef.current && item.status === "active"
      ))?.providerInstallationId;
      const selectedInstallation = retainedInstallation
        || installationRows.find(item => item.status === "active")?.providerInstallationId
        || "";
      if (selectedInstallation !== installationIdRef.current) {
        resetRepositorySelection();
        setAccessible([]);
      }
      installationIdRef.current = selectedInstallation;
      setInstallationId(selectedInstallation);
      await loadAccessibleRepositories(selectedInstallation);
    } catch (cause) {
      if (requestVersion === refreshRequestVersion.current) {
        setConfigurationError(cause instanceof Error ? cause.message : "Unable to load code-review administration");
      }
    } finally {
      if (requestVersion === refreshRequestVersion.current) setLoading(false);
    }
  }, [codeReviewService, loadAccessibleRepositories, resetRepositorySelection]);

  useEffect(() => {
    void refresh();
    return () => {
      refreshRequestVersion.current += 1;
      accessibleRequestVersion.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (!reviews.some(review => review.startedAt && !review.completedAt)) return;
    setDurationNow(Date.now());
    const timer = window.setInterval(() => setDurationNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [reviews]);

  const reconcile = async () => {
    setReconciling(true);
    setError("");
    try {
      const result = await codeReviewService.reconcileInstallations();
      toast.success(`Synced ${result.activeCount} active GitHub App installation(s)`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sync GitHub App installations");
    } finally {
      setReconciling(false);
    }
  };

  const changeInstallation = async (value: string) => {
    refreshRequestVersion.current += 1;
    installationIdRef.current = value;
    setInstallationId(value);
    resetRepositorySelection();
    setAccessible([]);
    setRepositoryLoadError("");
    await loadAccessibleRepositories(value);
  };

  const changeRepository = (value: string) => {
    repositoryIdRef.current = value;
    setRepositoryId(value);
    const binding = repositories.find(item => item.repositoryId === value);
    if (!binding) {
      setServiceUserId("");
      setMode(DEFAULT_CODE_REVIEW_POLICY.mode);
      setModel(DEFAULT_CODE_REVIEW_POLICY.model);
      setEnabled(true);
      return;
    }
    setServiceUserId(binding.executionServiceUserId);
    setMode(binding.policy.mode);
    setModel(binding.policy.model);
    setEnabled(binding.enabled);
  };

  const save = async () => {
    if (saveInFlightRef.current) return;
    const repository = accessible.find(item => item.repositoryId === repositoryId);
    if (!repository || !installationId || !hasActiveServiceUser) {
      setError("Select an installation, repository, and active service user.");
      return;
    }
    const existing = repositories.find(item => item.repositoryId === repository.repositoryId);
    const currentPolicy = existing?.policy ?? DEFAULT_CODE_REVIEW_POLICY;
    saveInFlightRef.current = true;
    setSaving(true);
    try {
      await codeReviewService.saveRepository(repository.repositoryId, {
        owner: repository.owner,
        name: repository.name,
        installationId,
        enabled,
        executionServiceUserId: serviceUserId,
        policy: {
          ...currentPolicy,
          mode,
          model,
          limits: { ...currentPolicy.limits },
          generatedPathPatterns: [...currentPolicy.generatedPathPatterns],
        },
      });
      toast.success("Code-review repository saved");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save repository");
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const mutateReview = async (operation: "rerun" | "cancel", reviewId: string) => {
    if (pendingReviewIdsRef.current.has(reviewId)) return;
    pendingReviewIdsRef.current.add(reviewId);
    setPendingReviewIds(new Set(pendingReviewIdsRef.current));
    try {
      if (operation === "rerun") await codeReviewService.rerun(reviewId);
      else await codeReviewService.cancel(reviewId);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Unable to ${operation} review`);
    } finally {
      pendingReviewIdsRef.current.delete(reviewId);
      setPendingReviewIds(new Set(pendingReviewIdsRef.current));
    }
  };

  if (loading) return <Box sx={{ display: "grid", placeItems: "center", minHeight: 280 }}><CircularProgress /></Box>;

  return (
    <div>
      <AdminPageHeader title="Code Review" description="Manage GitHub App connections, repository policies, and review activity." />
      {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
      {configurationError && <Alert severity="error" action={<Button color="inherit" onClick={() => void refresh()}>Retry configuration</Button>}>{configurationError}</Alert>}
      {repositoryLoadError && (
        <Alert severity="error" action={<Button color="inherit" disabled={loadingAccessible} onClick={() => void loadAccessibleRepositories(installationId)}>Retry repositories</Button>}>
          {repositoryLoadError}
        </Alert>
      )}

      <AdminSectionCard title="Repository configuration" description="Connect a repository and configure how GAIA reviews pull requests." actions={<Tooltip title="Reconcile live GitHub App installations and refresh repository state">
          <Button
            variant="outlined"
            disabled={reconciling}
            onClick={() => void reconcile()}
            startIcon={reconciling ? <CircularProgress size={18} /> : <RefreshIcon />}
          >
            Sync installations
          </Button>
        </Tooltip>}>
        <div className="admin-section-card__body admin-review-form">
        {!hasActiveInstallation && !configurationError && <Alert severity="info" className="admin-review-form__wide">{installations.length
          ? 'No active GitHub App installations are available. Restore a suspended installation or connect the GitHub App, then sync installations.'
          : 'No GitHub App installations are available. Connect the GitHub App, then sync installations to configure a repository.'}</Alert>}
        <FormControl fullWidth size="small" sx={{ minWidth: 0 }}>
          <InputLabel id="code-review-installation-label">Installation</InputLabel>
          <Select
            labelId="code-review-installation-label"
            label="Installation"
            value={installationId}
            disabled={!hasActiveInstallation}
            onChange={event => void changeInstallation(event.target.value)}
          >
            {installations.map(item => (
              <MenuItem key={item.providerInstallationId} value={item.providerInstallationId} disabled={item.status !== "active"}>
                {item.providerAccountLogin} ({item.status})
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        <FormControl fullWidth size="small" sx={{ minWidth: 0 }}>
          <InputLabel id="code-review-repository-label">Repository</InputLabel>
          <Select
            labelId="code-review-repository-label"
            label="Repository"
            value={repositoryId}
            disabled={loadingAccessible || !installationId || Boolean(repositoryLoadError)}
            onChange={event => changeRepository(event.target.value)}
          >
            {loadingAccessible && <MenuItem disabled>Loading repositories...</MenuItem>}
            {!loadingAccessible && !repositoryLoadError && installationId && accessible.length === 0 && <MenuItem disabled>No repositories available for this installation</MenuItem>}
            {!loadingAccessible && <MenuItem value="">Select a repository</MenuItem>}
            {accessible.map(item => (
              <MenuItem key={item.repositoryId} value={item.repositoryId}>
                {item.owner}/{item.name}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        <FormControl fullWidth size="small" sx={{ minWidth: 0 }}>
          <InputLabel id="code-review-service-user-label">Service user</InputLabel>
          <Select
            labelId="code-review-service-user-label"
            label="Service user"
            value={serviceUserId}
            onChange={event => setServiceUserId(event.target.value)}
          >
            <MenuItem value="">Select a service user</MenuItem>
            {serviceUsers.length === 0 && <MenuItem disabled>Create an active service user in Users first</MenuItem>}
            {serviceUsers.map(user => (
              <MenuItem key={user.id} value={user.id}>{user.name || user.email || user.id}</MenuItem>
            ))}
          </Select>
        </FormControl>
        <FormControl fullWidth size="small" sx={{ minWidth: 0 }}>
          <InputLabel id="code-review-mode-label">Policy</InputLabel>
          <Select
            labelId="code-review-mode-label"
            label="Policy"
            value={mode}
            onChange={event => setMode(event.target.value as "advisory" | "blocking")}
          >
            <MenuItem value="advisory">Advisory</MenuItem>
            <MenuItem value="blocking">Blocking</MenuItem>
          </Select>
        </FormControl>
        <TextField className="admin-review-form__wide" label="Model" value={model} onChange={event => setModel(event.target.value)} fullWidth size="small" sx={{ minWidth: 0 }} />
        <Stack direction="row" sx={{ alignItems: "center" }}>
          <Switch
            checked={enabled}
            onChange={event => setEnabled(event.target.checked)}
            slotProps={{
              input: { "aria-label": "Enable code review for this repository" },
            }}
          />
          <Typography>Enabled</Typography>
        </Stack>
        <Button
          variant="contained"
          sx={{ justifySelf: 'end', minWidth: 140 }}
          disabled={saving || loadingAccessible || !installationId || !repositoryId || !hasActiveServiceUser}
          startIcon={<SaveIcon />}
          onClick={() => void save()}
        >
          Save binding
        </Button>
        </div>
      </AdminSectionCard>

      <AdminSectionCard title="Configured repositories" description="Repository bindings and their current review policies.">
      {repositories.length === 0 ? (
        <AdminEmptyState title={configurationError ? 'Repository configuration unavailable' : 'No repositories are configured.'} description={configurationError ? 'Retry configuration loading above.' : 'Select an installation and repository above to create a binding.'} />
      ) : (
        <div className="admin-repository-list">
          {repositories.map(repository => (
            <div key={repository.repositoryId} className="admin-repository-row">
              <span className="admin-repository-row__name">{repository.owner}/{repository.name}</span>
              <Chip size="small" label={repository.policy.mode} />
              <Chip size="small" color={repository.enabled ? "success" : "default"} label={repository.enabled ? "Enabled" : "Disabled"} />
            </div>
          ))}
        </div>
      )}

      </AdminSectionCard>
      <AdminSectionCard title="Recent reviews" description="Track review status, coverage, and execution time.">
      {reviewHistoryError && <Alert severity="error">{reviewHistoryError}</Alert>}
      <div className="admin-review-table">
      <p className="admin-table-hint">Scroll horizontally to see all review details and actions.</p>
      <TableContainer>
        <Table size="small" aria-label="Recent code reviews">
          <TableHead>
            <TableRow>
              <TableCell>Repository</TableCell>
              <TableCell>PR</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Coverage</TableCell>
              <TableCell>Duration</TableCell>
              <TableCell>Updated</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {reviews.map(review => {
              const repository = repositories.find(item => item.repositoryId === review.repositoryId);
              const operationPending = pendingReviewIds.has(review.id);
              return (
                <TableRow key={review.id}>
                  <TableCell>{repository ? `${repository.owner}/${repository.name}` : review.repositoryId}</TableCell>
                  <TableCell>#{review.pullRequestNumber}</TableCell>
                  <TableCell><Chip size="small" label={review.status} /></TableCell>
                  <TableCell>{review.coverageStatus}</TableCell>
                  <TableCell>{formatReviewDuration(review, durationNow)}</TableCell>
                  <TableCell>{new Date(review.updatedAt).toLocaleString()}</TableCell>
                  <TableCell align="right">
                    <Tooltip title="Rerun current revision">
                      <Button
                        aria-label="Rerun current revision"
                        disabled={operationPending}
                        onClick={() => void mutateReview("rerun", review.id)}
                      >
                        <ReplayIcon />
                      </Button>
                    </Tooltip>
                    <Tooltip title={canCancelReview(review.status) ? "Cancel review" : "Review cannot be cancelled"}>
                      <span>
                        <Button
                          aria-label="Cancel review"
                          color="error"
                          disabled={operationPending || !canCancelReview(review.status)}
                          onClick={() => void mutateReview("cancel", review.id)}
                        >
                          <CancelOutlinedIcon />
                        </Button>
                      </span>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {reviews.length === 0 && <AdminEmptyState title={reviewHistoryError ? 'Review history unavailable' : 'No reviews yet'} description={reviewHistoryError ? 'Refresh the page or sync installations to try again.' : 'Review activity appears here when a configured repository runs a review.'} />}
      </div>
      </AdminSectionCard>
    </div>
  );
}

function formatReviewDuration(review: CodeReview, now: number): string {
  if (!review.startedAt) return "Not started";
  const startedAt = Date.parse(review.startedAt);
  const endedAt = review.completedAt ? Date.parse(review.completedAt) : now;
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt < startedAt) return "Unavailable";
  const totalSeconds = Math.floor((endedAt - startedAt) / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function canCancelReview(status: CodeReview["status"]): boolean {
  return !["cancelling", "failing", "completed", "failed", "cancelled", "superseded"].includes(status);
}
