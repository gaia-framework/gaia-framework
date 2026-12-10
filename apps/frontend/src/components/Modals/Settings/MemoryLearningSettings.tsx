import { useEffect, useState } from "react";
import type {
  LearnedMemory,
  MemoryLearningPreference,
} from "@gaia-framework/browser-sdk";
import { Button, Form } from "react-bootstrap";
import { useServices } from "../../../hooks/useServices";

export function MemoryLearningSettings({
  children,
}: {
  children?: import("react").ReactNode;
}) {
  const { memoryService, projectsService } = useServices();
  const [pref, setPref] = useState<MemoryLearningPreference>();
  const [fresh, setFresh] = useState<boolean>();
  const [items, setItems] = useState<LearnedMemory[]>();
  const [edit, setEdit] = useState<{ id: string; text: string }>();
  const [organized, setOrganized] = useState<string>();
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectError, setProjectError] = useState(false);
  useEffect(() => {
    if (!pref?.enabled || !pref.available) return;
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
  }, [pref?.enabled, pref?.available, projectsService]);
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
    const page = await memoryService.listLearned(after);
    setItems((old) =>
      after
        ? [
            ...new Map(
              [...(old ?? []), ...page.memories].map((row) => [row.id, row]),
            ).values(),
          ]
        : page.memories,
    );
    setCursor(page.nextCursor);
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError("Could not complete the memory request.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="memory-settings__preferences">
      <h3 className="memory-settings__heading">Chat preferences</h3>
      <Form.Check
        type="switch"
        id="fresh-chat-default"
        aria-describedby="memory-fresh-help"
        label="Start new chats Fresh by default"
        checked={fresh === true}
        disabled={busy || fresh === undefined}
        onChange={(event) => {
          const value = event.target.checked;
          void run(async () =>
            setFresh((await memoryService.setChatDefault(value)).fresh),
          );
        }}
      />
      <p id="memory-fresh-help" className="settings-help-text">
        Fresh chats don’t use or add memories. Existing chats keep their
        setting.
      </p>
      <Form.Check
        type="switch"
        id="memory-learning-preference"
        aria-describedby="memory-learning-help"
        label="Learn from future conversations"
        checked={!!pref?.enabled}
        disabled={busy || !pref || (!pref.available && !pref.enabled)}
        onChange={(e) => {
          const enabled = e.target.checked;
          void run(async () =>
            setPref(await memoryService.setLearning(enabled)),
          );
        }}
      />
      <p id="memory-learning-help" className="settings-help-text">
        Learn from what you type or say in regular chats. Pausing keeps existing
        memories.
      </p>
      {pref && !pref.available && (
        <p>Background learning is unavailable in this deployment.</p>
      )}
      {children}
      <div className="memory-settings__section">
        <h3 className="memory-settings__heading">Learned memories</h3>
        {pref?.enabled && pref.available && (
          <>
            <p className="settings-help-text">
              Choose Personal or a project to process its pending memories
              first.
            </p>
            <Form.Label htmlFor="organize-memory-scope">
              Memory scope
            </Form.Label>
            <div className="memory-settings__organize">
              <Form.Select
                id="organize-memory-scope"
                aria-label="Memory scope"
                value={projectId}
                disabled={busy}
                onChange={(event) => {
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
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const { queued } = await memoryService.organize(
                      projectId || null,
                    );
                    setOrganized(
                      (projects.find((p) => p.id === projectId)?.name ??
                        "Personal") +
                        (queued
                          ? " · Pending memories prioritized: " + queued
                          : " · No pending memories."),
                    );
                  })
                }
              >
                Organize now
              </Button>
            </div>
            {projectError && <p role="alert">Could not load projects.</p>}
          </>
        )}
        {pref?.enabled && organized && (
          <p className="settings-help-text" role="status">
            {organized}
          </p>
        )}
        <Button
          size="sm"
          variant="outline-secondary"
          disabled={busy}
          aria-expanded={items !== undefined}
          aria-controls="learned-memory-list"
          onClick={() => {
            if (items !== undefined) {
              setItems(undefined);
              setCursor(undefined);
              setEdit(undefined);
            } else void run(() => loadPage());
          }}
        >
          {items === undefined
            ? "Review learned memories"
            : "Hide learned memories"}
        </Button>

        <div id="learned-memory-list">
          {items?.length === 0 && <p>No learned memories.</p>}
          {items?.map((item) => (
            <div key={item.id} className="mt-2 memory-settings__evidence">
              <strong>
                {item.kind.replace("_", " ")} · {item.state}
                {item.supersededAt ? " · earlier version" : ""}
                {item.pinned ? " · pinned" : ""}
              </strong>
              <div>{item.quote}</div>
              {item.verification && (
                <div>Owner’s verification · {item.verification}</div>
              )}
              <small>
                {new Date(item.observedAt).toLocaleString()} ·{" "}
                {item.projectId ? "Project" : "Personal"} ·{" "}
                {item.basis === "owner_correction"
                  ? "Owner correction"
                  : "Owner statement"}
                {" · "}
                <a
                  href={
                    "/conversations/" + encodeURIComponent(item.conversationId)
                  }
                >
                  Source conversation
                </a>
              </small>
              {item.support?.map((link, index) => (
                <div key={link.messageId + index}>
                  {link.role.replace("_", " ")} ·{" "}
                  {link.observedAt !== undefined &&
                    new Date(link.observedAt).toLocaleString() + " · "}
                  {link.quote} ·{" "}
                  <a
                    href={
                      "/conversations/" +
                      encodeURIComponent(link.conversationId)
                    }
                  >
                    Source conversation
                  </a>
                </div>
              ))}
              {item.actions?.map((a) => (
                <div key={a.resourceId}>
                  {a.kind.replace("_", " ")} · {a.status}
                  {a.deliveryStatus ? " · delivery " + a.deliveryStatus : ""}
                  {a.deliveryReceipt &&
                    " · " + new Date(a.deliveryReceipt.at).toLocaleString()}
                  {a.executionReceipt &&
                    " · last execution " +
                      a.executionReceipt.status +
                      " · " +
                      a.executionReceipt.at}
                </div>
              ))}
              {!item.supersededAt && (
                <>
                  <Button
                    variant="link"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await memoryService.manageLearned(item.id, {
                          pinned: !item.pinned,
                        });
                        await loadPage();
                      })
                    }
                  >
                    {item.pinned ? "Unpin" : "Pin"}
                  </Button>
                  <Button
                    variant="link"
                    disabled={busy}
                    onClick={() => setEdit({ id: item.id, text: item.quote })}
                  >
                    Correct
                  </Button>
                  {item.kind === "prospective" && item.state === "open" && (
                    <Button
                      variant="link"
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
              {edit?.id === item.id && (
                <div>
                  <Form.Control
                    aria-label="Corrected memory"
                    maxLength={1200}
                    value={edit.text}
                    onChange={(e) =>
                      setEdit({ id: item.id, text: e.target.value })
                    }
                  />
                  <Button
                    disabled={busy || !edit.text.trim()}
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
                  <Button variant="link" onClick={() => setEdit(undefined)}>
                    Cancel
                  </Button>
                </div>
              )}
              <Button
                variant="link"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await memoryService.forgetLearned(item.id);
                    setItems([]);
                    setCursor(undefined);
                    await loadPage();
                  })
                }
              >
                Forget
              </Button>
            </div>
          ))}
          {cursor && (
            <Button
              disabled={busy}
              onClick={() => void run(() => loadPage(cursor))}
            >
              Load older learned memories
            </Button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}
