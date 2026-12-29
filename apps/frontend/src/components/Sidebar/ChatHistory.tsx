import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-bootstrap';
import HistoryOutlinedIcon from '@mui/icons-material/HistoryOutlined';
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined';
import SearchIcon from '@mui/icons-material/Search';
import type { Conversation } from '@gaia-framework/browser-sdk';
import { useProjects } from '../../contexts/ProjectsContext';
import { useAssistant } from '../../hooks/useAssistant';
import { useConversation } from '../../hooks/useConversation';
import ItemList, { type ItemListProps } from './ItemList';
import Section from './Section';
import './ChatHistory.css';

type HistoryProps = Pick<ItemListProps,
  'activeItemId' | 'onSelect' | 'onRemove' | 'onEdit' | 'onMove' | 'onInspect' | 'onOpenIdentity' | 'generateClassNames'
> & { onNewChat: () => void };

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const shortTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function ActivityDate({ chat, duplicate }: Readonly<{ chat: Conversation; duplicate: boolean }>) {
  const time = chat.lastActivityAt ?? chat.createdAt;
  if (!time) return null;
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) return null;
  const now = new Date();
  const label = date.toDateString() === now.toDateString() ? shortTime.format(date)
    : date.getFullYear() === now.getFullYear() ? shortDate.format(date) : date.toLocaleDateString();
  const showTime = duplicate && date.toDateString() !== now.toDateString();
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>
    {showTime ? label + ' · ' + shortTime.format(date) : label}
  </time>;
}

export function ChatHistory({ onNewChat, ...actions }: HistoryProps) {
  const { conversations, setConversationPin, titleNumbers: numbers } = useConversation();
  const { assistants } = useAssistant();
  const { projects } = useProjects();
  const [pinnedExpanded, setPinnedExpanded] = useState(true);
  const [recentExpanded, setRecentExpanded] = useState(true);
  const [matchingPinsOpen, setMatchingPinsOpen] = useState(true);
  const [matchingRecentOpen, setMatchingRecentOpen] = useState(true);
  const [filter, setFilter] = useState('');
  const [pending, setPending] = useState(new Set<string>());
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState('');
  const [moved, setMoved] = useState<string>();
  const container = useRef<HTMLDivElement>(null);
  const query = filter.trim().toLocaleLowerCase();
  const setPinsOpen = query ? setMatchingPinsOpen : setPinnedExpanded;
  const setRecentOpen = query ? setMatchingRecentOpen : setRecentExpanded;

  const groups = useMemo(() => {
    const projectNames = new Map(projects.map(project => [project.id, project.name]));
    const assistantNames = new Map(assistants.map(assistant => [assistant.id, assistant.name]));
    const matches = conversations.map(chat => {
      const project = chat.projectId ? projectNames.get(chat.projectId) : undefined;
      const assistant = chat.assistantId ? assistantNames.get(chat.assistantId) : undefined;
      const detail = [chat.fresh && 'Fresh', project, assistant].filter(Boolean).join(' · ') || chat.model;
      const titleNumber = chat.id ? numbers?.get(chat.id) : undefined;
      const displayTitle = titleNumber ? chat.title + ' (' + titleNumber + ')' : chat.title;
      return { ...chat, detail, titleNumber, displayTitle };
    }).filter(chat => !query || [chat.displayTitle, chat.detail, chat.model].some(value => value?.toLocaleLowerCase().includes(query)));
    const pinned = matches.filter(chat => chat.pinnedAt).sort((a, b) =>
      Date.parse(b.pinnedAt!) - Date.parse(a.pinnedAt!) || String(a.id).localeCompare(String(b.id)));
    return { pinned, recent: matches.filter(chat => !chat.pinnedAt) };
  }, [conversations, assistants, projects, query, numbers]);

  useEffect(() => {
    if (!moved) return;
    const row = Array.from(container.current?.querySelectorAll<HTMLButtonElement>('[data-chat-id]') ?? [])
      .find(item => item.dataset.chatId === moved);
    if (!row) return;
    // Do not steal focus after the user moves to a different control during the request.
    if (document.activeElement === document.body || document.activeElement === row) row.focus();
  }, [moved]);

  const togglePin = async (id: string) => {
    const chat = conversations.find(item => item.id === id);
    if (!chat || !setConversationPin || pending.has(id)) return;
    setError(false);
    setMoved(undefined);
    setNotice('');
    setPending(current => new Set(current).add(id));
    try {
      await setConversationPin(chat);
      if (chat.pinnedAt) setRecentOpen(true);
      else setPinsOpen(true);
      const title = numbers?.has(id) ? chat.title + ' (' + numbers.get(id) + ')' : chat.title;
      setNotice(title + (chat.pinnedAt ? ' returned to recent chats.' : ' pinned.'));
      setMoved(id);
    } catch {
      setError(true);
    } finally {
      setPending(current => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const list = (name: string, items: typeof groups.recent) => (
    <ItemList {...actions} listName={name} items={items} pendingPins={pending} revealId={moved}
      onPin={setConversationPin ? id => void togglePin(id) : undefined}
      renderDetail={chat => (
        <div className="chat-history-detail">
          <span title={chat.model}>{chat.detail}</span>
          <ActivityDate chat={chat} duplicate={!!chat.titleNumber} />
        </div>
      )}
    />
  );

  return (
    <div className="chat-history" ref={container}>
      <span className="visually-hidden" role="status">{notice}</span>
      {error && <Alert variant="warning" dismissible onClose={() => setError(false)}>
        Couldn’t update the pin. Check the chat and try again.
      </Alert>}
      {(conversations.length > 0 || filter) && (
        <label className="chat-history-filter">
          <SearchIcon fontSize="small" />
          <input type="search" aria-label="Search chats" placeholder="Search chats" value={filter}
            onChange={event => {
              setMoved(undefined);
              setMatchingPinsOpen(true);
              setMatchingRecentOpen(true);
              setFilter(event.target.value);
            }} />
        </label>
      )}
      {query && !groups.recent.length && !groups.pinned.length && (
        <p className="chat-history-empty">No chats match your search.</p>
      )}
      {groups.pinned.length > 0 && (
        <Section title="Pinned" icon={<PushPinOutlinedIcon className="section-icon" />}
          isOpen={query ? matchingPinsOpen : pinnedExpanded} setIsOpen={setPinsOpen}>
          {list('Pinned chats', groups.pinned)}
        </Section>
      )}
      {(!query || groups.recent.length > 0) && <Section title="Recent chats" icon={<HistoryOutlinedIcon className="section-icon" />}
        addButtonLabel="New chat with settings" onAddButtonClick={onNewChat} isOpen={query ? matchingRecentOpen : recentExpanded} setIsOpen={setRecentOpen}>
        {groups.recent.length ? list('Recent chats', groups.recent) : (
          <p className="chat-history-empty">New chats will appear here.</p>
        )}
      </Section>}
    </div>
  );
}
