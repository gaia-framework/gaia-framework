import { IdentityPageLink } from "./IdentityPageLink";
import type { ApiClientError, Memory } from "@gaia-framework/browser-sdk";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ConversationContext } from "../../../contexts/ConversationContext";
import { Alert, Button, Form, Modal, OverlayTrigger, Spinner, Tooltip } from "react-bootstrap";
import { FiEdit2, FiFolder, FiRefreshCw, FiSearch, FiTrash2, FiUser } from "react-icons/fi";
import { useServices } from "../../../hooks/useServices";
import { useTheme } from "../../../hooks/useTheme";
import "./SettingsModal.css";
import "./MemorySettings.css";
import { MemoryLearningSettings } from "./MemoryLearningSettings";
import ResourceProjectDialog from "../../../pages/Projects/ResourceProjectDialog";
import ProjectAssociation from "../../../pages/Projects/ProjectAssociation";

const PAGE_SIZE = 50;
const MAX_QUERY_LENGTH = 512;
const MAX_MEMORY_LENGTH = 4096;

const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function SavedDate({ label, value }: Readonly<{ label: string; value?: Date }>) {
  const date = value && new Date(value);
  if (!date || !Number.isFinite(date.getTime())) return null;

  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {label}: {shortDate.format(date)}
    </time>
  );
}

function formatMemoryCount(count: number): string {
  return `${count} ${count === 1 ? "memory" : "memories"}`;
}

