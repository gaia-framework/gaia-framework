import { useContext, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FiCalendar, FiEdit3 } from 'react-icons/fi';
import { useComposerDraft, useSharedComposerDrafts } from '../../../contexts/ComposerDrafts';
import { ConversationContext } from '../../../contexts/ConversationContext';
import { useServices } from '../../../hooks/useServices';
import { createTaskFromForm, initialTaskForm } from '../../../pages/Tasks/taskPresentation';
import type { ConnectedProps } from './ConnectedBlock';

function itemText({ label, value, detail }: ConnectedProps['items'][number]) {
  return [label, value, detail].map(text => text.trim()).filter(Boolean).join(' — ');
}

export function ConnectedActions({ action, label, value, items }: ConnectedProps) {
  const { conversationId } = useParams();
  // Only the renderer classifies the original action. Resolved input is always data.
  const reminders = action === 'reminder';
  const title = label || (reminders ? 'Suggested reminders' : 'Suggested message');
  // Preserve item positions even when an interpolated field becomes empty.
  const lines = items.map(itemText);
  const prompt = [value.trim(), ...lines].filter(Boolean).join('\n');
  return (
    <section className="answer-connected" aria-label={title}>
      <h4>{title}</h4>
      {reminders
        ? <ReminderReview messages={lines} />
        : <MessageReview key={JSON.stringify([conversationId, prompt])} prompt={prompt} />}
    </section>
  );
}

function MessageReview({ prompt }: Readonly<{ prompt: string }>) {
  const [review, setReview] = useState(false);
  const [added, setAdded] = useState(false);
  const { conversationId } = useParams();
  const active = useContext(ConversationContext)?.activeConversationId;
  const shared = useSharedComposerDrafts();
  if (!shared || !conversationId || conversationId !== active || !prompt) {
    return <small>Open the original conversation to prepare a message.</small>;
  }

  if (review) return <DraftReview conversationId={conversationId} prompt={prompt}
    close={inserted => { setAdded(inserted); setReview(false); }} />;

  return (
    <div className="connected-row">
      <button type="button" className="connected-primary" onClick={() => setReview(true)}>
        <FiEdit3 aria-hidden /> Review message
      </button>
      {added && <small role="status">Added to your draft. Review it in chat before sending.</small>}
    </div>
  );
}

function DraftReview({ conversationId, prompt, close }: Readonly<{
  conversationId: string; prompt: string; close: (inserted: boolean) => void;
}>) {
  const { entry, store, draft } = useComposerDraft('chat:' + conversationId);
  const occupied = (current: typeof draft) =>
    !!(current.text || current.files.length || current.images.length || current.submitting || current.reading);
  const insert = () => {
    if (!store.active || occupied(entry.get())) return;
    // Keep all submission, tool selection and approvals in the existing composer.
    entry.update({ text: prompt });
    close(true);
  };
  return (
    <div className="connected-review">
      <strong>Suggested message</strong>
      <div className="connected-message" dir="auto">{prompt}</div>
      <small>
        {occupied(draft)
          ? 'Finish or clear your current draft and attachments first.'
          : 'You can edit this in chat. Nothing is sent until you send it.'}
      </small>
      <div className="connected-row">
        <button type="button" className="connected-primary" disabled={occupied(draft)} onClick={insert}>
          Add to composer
        </button>
        <button type="button" onClick={() => close(false)}>Cancel</button>
      </div>
    </div>
  );
}

function ReminderReview({ messages }: Readonly<{ messages: string[] }>) {
  const [review, setReview] = useState<boolean>();
  const id = useId();
  return (
    <>
      <button type="button" className="connected-primary" aria-expanded={!!review} aria-controls={id}
        onClick={() => setReview(!review)}>
        <FiCalendar aria-hidden /> {review ? 'Hide reminders' : 'Review reminders'}
      </button>
      <div id={id} hidden={!review}>
        <div className="connected-review">
          <small>Each reminder sends a one-time message in a dedicated GAIA conversation. No AI task will run.</small>
          {review !== undefined && messages.map((text, i) => <Reminder key={i} initialText={text} />)}
          <Link to="/tasks?view=all">View scheduled tasks</Link>
        </div>
      </div>
    </>
  );
}

function Reminder({ initialText }: Readonly<{ initialText: string }>) {
  const { tasksService } = useServices();
  const [defaults] = useState(() => initialTaskForm());
  const [edited, setEdited] = useState<string>();
  const text = edited ?? initialText;
  const [time, setTime] = useState('');
  const [status, setStatus] = useState<'ready' | 'saving' | 'saved' | 'unknown'>('ready');
  const lock = useRef(false);
  const valid = () => !!text.trim() && new Date(time).getTime() > Date.now();

  async function save() {
    if (lock.current || !valid()) return;
    lock.current = true;
    // Freeze the reviewed text through pending, saved and uncertain outcomes.
    setEdited(text);
    setStatus('saving');
    try {
      const input = createTaskFromForm({ ...defaults, kind: 'message', text, localDateTime: time });
      await tasksService.create(input);
      setStatus('saved');
    } catch {
      // A transport failure may happen after the task was created. Never replay it automatically.
      setStatus('unknown');
    }
  }

  if (status === 'saved') return <p role="status">Reminder saved · {text}</p>;
  if (status === 'unknown') return <p role="alert">Couldn’t confirm “{text}”. Check scheduled tasks before trying again.</p>;
  return (
    <fieldset disabled={status === 'saving'} className="connected-reminder">
      <label>{"Reminder message"}
        <textarea value={text} rows={2} autoComplete="off" onChange={event => setEdited(event.target.value)} />
      </label>
      <div className="connected-row">
        <label>Date and time ({defaults.timezone})
          <input type="datetime-local" value={time} onChange={event => setTime(event.target.value)} />
        </label>
        <button type="button" className="connected-primary" disabled={!valid()} onClick={() => void save()}>
          {status === 'saving' ? 'Saving…' : 'Save reminder'}
        </button>
      </div>
      {time && new Date(time).getTime() <= Date.now() && <small role="alert">Choose a future date and time.</small>}
    </fieldset>
  );
}
