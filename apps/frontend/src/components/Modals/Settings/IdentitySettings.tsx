import { FiCpu } from 'react-icons/fi';
import { useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Tab, Tabs } from 'react-bootstrap';
import type {
  AdaptiveIdentityMode,
  AdaptiveIdentitySettings,
  IdentityJournalRecord,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';

import { IdentityJournalActions } from './IdentityJournalActions';
import { IdentityJournalFilters, initialFilters, useJournalFilter } from './IdentityJournalFilters';
import { IdentityChoicePicker } from './IdentityChoicePicker';
import { IdentityChanges } from './IdentityChanges';
import { IdentityWorkerStatus } from './IdentityWorkerStatus';
import { IdentityDialogHeader } from './IdentityDialogHeader';
import { IdentityEvidenceDialog, type InspectedEntry } from './IdentityEvidenceDialog';
import { IdentityRemovalDialog } from './IdentityRemovalDialog';

export default function IdentitySettings({
  assistantId,
  assistantName,
  initialProjectId,
  freshChat,
  initialView = 'overview',
  onNavigate,
}: Readonly<{
  assistantId?: string;
  assistantName?: string;
  initialProjectId?: string;
  freshChat?: boolean;
  initialView?: string;
  onNavigate?: (view: string, destination: string) => void;
}>) {
  const { memoryService, projectsService, assistantService } = useServices();
  const [resolvedName, setResolvedName] = useState(assistantName);
  useEffect(() => {
    setResolvedName(assistantName);
    if (!assistantId || assistantName) return;
    let current = true;
    assistantService
      .getAssistant(assistantId)
      .then((assistant) => {
        if (current) setResolvedName(assistant.name);
      })
      .catch(() => {
        /* Journal management remains available even if the name cannot load. */
      });
    return () => {
      current = false;
    };
  }, [assistantId, assistantName, assistantService]);
  const api = useMemo(() => memoryService.identity(assistantId), [memoryService, assistantId]);
  const [settings, setSettings] = useState<AdaptiveIdentitySettings>();
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [destination, setDestination] = useState(initialProjectId ?? '');
  const [fields, setFields] = useState(initialFilters);
  const [view, setView] = useState(initialView);
  useEffect(() => {
    setDestination(initialProjectId ?? '');
    setView(initialView);
  }, [assistantId, initialProjectId, initialView]);
  const [share, setShare] = useState<IdentityJournalRecord>();
  const [snapshot, setSnapshot] = useState<{
    filter: ReturnType<typeof useJournalFilter>;
    latest?: IdentityJournalRecord;
    entries: IdentityJournalRecord[];
    traits: IdentityJournalRecord[];
    cursor?: string;
  }>();
  const [changesVersion, setChangesVersion] = useState(0);
  const [inspected, setInspected] = useState<InspectedEntry>();
  const [trail, setTrail] = useState<NonNullable<typeof inspected>[]>([]);
  const [edit, setEdit] = useState<IdentityJournalRecord>();
  const [draft, setDraft] = useState('');
  const [deletion, setDeletion] = useState<'all' | IdentityJournalRecord>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const inspection = useRef(0);
  const filter = useJournalFilter(fields, destination);
  const current = snapshot?.filter === filter ? snapshot : undefined;
  const { latest, entries = [], traits = [], cursor } = current ?? {};
  const projectId = destination && destination !== 'personal' ? destination : undefined;
  const destinationName = (id: string | null) =>
    id ? (projects.find((project) => project.id === id)?.name ?? 'Project') : 'Personal';

  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const [config, page, profile, reflections] = await Promise.all([
        api.settings(),
        api.journal(filter),
        api.profile(projectId),
        api.journal({ projectId: projectId ?? null, kind: 'reflection', limit: 1 }),
      ]);
      if (sequence.current !== version) return;
      setSettings(config);
      setSnapshot({
        filter,
        latest: reflections.entries[0],
        entries: page.entries,
        cursor: page.nextCursor,
        traits: profile.entries,
      });
      setError('');
    } catch {
      if (sequence.current === version) {
        setSnapshot(undefined);
        setError('Could not load the identity journal.');
      }
    }
  }, [api, filter, projectId]);

  const refreshCurrent = useRef(refresh);
  useLayoutEffect(() => {
    refreshCurrent.current = refresh;
  }, [refresh]);
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);
  useEffect(() => {
    const abort = new AbortController();
    projectsService
      .list({ signal: abort.signal })
      .then((rows) => {
        if (!abort.signal.aborted) setProjects(rows);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Could not load projects.');
      });
    return () => abort.abort();
  }, [projectsService]);

  useEffect(() => {
    if (view !== 'overview') return;
    const abort = new AbortController();
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      void api
        .settings()
        .then((config) => {
          if (!abort.signal.aborted)
            setSettings((current) => current && { ...current, worker: config.worker });
        })
        .catch(() => {
          /* Keep the last reported heartbeat visible. */
        });
    };
    const timer = window.setInterval(resume, 60_000);
    window.addEventListener('focus', resume);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', resume);
    };
  }, [api, view]);

  async function perform(action: () => Promise<unknown>, reload = true) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (reload) {
        setSnapshot(undefined);
        setChangesVersion((version) => version + 1);
        await refreshCurrent.current();
      }
    } catch {
      setError('The operation could not be completed. Refresh and try again.');
    } finally {
      setBusy(false);
    }
  }

  const inspect = (id: string, related = false) =>
    perform(async () => {
      const request = ++inspection.current;
      const [detail, revisions] = await Promise.all([api.detail(id), api.revisions(id)]);
      if (request !== inspection.current) return;
      if (related && inspected) setTrail((previous) => [...previous, inspected]);
      else setTrail([]);
      setInspected({ ...detail, revisions: revisions.entries });
    }, false);
  const summary = assistantId ? 'Assistant identity' : 'GAIA Identity';
  return (
    <section aria-label={summary} className="identity-workspace">
      <header className="workspace-page-header identity-heading">
        <div className="workspace-heading">
          <span className="workspace-heading__icon" aria-hidden="true"><FiCpu /></span>
          <div>
            <h1 tabIndex={-1}>{resolvedName ? resolvedName + ' identity' : summary}</h1>
            <p>
              Experiences, reflections, and the tendencies that shape how{' '}
              {resolvedName ?? (assistantId ? 'this Assistant' : 'GAIA')} responds.
            </p>
          </div>
        </div>
        {settings && (
          <span className="identity-mode-tag">
            {settings.mode === 'learn'
              ? 'Recall and form new memories'
              : settings.mode === 'use'
                ? 'Recall only'
                : 'Identity off'}
          </span>
        )}
      </header>
      {!settings && !error && <p role="status">Loading identity…</p>}
      {freshChat && (
        <p role="note">
          This is a Fresh chat. You can review the journal here, but this chat does not use or contribute to
          it.
        </p>
      )}
      {error && (
        <Alert variant="danger">
          {error}{' '}
          <Button variant="link" onClick={() => void refresh()}>
            Refresh
          </Button>
        </Alert>
      )}
      {settings && (
        <>
          <Form.Group controlId="identity-destination" className="identity-destination">
            <IdentityChoicePicker
              id="identity-destination"
              label="Destination"
              value={destination}
              choices={[
                { value: '', label: view === 'journal' ? 'All destinations' : 'General profile' },
                ...(view === 'journal' ? [{ value: 'personal', label: 'Personal' }] : []),
                ...projects.map((project) => ({ value: project.id, label: project.name })),
              ]}
              onChange={(next) => {
                setDestination(next);
                onNavigate?.(view, next);
              }}
            />
          </Form.Group>
          <div role="status">{notice}</div>
          <Tabs
            activeKey={view}
            onSelect={(selected) => {
              if (!selected) return;
              const scope = selected !== 'journal' && destination === 'personal' ? '' : destination;
              setDestination(scope);
              setView(selected);
              onNavigate?.(selected, scope);
            }}
            className="identity-tabs"
            mountOnEnter
            unmountOnExit
          >
            <Tab eventKey="overview" title="Overview">
              <div className="identity-grid">
                <div className="identity-stream">
                  <section className="identity-group">
                    <h2>Current tendencies</h2>
                    <p className="identity-hint">Patterns supported by the journal for this destination.</p>
                    {traits.length === 0 && <p>No supported tendencies yet.</p>}
                    {traits.map((item) => (
                      <article className="identity-trait" key={item.id}>
                        <span className="identity-kicker">{item.kind}</span>
                        <p>{item.content}</p>
                        <Button variant="link" onClick={() => void inspect(item.id)}>
                          Why?
                        </Button>
                      </article>
                    ))}
                  </section>
                  <section className="identity-group">
                    <h2>{projectId ? 'Latest project reflection' : 'Latest Personal reflection'}</h2>
                    {latest ? (
                      <article className="identity-trait">
                        <small>{new Date(latest.recordedAt).toLocaleString()}</small>
                        <p>{latest.content}</p>
                        <Button variant="link" onClick={() => void inspect(latest.id)}>
                          View supporting experience
                        </Button>
                      </article>
                    ) : (
                      <p className="identity-empty">No reflection recorded in this destination yet.</p>
                    )}
                  </section>
                </div>
                <aside className="identity-controls">
                  <h2>Identity settings</h2>
                  <Form.Group className="mb-3" controlId="identity-mode">
                    <IdentityChoicePicker
                      id="identity-mode"
                      label="Adaptive Identity"
                      value={settings.mode}
                      disabled={busy}
                      choices={[
                        { value: 'off', label: 'Off' },
                        { value: 'use', label: 'Recall only', disabled: !settings.available },
                        {
                          value: 'learn',
                          label: 'Recall and form new memories',
                          disabled: !settings.available,
                        },
                      ]}
                      onChange={(next) =>
                        void perform(() => api.setMode(next as AdaptiveIdentityMode, settings.revision))
                      }
                    />
                    <Form.Text>
                      {!settings.available
                        ? 'Adaptive Identity is unavailable on this server.'
                        : settings.mode === 'learn' && !settings.learningAvailable
                          ? 'Check conversation learning, history, and the deployment reflection model to enable learning.'
                          : settings.mode === 'learn'
                            ? 'Use the journal and add reflections from eligible chats and calls. Fresh conversations are excluded.'
                            : settings.mode === 'use'
                              ? 'Use existing journal entries in eligible conversations. New conversations add nothing.'
                              : 'Keep the journal for review. Conversations do not use it or add new entries.'}
                    </Form.Text>
                  </Form.Group>
                  {settings.conversationLearningEnabled === false && (
                    <p>Learning from conversations is paused in Memory settings.</p>
                  )}
                  {settings.historyEnabled === false && (
                    <p>Turn on chat history to allow background reflection.</p>
                  )}
                  {settings.reflectionConfigured === false && (
                    <p>The server has no reflection model configured.</p>
                  )}
                  <IdentityWorkerStatus
                    worker={settings.worker}
                    refresh={() => void perform(refresh, false)}
                    busy={busy}
                  />
                  {settings.shadow && <p>The server is evaluating reflections without saving new entries.</p>}
                  <p>
                    Voice can contribute when the call provides finalized caller speech. Fresh chats and calls
                    never contribute.
                  </p>
                  {settings.voiceRoutes && (
                    <details className="mb-3">
                      <summary>Voice support by connection</summary>
                      <p>
                        These capabilities apply to eligible calls when the relevant identity settings are
                        enabled.
                      </p>
                      <ul>
                        {Object.entries(settings.voiceRoutes).map(([route, flags]) => {
                          const features = [
                            flags.profile && 'uses the profile',
                            flags.selfMemoryTools && 'offers journal tools',
                            flags.learnsFromFinalSpeech && 'can learn from finalized speech',
                          ].filter(Boolean);
                          const title =
                            route === 'managed'
                              ? 'Managed call'
                              : route === 'gateway'
                                ? 'Gateway call'
                                : 'Direct provider connection';
                          return (
                            <li key={route}>
                              <strong>{title}</strong> ·{' '}
                              {features.length ? features.join(', ') : 'No adaptive identity support'}
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  )}

                  <Button
                    variant="outline-secondary"
                    disabled={busy || !settings.learningAvailable || settings.mode !== 'learn'}
                    onClick={() =>
                      void perform(async () => {
                        const result = await api.reflect(projectId ?? null);
                        setNotice(
                          result.queued
                            ? result.queued + ' pending for reflection.'
                            : 'No pending experiences in this destination.',
                        );
                      })
                    }
                  >
                    Reflect now · {destinationName(projectId ?? null)}
                  </Button>
                  <details className="identity-authored">
                    <summary>Authored personality</summary>
                    <p>
                      {assistantId
                        ? 'Use the Assistant editor to change its starting personality.'
                        : 'The deployment defines GAIA’s starting personality.'}
                    </p>
                  </details>
                </aside>
              </div>
            </Tab>
            <Tab eventKey="journal" title="Journal">
              <IdentityJournalFilters value={fields} update={setFields} />
              {!current && !error && (
                <p role="status" className="mt-3">
                  Loading journal…
                </p>
              )}
              {current && !entries.length && <p className="mt-3">No matching journal entries.</p>}
              {entries.map((item) => (
                <article key={item.id} className="identity-journal-card">
                  <small>
                    {item.kind} · {destinationName(item.projectId)} ·{' '}
                    {new Date(item.occurredAt).toLocaleDateString()}
                    {item.pinned && ' · Pinned'}
                    {item.retired && ' · Retired'}
                  </small>
                  <p className="my-2">{item.content}</p>
                  <p className="small text-body-secondary">
                    {item.author === 'owner'
                      ? 'Owner edit'
                      : item.author === 'shared'
                        ? 'Shared lesson'
                        : 'Identity journal'}{' '}
                    · Experienced {new Date(item.occurredAt).toLocaleString()} · Recorded{' '}
                    {new Date(item.recordedAt).toLocaleString()}
                  </p>
                  <IdentityJournalActions
                    busy={busy}
                    pinned={item.pinned}
                    retired={item.retired}
                    inspect={() => void inspect(item.id)}
                    correct={() => {
                      setEdit(item);
                      setDraft(item.content);
                    }}
                    togglePin={() =>
                      void perform(() => api.edit(item.id, { revision: item.revision, pinned: !item.pinned }))
                    }
                    toggleRetired={() =>
                      void perform(() =>
                        api.edit(item.id, { revision: item.revision, retired: !item.retired }),
                      )
                    }
                    share={
                      assistantId && item.kind === 'lesson' && !item.retired
                        ? () => setShare(item)
                        : undefined
                    }
                    forget={() => setDeletion(item)}
                  />
                </article>
              ))}
              {cursor && (
                <Button
                  variant="link"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      const version = sequence.current;
                      const page = await api.journal({ ...filter, cursor });
                      if (sequence.current === version) {
                        setSnapshot((previous) =>
                          previous?.filter === filter
                            ? {
                                ...previous,
                                entries: [...previous.entries, ...page.entries],
                                cursor: page.nextCursor,
                              }
                            : previous,
                        );
                      }
                    }, false)
                  }
                >
                  Load more
                </Button>
              )}
              <Button variant="outline-danger" className="mt-3" onClick={() => setDeletion('all')}>
                Reset journal
              </Button>
            </Tab>
            <Tab eventKey="changes" title="Changes">
              <IdentityChanges
                key={(projectId ?? 'general') + ':' + changesVersion}
                projectId={projectId}
                load={api.changes}
                inspect={inspect}
              />
            </Tab>
          </Tabs>
        </>
      )}
      <Modal className="identity-dialog" show={!!share} onHide={() => setShare(undefined)} centered>
        <IdentityDialogHeader title="Share lesson with GAIA?" onClose={() => setShare(undefined)} />
        <Modal.Body>
          {share && (
            <>
              <p>
                Built-in GAIA will receive this lesson in <strong>{destinationName(share.projectId)}</strong>.
              </p>
              <blockquote>{share.content}</blockquote>
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShare(undefined)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              share &&
              void perform(async () => {
                await api.share(share.id, share.revision);
                setShare(undefined);
                setNotice('Lesson shared with GAIA in its original destination.');
              })
            }
          >
            Share lesson
          </Button>
        </Modal.Footer>
      </Modal>
      <IdentityEvidenceDialog
        detail={inspected}
        busy={busy}
        canGoBack={trail.length > 0}
        onBack={() => {
          inspection.current++;
          setInspected(trail[trail.length - 1]);
          setTrail((previous) => previous.slice(0, -1));
        }}
        onInspect={(id) => void inspect(id, true)}
        error={error}
        onClose={() => {
          inspection.current++;
          setInspected(undefined);
        }}
      />
      <Modal className="identity-dialog" show={!!edit} onHide={() => setEdit(undefined)} centered>
        <IdentityDialogHeader title="Correct entry" onClose={() => setEdit(undefined)} />
        <Modal.Body>
          <Form.Control
            as="textarea"
            aria-label="Corrected wording"
            value={draft}
            maxLength={800}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Modal.Body>
        <Modal.Footer>
          <Button
            disabled={busy || !draft.trim()}
            onClick={() =>
              edit &&
              void perform(async () => {
                await api.edit(edit.id, { revision: edit.revision, content: draft.trim() });
                setEdit(undefined);
              })
            }
          >
            Save correction
          </Button>
        </Modal.Footer>
      </Modal>
      {deletion && (
        <IdentityRemovalDialog
          key={deletion === 'all' ? 'all' : deletion.id}
          target={deletion}
          name={resolvedName ?? summary}
          destination={deletion === 'all' ? '' : destinationName(deletion.projectId)}
          busy={busy}
          load={api.impact}
          cancel={() => setDeletion(undefined)}
          confirm={() =>
            void perform(async () => {
              if (deletion === 'all') await api.reset();
              else await api.forget(deletion.id, deletion.revision);
              setDeletion(undefined);
            })
          }
        />
      )}
    </section>
  );
}
