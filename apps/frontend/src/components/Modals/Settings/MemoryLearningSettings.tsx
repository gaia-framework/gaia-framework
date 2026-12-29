import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApiClientError, LearnedMemory, MemoryLearningPreference } from "@gaia-framework/browser-sdk";
import { Alert, Button, Form, Modal, Spinner } from "react-bootstrap";
import { LearnedEvidence } from "./LearnedEvidence";
import { useServices } from "../../../hooks/useServices";

export function MemoryLearningSettings({
  theme = "light",
  historyOff = false,
  readHistoryOff,
  historySaving = false,
  onRequestClear,
  children,
}: Readonly<{
  theme?: string;
  historyOff?: boolean;
  readHistoryOff?: () => Promise<boolean | undefined>;
  historySaving?: boolean;
  onRequestClear?: (onCleared: () => void) => void;
  children?: ReactNode;
}>) {
  const [cleared, setCleared] = useState(false);
  const [forgetting, setForgetting] = useState<string>();
  const { memoryService, projectsService } = useServices();
  const [pref, setPref] = useState<MemoryLearningPreference>();
  const [fresh, setFresh] = useState<boolean>();
  const [items, setItems] = useState<LearnedMemory[]>();
  const [opening, setOpening] = useState(false);
  const reviewVersion = useRef(0);
  const [edit, setEdit] = useState<{ id: string; text: string }>();
  const inlinePanel = useRef<HTMLDivElement>(null);
  const inlineTrigger = useRef<HTMLButtonElement | null>(null);
  const activeActionId = edit?.id ?? forgetting;

  useLayoutEffect(() => {
    if (activeActionId) {
      inlinePanel.current?.scrollIntoView?.({ block: "nearest" });
    } else if (inlineTrigger.current) {
      inlineTrigger.current.focus();
      inlineTrigger.current = null;
    }
  }, [activeActionId]);

  function cancelAction() {
    setEdit(undefined);
    setForgetting(undefined);
    setError("");
  }

  const [organized, setOrganized] = useState<string>();
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectError, setProjectError] = useState(false);
  const needsProjects = !historyOff && (!!items || (pref?.enabled && pref.available));
  useEffect(() => {
    if (!needsProjects) return;
    const controller = new AbortController();
    projectsService
      .list({ signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) {
          setProjects(rows);
          setProjectError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setProjectError(true);
      });
    return () => controller.abort();
  }, [needsProjects, projectsService]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    memoryService
      .getChatDefault()
      .then((value) => {
        if (mounted) setFresh(value.fresh);
      })
      .catch(() => {
        if (mounted) setError("Could not load the default for new chats.");
      });
    memoryService
      .getLearning()
      .then((value) => {
        if (mounted) setPref(value);
      })
      .catch(() => {
        if (mounted) setError("Could not load background learning settings.");
      });
    return () => {
      mounted = false;
    };
  }, [memoryService]);
  const [cursor, setCursor] = useState<string>();
  async function loadPage(after?: string) {
    const version = reviewVersion.current;
    const page = await memoryService.listLearned(after);
    if (version !== reviewVersion.current) return;
    // History can be paused on another device while settings stay open.
    if (!after && page.memories.length === 0) await readHistoryOff?.();
    if (version !== reviewVersion.current) return;
    setItems((old) =>
      after
        ? [...new Map([...(old ?? []), ...page.memories].map((row) => [row.id, row])).values()]
        : page.memories,
    );
    setCursor(page.nextCursor);
  }
  async function openReview() {
    const version = ++reviewVersion.current;
    setOpening(true);
    setItems([]);
    setError("");
    try {
      if (historyOff && (await readHistoryOff?.()) !== false) return;
      if (version === reviewVersion.current) await loadPage();
    } catch {
      if (version === reviewVersion.current) setError("Learned memories could not be loaded.");
    } finally {
      if (version === reviewVersion.current) setOpening(false);
    }
  }

  async function run(action: () => Promise<void>, conflictMessage?: string) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(
        conflictMessage && (failure as ApiClientError)?.status === 409
          ? conflictMessage
          : "Could not complete the memory request.",
      );
    } finally {
      setBusy(false);
    }
  }
  function afterClear() {
    setItems([]);
    setCursor(undefined);
    setOrganized(undefined);
    setError("");
    setCleared(true);
  }

  function closeReview() {
    if (busy) return;
    reviewVersion.current += 1;
    setOpening(false);
    setCleared(false);
    setItems(undefined);
    setCursor(undefined);
    setEdit(undefined);
    setForgetting(undefined);
    setError("");
  }

  return (
    <div className="memory-settings__preferences">
      <h3 className="memory-settings__heading">Chat preferences</h3>
      <div className="memory-settings__preference">
        <Form.Check
          type="switch"
          id="fresh-chat-default"
          aria-describedby="memory-fresh-help"
          label="Start new chats Fresh by default"
          checked={fresh === true}
          disabled={busy || fresh === undefined}
          onChange={(event) => {
            const value = event.target.checked;
            void run(async () => setFresh((await memoryService.setChatDefault(value)).fresh));
          }}
        />
        <p id="memory-fresh-help" className="settings-help-text">
          Fresh chats don’t use or add memories. Existing chats keep their setting.
        </p>
      </div>
      <div className="memory-settings__preference">
        <Form.Check
          type="switch"
          id="memory-learning-preference"
          aria-describedby="memory-learning-help"
          label="Learn from future conversations"
          checked={!!pref?.enabled}
          disabled={busy || !pref || (!pref.available && !pref.enabled)}
          onChange={(e) => {
            const enabled = e.target.checked;
            void run(async () => setPref(await memoryService.setLearning(enabled)));
          }}
        />
        <p id="memory-learning-help" className="settings-help-text">
          {historyOff && pref?.enabled && pref.available
            ? "Learning is paused until you turn conversation history back on."
            : "Learn from regular chats and calls. Turning this off keeps existing memories."}
        </p>
      </div>
      {pref && !pref.available && <p>Background learning is unavailable in this deployment.</p>}
      {children}
      <div className="memory-settings__section">
        <div className="memory-settings__summary">
          <div className="memory-settings__summary-copy">
            <h3>Learned memories</h3>
            <span>
              {historyOff
                ? "Turn on Reference conversation history to use learned memories."
                : "Check what GAIA learned, see the source, or correct a detail."}
            </span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || historySaving}
            aria-haspopup="dialog"
            onClick={() => void openReview()}
          >
            Review learned memories
          </Button>
        </div>
        {!historyOff && pref?.enabled && pref.available && (
          <>
            <Form.Label className="memory-settings__scope-label" htmlFor="organize-memory-scope">
              Prioritize pending memories
            </Form.Label>
            <div className="memory-settings__organize">
              <Form.Select
                id="organize-memory-scope"
                aria-label="Memory scope"
                value={projectId}
                disabled={busy}
                onChange={(event) => {
                  setError("");
                  setProjectId(event.target.value);
                  setOrganized(undefined);
                }}
              >
                <option value="">Personal</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </Form.Select>

              <Button
                size="sm"
                variant="outline-secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setOrganized(undefined);
                    const { queued } = await memoryService.organize(projectId || null);
                    setOrganized(
                      (projects.find((p) => p.id === projectId)?.name ?? "Personal") +
                        (queued
                          ? ` · ${queued} pending ${queued === 1 ? "memory" : "memories"} prioritized.`
                          : " · No pending memories."),
                    );
                  }, "Organizing requires background learning to be enabled for your account and server.")
                }
              >
                Organize now
              </Button>
            </div>
            {projectError && <p role="alert">Could not load projects.</p>}
          </>
        )}
        {!historyOff && pref?.enabled && organized && (
          <p className="settings-help-text" role="status">
            {organized}
          </p>
        )}
        {busy && !items && <Spinner size="sm" role="status" aria-label="Updating memory" />}
        {error && !items && <Alert variant="danger">{error}</Alert>}
        <Modal
          show={items !== undefined}
          onHide={closeReview}
          onEscapeKeyDown={(event) => {
            if (activeActionId) {
              event.preventDefault();
              if (!busy) cancelAction();
            }
          }}
          centered
          className={`settings-nested-modal memory-manager-modal memory-review-modal ${theme}`}
          backdropClassName="memory-manager-backdrop"
          aria-labelledby="learned-memory-title"
        >
          <Modal.Header closeButton={!busy}>
            <Modal.Title id="learned-memory-title">Learned memories</Modal.Title>
          </Modal.Header>
          <Modal.Body className="memory-manager__body">
            {error && <Alert variant="danger">{error}</Alert>}
            <div className="memory-manager__content" aria-busy={busy || opening}>
              {opening && (
                <div className="memory-settings__state" role="status">
                  <Spinner size="sm" /> Loading learned memories...
                </div>
              )}
              {error && !items?.length && (
                <Button variant="secondary" onClick={() => void openReview()}>
                  Retry
                </Button>
              )}
              {(historyOff || items?.length === 0) && !busy && !opening && !error && (
                <div className="memory-settings__state" role="status">
                  {cleared
                    ? "Saved and learned memories cleared."
                    : historyOff
                      ? "Learned memories are hidden while Reference conversation history is off."
                      : "No learned memories yet."}
                </div>
              )}
              {!historyOff &&
                items?.map((item) => (
                  <article key={item.id} className="memory-settings__evidence" aria-label={item.quote}>
                    <LearnedEvidence
                      item={item}
                      projectName={projects.find((project) => project.id === item.projectId)?.name}
                    />
                    <div className="memory-settings__learned-actions" hidden={activeActionId === item.id}>
                      {item.supersededAt == null && (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await memoryService.manageLearned(item.id, {
                                  pinned: !item.pinned,
                                });
                                setItems((rows) =>
                                  rows?.map((row) =>
                                    row.id === item.id ? { ...row, pinned: !item.pinned } : row,
                                  ),
                                );
                              })
                            }
                          >
                            {item.pinned ? "Unpin" : "Pin"}
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={(event) => {
                              inlineTrigger.current = event.currentTarget;
                              setForgetting(undefined);
                              setEdit({ id: item.id, text: item.quote });
                            }}
                          >
                            Correct
                          </Button>
                          {item.kind === "prospective" && item.state === "open" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                void run(async () => {
                                  await memoryService.manageLearned(item.id, {
                                    state: "completed",
                                  });
                                  await loadPage();
                                })
                              }
                            >
                              Mark completed
                            </Button>
                          )}
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline-danger"
                        disabled={busy}
                        onClick={(event) => {
                          inlineTrigger.current = event.currentTarget;
                          setEdit(undefined);
                          setForgetting(item.id);
                        }}
                      >
                        Forget
                      </Button>
                    </div>
                    {edit?.id === item.id && (
                      <div ref={inlinePanel} className="memory-settings__inline">
                        <Form.Control
                          aria-label="Corrected memory"
                          as="textarea"
                          rows={3}
                          autoFocus
                          disabled={busy}
                          aria-describedby="memory-correction-limit"
                          maxLength={1200}
                          value={edit.text}
                          onChange={(e) => setEdit({ id: item.id, text: e.target.value })}
                        />
                        <div id="memory-correction-limit">
                          <div className="memory-settings__limit">{edit.text.length} / 1,200</div>
                          {item.kind === "procedural" && item.state === "verified" && (
                            <p>After a correction, this procedure will need verification again.</p>
                          )}
                        </div>
                        <Button
                          size="sm"
                          disabled={
                            busy ||
                            !edit.text.trim() ||
                            edit.text.trim() === item.quote.trim() ||
                            edit.text.length > 1200
                          }
                          onClick={() =>
                            void run(async () => {
                              await memoryService.manageLearned(item.id, {
                                content: edit.text.trim(),
                              });
                              setEdit(undefined);
                              await loadPage();
                            })
                          }
                        >
                          Save correction
                        </Button>
                        <Button size="sm" disabled={busy} variant="secondary" onClick={cancelAction}>
                          Cancel
                        </Button>
                      </div>
                    )}
                    {forgetting === item.id && (
                      <div
                        ref={inlinePanel}
                        className="memory-settings__inline"
                        role="group"
                        aria-label="Forget this learned memory?"
                      >
                        <div>
                          This removes the current version and earlier versions. Other memories that rely on
                          the same evidence may also be removed. The original conversation stays in your history.
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          autoFocus
                          disabled={busy}
                          onClick={cancelAction}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await memoryService.forgetLearned(item.id);
                              setForgetting(undefined);
                              setItems([]);
                              setCursor(undefined);
                              await loadPage();
                            })
                          }
                        >
                          Confirm forget
                        </Button>
                      </div>
                    )}
                  </article>
                ))}
              {!historyOff && cursor && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void run(() => loadPage(cursor))}
                >
                  Load older learned memories
                </Button>
              )}
            </div>
          </Modal.Body>
          <Modal.Footer>
            {onRequestClear && !activeActionId && (
              <Button
                className="me-auto"
                size="sm"
                variant="outline-danger"
                disabled={busy || opening || cleared}
                onClick={() => onRequestClear(afterClear)}
              >
                Clear all memories
              </Button>
            )}
            {busy && <Spinner size="sm" role="status" aria-label="Updating learned memories" />}
            <Button variant="secondary" disabled={busy} onClick={closeReview}>
              Close
            </Button>
          </Modal.Footer>
        </Modal>
      </div>
    </div>
  );
}