function memoryTimestamp(value?: Date): number {
  const timestamp = value ? new Date(value).getTime() : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function compareMemoriesNewestFirst(left: Memory, right: Memory): number {
  const updatedDifference = memoryTimestamp(right.updatedAt) - memoryTimestamp(left.updatedAt);
  if (updatedDifference !== 0) return updatedDifference;

  const createdDifference = memoryTimestamp(right.createdAt) - memoryTimestamp(left.createdAt);
  if (createdDifference !== 0) return createdDifference;

  return left.id.localeCompare(right.id);
}

const MemorySettings = ({ projectId }: { projectId?: string }) => {
  const { memoryService, conversationService } = useServices();
  const setConversationRecallEnabled = useContext(ConversationContext)?.setConversationRecallEnabled;
  const { theme } = useTheme();
  const [managerOpen, setManagerOpen] = useState(false);
  const [recallEnabled, setRecallEnabled] = useState(false);
  const [recallAvailable, setRecallAvailable] = useState(false);
  const [recallLoading, setRecallLoading] = useState(true);
  const [recallSaving, setRecallSaving] = useState(false);
  const [recallError, setRecallError] = useState<string>();
  const [memories, setMemories] = useState<Memory[]>([]);
  const [total, setTotal] = useState(0);
  const [allTotal, setAllTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string>();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();
  const [mutationError, setMutationError] = useState<string>();
  const [moving, setMoving] = useState<Memory>();
  const [editing, setEditing] = useState<Memory>();
  const [editText, setEditText] = useState("");
  const [editConflict, setEditConflict] = useState<string>();
  const [deleting, setDeleting] = useState<Memory>();
  const [clearRequest, setClearRequest] = useState<{ onCleared?: () => void }>();
  const [cleared, setCleared] = useState(false);
  const [busyId, setBusyId] = useState<string>();
  const searchInput = useRef<HTMLInputElement>(null);
  const requestVersion = useRef(0);
  const summaryRequestVersion = useRef(0);
  const mutationInFlight = useRef(false);
  const mutationBusy = busyId !== undefined;

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timeout);
  }, [search]);

  const recallRequestVersion = useRef(0);
  const readHistoryOff = useCallback(async () => {
    const version = ++recallRequestVersion.current;
    setRecallLoading(true);
    try {
      const preference = await conversationService.getRecallPreference();
      if (version === recallRequestVersion.current) {
        setRecallEnabled(preference.enabled);
        setRecallAvailable(preference.available);
        setConversationRecallEnabled?.(preference.available && preference.enabled);
        setRecallError(undefined);
      }
      return preference.available && !preference.enabled;
    } catch {
      if (version === recallRequestVersion.current) {
        setRecallError("Conversation history preference is unavailable.");
      }
      return undefined;
    } finally {
      if (version === recallRequestVersion.current) setRecallLoading(false);
    }
  }, [conversationService, setConversationRecallEnabled]);

  useEffect(() => {
    if (projectId) return;
    void readHistoryOff();
    return () => {
      recallRequestVersion.current += 1;
    };
  }, [readHistoryOff, projectId]);

  const updateRecallPreference = async (enabled: boolean) => {
    setRecallSaving(true);
    setRecallError(undefined);
    try {
      const preference = await conversationService.updateRecallPreference(enabled);
      setRecallEnabled(preference.enabled);
      setRecallAvailable(preference.available);
      setConversationRecallEnabled?.(preference.available && preference.enabled);
    } catch {
      setRecallError("Conversation history preference could not be updated.");
    } finally {
      setRecallSaving(false);
    }
  };

  const loadSummary = useCallback(async () => {
    const version = ++summaryRequestVersion.current;
    setSummaryLoading(true);
    setSummaryError(undefined);
    try {
      const page = await memoryService.list({ limit: 1, projectId });
      if (version !== summaryRequestVersion.current) return;
      setAllTotal(page.total);
    } catch {
      if (version === summaryRequestVersion.current) {
        setSummaryError("Memory count is unavailable.");
      }
    } finally {
      if (version === summaryRequestVersion.current) setSummaryLoading(false);
    }
  }, [memoryService, projectId]);

  const load = useCallback(
    async (cursor?: string) => {
      const version = ++requestVersion.current;
      if (cursor) {
        setLoadingMore(true);
      } else {
        // A cursor is valid only for the query that produced it.
        setNextCursor(undefined);
        setLoading(true);
      }
      setError(undefined);
      setMutationError(undefined);
      try {
        const page = await memoryService.list({
          query: debouncedSearch || undefined,
          limit: PAGE_SIZE,
          cursor,
          projectId,
        });
        if (version !== requestVersion.current) return;
        if (page.memories.length) setCleared(false);
        setMemories((current) => (cursor ? [...current, ...page.memories] : page.memories));
        setTotal(page.total);
        if (!debouncedSearch) {
          summaryRequestVersion.current += 1;
          setAllTotal(page.total);
          setSummaryLoading(false);
          setSummaryError(undefined);
        }
        setNextCursor(page.nextCursor);
      } catch {
        if (version === requestVersion.current) {
          if (cursor) setMutationError("Could not load more memories. Try again.");
          else setError("Memories could not be loaded. Try again.");
        }
      } finally {
        if (version === requestVersion.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [debouncedSearch, memoryService, projectId],
  );

  useEffect(() => {
    void loadSummary();
    return () => {
      summaryRequestVersion.current += 1;
    };
  }, [loadSummary]);

  useEffect(() => {
    if (!managerOpen) {
      requestVersion.current += 1;
      return;
    }
    void load();
  }, [load, managerOpen]);

  const closeManager = () => {
    if (mutationInFlight.current) return;
    requestVersion.current += 1;
    setManagerOpen(false);
    setCleared(false);
    setSearch("");
    setDebouncedSearch("");
    setMemories([]);
    setNextCursor(undefined);
    setError(undefined);
    setMutationError(undefined);
  };

  const invalidatePendingPageLoad = () => {
    requestVersion.current += 1;
    setLoading(false);
    setLoadingMore(false);
  };

  const saveEdit = async () => {
    if (!editing || mutationInFlight.current) return;
    const content = editText.trim();
    if (!content || content.length > MAX_MEMORY_LENGTH) return;
    mutationInFlight.current = true;
    invalidatePendingPageLoad();
    setBusyId(editing.id);
    setEditConflict(undefined);
    try {
      const updated = await memoryService.update(editing.id, content);
      const stillMatches =
        !debouncedSearch || updated.content.toLowerCase().includes(debouncedSearch.toLowerCase());
      setMemories((current) =>
        stillMatches
          ? [...current.filter((memory) => memory.id !== updated.id), updated].sort(
              compareMemoriesNewestFirst,
            )
          : current.filter((memory) => memory.id !== updated.id),
      );
      if (!stillMatches) setTotal((current) => Math.max(0, current - 1));
      setEditing(undefined);
    } catch (error) {
      const apiError = error as ApiClientError;
      if (apiError.status === 409) {
        setEditConflict("An identical memory already exists. Change this text or cancel the edit.");
      } else {
        setEditConflict("This memory could not be updated. Try again.");
      }
    } finally {
      mutationInFlight.current = false;
      setBusyId(undefined);
    }
  };

  const confirmDelete = async () => {
    if (!deleting || mutationInFlight.current) return;
    mutationInFlight.current = true;
    invalidatePendingPageLoad();
    setBusyId(deleting.id);
    setMutationError(undefined);
    try {
      await memoryService.delete(deleting.id);
      setMemories((current) => current.filter((memory) => memory.id !== deleting.id));
      setTotal((current) => Math.max(0, current - 1));
      setAllTotal((current) => Math.max(0, current - 1));
      summaryRequestVersion.current += 1;
      setSummaryLoading(false);
      setSummaryError(undefined);
      setDeleting(undefined);
    } catch {
      setMutationError("The memory could not be deleted. Try again.");
    } finally {
      mutationInFlight.current = false;
      setBusyId(undefined);
    }
  };

  const confirmClear = async () => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    invalidatePendingPageLoad();
    setBusyId("clear");
    setMutationError(undefined);
    try {
      await memoryService.clear(projectId);
      setMemories([]);
      setTotal(0);
      setAllTotal(0);
      summaryRequestVersion.current += 1;
      setSummaryLoading(false);
      setSummaryError(undefined);
      setError(undefined);
      setNextCursor(undefined);
      setSearch("");
      setDebouncedSearch("");
      setCleared(managerOpen);
      clearRequest?.onCleared?.();
      setClearRequest(undefined);
    } catch {
      setMutationError("Memories could not be cleared. Try again.");
    } finally {
      mutationInFlight.current = false;
      setBusyId(undefined);
    }
  };

  const openEdit = (memory: Memory) => {
    setMutationError(undefined);
    setEditing(memory);
    setEditText(memory.content);
    setEditConflict(undefined);
  };

  const openDelete = (memory: Memory) => {
    setMutationError(undefined);
    setDeleting(memory);
  };

  const openClear = (onCleared?: () => void) => {
    setMutationError(undefined);
    setClearRequest({ onCleared });
  };

  const cancelClear = () => {
    if (mutationInFlight.current) return;
    setMutationError(undefined);
    setClearRequest(undefined);
  };

  return (
    <section className={`memory-settings ${theme}`} aria-labelledby="memory-settings-title">
      <div>
        {projectId ? (
          <h5 id="memory-settings-title">Memory</h5>
        ) : (
          <h2 id="memory-settings-title" className="settings-panel-title">
            Memory
          </h2>
        )}
        <p className="settings-help-text mb-0">Choose what GAIA remembers and manage what it has saved.</p>
      </div>

      {!projectId && (
        <MemoryLearningSettings
          theme={theme}
          historyOff={recallAvailable && !recallEnabled}
          readHistoryOff={readHistoryOff}
          historySaving={recallSaving}
          onRequestClear={openClear}
        >
          <div className="memory-settings__preference">
            <Form.Check
              type="switch"
              id="conversation-recall-toggle"
              label="Reference conversation history"
              aria-describedby="recall-help"
              checked={recallEnabled && recallAvailable}
              disabled={recallLoading || !recallAvailable || recallSaving}
              onChange={(event) => void updateRecallPreference(event.target.checked)}
            />
            <p id="recall-help" className="settings-help-text">
              Use past chats for context. Turning this off hides learned memories and pauses learning. Saved
              memories stay available.
            </p>
            {recallLoading && <Spinner size="sm" aria-label="Loading conversation history preference" />}
            {recallError && <span role="alert">{recallError}</span>}
            {!recallLoading && !recallAvailable && !recallError && (
              <span>Unavailable in this deployment.</span>
            )}
          </div>
        </MemoryLearningSettings>
      )}

      <div className="memory-settings__section memory-settings__summary">
        <div className="memory-settings__summary-copy">
          <h3>Saved memories</h3>
          <span>
            {projectId
              ? "Manage memories saved in this project. Your other memories are unchanged."
              : "Search, edit, or move personal and project memories."}
          </span>
        </div>
        <div className="memory-settings__summary-actions">
          <span className="memory-settings__summary-count" aria-live="polite">
            {summaryLoading && (
              <>
                <Spinner size="sm" aria-hidden="true" /> Loading...
              </>
            )}
            {!summaryLoading && !summaryError && formatMemoryCount(allTotal)}
            {!summaryLoading && summaryError && summaryError}
          </span>
          {summaryError && (
            <OverlayTrigger overlay={<Tooltip>Retry memory count</Tooltip>}>
              <Button
                variant="outline-secondary"
                className="memory-settings__icon"
                onClick={() => void loadSummary()}
                disabled={summaryLoading}
                aria-label="Retry memory count"
              >
                <FiRefreshCw aria-hidden="true" />
              </Button>
            </OverlayTrigger>
          )}
          <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setManagerOpen(true)}>
            Manage memories
          </Button>
        </div>
      </div>

      {!projectId && (
        <div className="memory-settings__section memory-settings__summary">
          <div className="memory-settings__summary-copy">
            <h3>GAIA identity</h3>
            <span>Review GAIA’s own experiences, reflections and preferences.</span>
          </div>
          <IdentityPageLink>View GAIA’s identity</IdentityPageLink>
        </div>
      )}

      <Modal
        show={managerOpen}
        onHide={closeManager}
        centered
        className={`settings-nested-modal memory-manager-modal ${theme}`}
        backdropClassName="memory-manager-backdrop"
        aria-labelledby="memory-manager-title"
      >
        <Modal.Header closeButton={!mutationBusy}>
          <Modal.Title id="memory-manager-title">Saved memories</Modal.Title>
        </Modal.Header>
        <Modal.Body className="memory-manager__body">
          <div className="memory-manager__toolbar">
            <div className="memory-manager__search">
              <FiSearch aria-hidden="true" />
              <Form.Control
                ref={searchInput}
                type="search"
                maxLength={MAX_QUERY_LENGTH}
                autoFocus
                placeholder="Search memories"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                disabled={mutationBusy}
                aria-label="Search memories"
              />
            </div>
            <OverlayTrigger overlay={<Tooltip>Refresh memories</Tooltip>}>
              <Button
                variant="outline-secondary"
                className="memory-settings__icon"
                onClick={() => void load()}
                disabled={loading || mutationBusy}
                aria-label="Refresh memories"
              >
                <FiRefreshCw aria-hidden="true" />
              </Button>
            </OverlayTrigger>
          </div>

          {mutationError && !deleting && !clearRequest && (
            <Alert variant="danger" dismissible onClose={() => setMutationError(undefined)}>
              {mutationError}
            </Alert>
          )}

          <div className="memory-manager__content" aria-busy={loading || loadingMore}>
            {loading && (
              <div className="memory-settings__state" role="status">
                <Spinner size="sm" /> Loading memories...
              </div>
            )}
            {!loading && error && (
              <Alert variant="danger">
                {error}{" "}
                <Button size="sm" variant="outline-danger" onClick={() => void load()}>
                  Retry
                </Button>
              </Alert>
            )}
            {!loading && !error && memories.length === 0 && (
              <div className="memory-settings__state">
                <div role="status">
                  {cleared && !debouncedSearch
                    ? "Saved and learned memories cleared."
                    : debouncedSearch
                      ? "No memories match your search."
                      : projectId
                        ? "No memories saved in this project yet."
                        : "No saved memories yet."}
                </div>
                {debouncedSearch && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="mt-3"
                    onClick={() => {
                      setSearch("");
                      setDebouncedSearch("");
                      searchInput.current?.focus();
                    }}
                  >
                    Clear search
                  </Button>
                )}
              </div>
            )}
            {!loading && !error && memories.length > 0 && (
              <div className="memory-settings__list" aria-live="polite">
                {memories.map((memory) => (
                  <article className="memory-settings__item" key={memory.id} aria-label={memory.content}>
                    <div className="memory-settings__location">
                      {memory.projectId ? <FiFolder aria-hidden="true" /> : <FiUser aria-hidden="true" />}
                      <ProjectAssociation projectId={memory.projectId} />
                    </div>
                    <p>{memory.content}</p>
                    <div className="memory-settings__meta">
                      <SavedDate label="Created" value={memory.createdAt} />
                      {memoryTimestamp(memory.updatedAt) !== memoryTimestamp(memory.createdAt) && (
                        <SavedDate label="Updated" value={memory.updatedAt} />
                      )}
                    </div>
                    <div className="memory-settings__actions">
                      <Button
                        size="sm"
                        variant="outline-secondary"
                        disabled={mutationBusy}
                        onClick={() => setMoving(memory)}
                      >
                        Move
                      </Button>
                      <OverlayTrigger overlay={<Tooltip>Edit memory</Tooltip>}>
                        <Button
                          variant="outline-secondary"
                          className="memory-settings__icon"
                          onClick={() => openEdit(memory)}
                          disabled={mutationBusy}
                          aria-label="Edit memory"
                        >
                          <FiEdit2 aria-hidden="true" />
                        </Button>
                      </OverlayTrigger>
                      <OverlayTrigger overlay={<Tooltip>Delete memory</Tooltip>}>
                        <Button
                          variant="outline-danger"
                          className="memory-settings__icon"
                          onClick={() => openDelete(memory)}
                          disabled={mutationBusy}
                          aria-label="Delete memory"
                        >
                          <FiTrash2 aria-hidden="true" />
                        </Button>
                      </OverlayTrigger>
                    </div>
                  </article>
                ))}
              </div>
            )}
            {!loading && !error && nextCursor && (
              <Button
                variant="outline-secondary"
                className="memory-manager__load-more"
                onClick={() => void load(nextCursor)}
                disabled={loadingMore || mutationBusy}
              >
                {loadingMore ? "Loading..." : "Load more"}
              </Button>
            )}
          </div>
        </Modal.Body>
        <Modal.Footer className="memory-manager__footer">
          <span aria-live="polite">
            {debouncedSearch && !loading && !error
              ? `${total} of ${formatMemoryCount(allTotal)}`
              : formatMemoryCount(allTotal)}
          </span>
          <div className="memory-manager__footer-actions">
            <Button
              variant="outline-danger"
              size="sm"
              onClick={() => openClear()}
              disabled={mutationBusy || cleared || loading}
            >
              Clear all memories
            </Button>
            <Button variant="secondary" onClick={closeManager} disabled={mutationBusy}>
              Close
            </Button>
          </div>
        </Modal.Footer>
      </Modal>

      <Modal
        show={Boolean(editing)}
        onHide={() => {
          if (!mutationInFlight.current) setEditing(undefined);
        }}
        centered
        className={`settings-nested-modal memory-action-modal ${theme}`}
        backdropClassName="memory-action-backdrop"
        aria-labelledby="memory-edit-title"
      >
        <Modal.Header closeButton={!mutationBusy}>
          <Modal.Title id="memory-edit-title">Edit memory</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {editConflict && <Alert variant="danger">{editConflict}</Alert>}
          <Form.Control
            aria-label="Memory content"
            as="textarea"
            rows={5}
            maxLength={MAX_MEMORY_LENGTH}
            value={editText}
            onChange={(event) => setEditText(event.target.value)}
            disabled={mutationBusy}
            autoFocus
          />
          <Form.Text>
            {editText.length} / {MAX_MEMORY_LENGTH.toLocaleString()}
          </Form.Text>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setEditing(undefined)} disabled={mutationBusy}>
            Cancel
          </Button>
          <Button onClick={() => void saveEdit()} disabled={!editText.trim() || mutationBusy}>
            {busyId === editing?.id ? "Saving..." : "Save"}
          </Button>
        </Modal.Footer>
      </Modal>
      <Modal
        show={Boolean(deleting)}
        onHide={() => {
          if (!mutationInFlight.current) setDeleting(undefined);
        }}
        centered
        className={`settings-nested-modal memory-action-modal ${theme}`}
        backdropClassName="memory-action-backdrop"
        aria-labelledby="memory-delete-title"
      >
        <Modal.Header closeButton={!mutationBusy}>
          <Modal.Title id="memory-delete-title">Delete memory?</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {mutationError && <Alert variant="danger">{mutationError}</Alert>}
          This permanently deletes the saved memory. You can’t undo this.
          <blockquote className="memory-settings__preview">{deleting?.content}</blockquote>
        </Modal.Body>
        <Modal.Footer>
          <Button
            autoFocus
            variant="secondary"
            onClick={() => setDeleting(undefined)}
            disabled={mutationBusy}
          >
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void confirmDelete()} disabled={mutationBusy}>
            {busyId === deleting?.id ? "Deleting..." : "Delete"}
          </Button>
        </Modal.Footer>
      </Modal>
      <Modal
        show={!!clearRequest}
        onHide={cancelClear}
        centered
        className={`settings-nested-modal memory-action-modal ${theme}`}
        backdropClassName="memory-action-backdrop"
        aria-labelledby="memory-clear-title"
      >
        <Modal.Header closeButton={!mutationBusy}>
          <Modal.Title id="memory-clear-title">
            {projectId ? "Clear this project’s memories?" : "Clear all memories?"}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {mutationError && <Alert variant="danger">{mutationError}</Alert>}
          <div>
            {projectId
              ? "This permanently deletes all saved and learned memories in this project. Memories outside this project are kept."
              : "This permanently deletes all saved and learned memories from Personal and every project, including project-only memories."}
          </div>
          {search.trim() && (
            <div className="mt-2">
              <strong>This includes memories outside your search results.</strong>
            </div>
          )}
          <div className="mt-2">
            This includes learned memories hidden while conversation history is off.
          </div>
          <div className="mt-2">
            {!summaryError && !summaryLoading && allTotal > 0 && <>Saved memories: {allTotal}. </>}
            Your conversations will stay. You can’t undo this.
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button autoFocus variant="secondary" onClick={cancelClear} disabled={mutationBusy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void confirmClear()} disabled={mutationBusy}>
            {busyId === "clear" ? "Clearing..." : "Clear all"}
          </Button>
        </Modal.Footer>
      </Modal>
      {moving && (
        <ResourceProjectDialog
          name={moving.content}
          kind="memory"
          className="memory-action-modal"
          backdropClassName="memory-action-backdrop"
          projectId={moving.projectId}
          onClose={() => setMoving(undefined)}
          onMove={async (destination) => {
            if (mutationInFlight.current) throw new Error("Another memory change is in progress.");

            mutationInFlight.current = true;
            invalidatePendingPageLoad();
            setBusyId(moving.id);

            try {
              await memoryService.move(moving.id, destination);
              await Promise.all([load(), loadSummary()]);
            } finally {
              mutationInFlight.current = false;
              setBusyId(undefined);
            }
          }}
        />
      )}
    </section>
  );
};

export default MemorySettings;
