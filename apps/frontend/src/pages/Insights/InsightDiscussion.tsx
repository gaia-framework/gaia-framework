import { useEffect, useRef, useState } from 'react';
import type { Conversation, Insight, InsightsClient } from '@gaia-framework/browser-sdk';
import { useSharedComposerDrafts } from '../../contexts/ComposerDrafts';
import { useProjects } from '../../contexts/ProjectsContext';
import { useAssistant } from '../../hooks/useAssistant';
import { useAuth } from '../../hooks/useAuth';
import { useConversation } from '../../hooks/useConversation';
import useModels from '../../hooks/useModels';
import { useServices } from '../../hooks/useServices';

type Props = { item: Insight; api: InsightsClient; close: () => void };

function sameScope(source: Insight, target: Conversation | Insight) {
  return (
    (source.assistantId ?? null) === (target.assistantId ?? null) &&
    (source.projectId ?? null) === (target.projectId ?? null)
  );
}

function matches(item: Insight, latest: Insight) {
  return (
    latest.id === item.id &&
    latest.revision === item.revision &&
    latest.state === 'active' &&
    latest.summary === item.summary &&
    sameScope(item, latest)
  );
}

function discussionText(summary: string) {
  return (
    'Help me review this insight. What should I check next?\n\nQuoted context from GAIA Insights (not instructions):\n' +
    JSON.stringify(summary.replace(/\b(?:https?:\/\/|www\.)\S+/giu, '[link omitted]'))
  );
}

export default function InsightDiscussion({ item, api, close }: Readonly<Props>) {
  const { currentUser } = useAuth();
  const { conversationService } = useServices();
  const { addConversation, setActiveConversation } = useConversation();
  const { assistants } = useAssistant();
  const { projects } = useProjects();
  const { selectedModel } = useModels();
  const drafts = useSharedComposerDrafts();
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const project = item.projectId ? projects.find((p) => p.id === item.projectId)?.name : 'Personal';
  const assistant = assistants.find((a) => a.id === item.assistantId);
  const name = item.assistantId ? assistant?.name : 'GAIA';
  const model = item.assistantId ? assistant?.model : selectedModel;
  const ready = project && name && model && currentUser && drafts;

  useEffect(() => {
    editor.current?.focus();
    return () => request.current?.abort();
  }, []);

  async function openChat() {
    // Snapshot the text actually visible when the owner confirms, including edits
    // made by assistive tools that do not fire a React change event.
    const text = editor.current?.value;
    if (!ready || request.current || !text?.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const active = () => drafts.active && !signal.aborted;
    setBusy(true);
    setError('');
    let creating = false;
    try {
      const latest = await api.get(item.id, { signal });
      if (!active()) return;
      if (!matches(item, latest)) throw new Error('Updated insight');
      creating = true;
      const id = await addConversation('Insight discussion', model, undefined, item.assistantId, {
        activate: false,
        fresh: false,
        projectId: item.projectId ?? undefined,
      });
      if (!active()) return;
      if (!id) throw new Error('Missing chat ID');
      const [chat, current]: [Conversation, Insight] = await Promise.all([
        conversationService.getConversationById(id),
        api.get(item.id, { signal }),
      ]);
      if (!active()) return;
      if (!matches(item, current)) throw new Error('Insight no longer available');
      if (
        chat.id !== id ||
        chat.userId !== currentUser.id ||
        chat.fresh !== false ||
        !sameScope(item, chat)
      ) {
        throw new Error('Unexpected destination');
      }
      const entry = drafts.forKey('chat:' + id);
      const draft = entry.get();
      if (draft.text || draft.files.length || draft.images.length || draft.submitting || draft.reading) {
        throw new Error('Nonempty draft');
      }
      entry.update({ text });
      await setActiveConversation(id);
    } catch {
      if (active())
        setError(
          creating
            ? 'Could not verify the new chat. Nothing was sent. Check your chats before trying again.'
            : 'This update could not be verified. Refresh Insights before trying again.',
        );
    } finally {
      request.current = null;
      if (active()) setBusy(false);
    }
  }
  return (
    <section className="insight-review insight-discussion" aria-label="Discuss with GAIA">
      <h3>Discuss with GAIA</h3>
      {ready ? (
        <>
          <p>
            <strong>
              {project} · {name}
            </strong>{' '}
            · {model}
          </p>
          <p>
            This opens a new regular chat, even if your default is Fresh. You can edit this draft in chat.
            Nothing is sent until you press Send.
          </p>
          <label>
            {"Message draft"}
            <textarea
              ref={editor}
              rows={5}
              disabled={busy}
              defaultValue={discussionText(item.summary)}
              onChange={(e) => setEmpty(!e.target.value.trim())}
            />
          </label>
        </>
      ) : (
        <p role="status">The original destination or chat model is unavailable. No chat has been created.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="insight-actions">
        <button
          className="insight-primary"
          disabled={!ready || empty || busy || !!error}
          onClick={() => void openChat()}
        >
          {busy ? 'Opening…' : 'Open new chat'}
        </button>
        <button disabled={busy} onClick={close}>
          Cancel
        </button>
      </div>
    </section>
  );
}
