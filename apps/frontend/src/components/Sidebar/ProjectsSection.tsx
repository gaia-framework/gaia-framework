import { useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Conversation, Project } from '@gaia-framework/browser-sdk';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import AddIcon from '@mui/icons-material/Add';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { useProjects } from '../../contexts/ProjectsContext';
import { useConversation } from '../../hooks/useConversation';
import { useCreateProjectChat } from '../../pages/Projects/useCreateProjectChat';
import ProjectEditor from '../../pages/Projects/ProjectEditor';
import { useProjectListReloadHeight } from './useProjectListReloadHeight';
import '../../pages/Projects/Projects.css';

export default function ProjectsSection({
  onNavigate,
}: Readonly<{
  onNavigate: () => void;
}>) {
  const { projects, loading, error, refresh } = useProjects();
  const { conversations, activeConversationId } = useConversation();
  const [open, setOpen] = useState(true);
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const selectedChatId =
    pathname === `/conversations/${activeConversationId}`
      ? activeConversationId
      : null;
  const listId = useId();
  const waitingForProjects = loading && !error && projects.length === 0;
  const { listRef, previousHeight } = useProjectListReloadHeight(!waitingForProjects && !error);

  return (
    <>
      <section className="sidebar-section sidebar-projects">
        <div className="sidebar-section-heading">
          <Link
            className="section-header section-link"
            to="/projects"
            aria-current={pathname === '/projects' ? 'page' : undefined}
            onClick={onNavigate}
          >
            <FolderOutlinedIcon className="section-icon" />
            <span>Projects</span>
          </Link>
          <button
            className="sidebar-icon-button"
            type="button"
            aria-label="New project"
            title="New project"
            onClick={() => setCreating(true)}
          >
            <AddIcon fontSize="small" />
          </button>
          <button
            className="sidebar-icon-button"
            type="button"
            aria-label={open ? 'Collapse projects' : 'Expand projects'}
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
          >
            <ChevronRightIcon
              className={open ? 'project-chevron open' : 'project-chevron'}
            />
          </button>
        </div>
        <div
          ref={listRef}
          className="sidebar-project-list"
          id={listId}
          hidden={!open}
          style={waitingForProjects ? { minHeight: previousHeight } : undefined}
        >
          {waitingForProjects && (
            <p className="project-sidebar-status project-sidebar-loading" role="status">
              Loading projects…
            </p>
          )}
          {error && (
            <div className="project-sidebar-status project-sidebar-error">
              <span role="status">{loading ? 'Loading projects…' : 'Couldn’t load projects.'}</span>
              <button
                type="button"
                className="project-sidebar-retry"
                aria-label="Retry loading projects"
                disabled={loading}
                onClick={() => void refresh()}
              >
                Retry
              </button>
            </div>
          )}
          {!loading && !error && projects.length === 0 && (
            <p className="project-sidebar-status">
              Group related chats in a project.
            </p>
          )}
          {projects.map((project) => (
            <ProjectSidebarItem
              key={project.id}
              project={project}
              chats={conversations.filter(
                (chat) => chat.projectId === project.id,
              )}
              activeConversationId={selectedChatId}
              pathname={pathname}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      </section>
      {creating && (
        <ProjectEditor
          onClose={() => setCreating(false)}
          onSaved={(project) => {
            setCreating(false);
            navigate(`/projects/${project.id}`);
            onNavigate();
          }}
        />
      )}
    </>
  );
}

function ProjectSidebarItem({
  project,
  chats,
  activeConversationId,
  pathname,
  onNavigate,
}: Readonly<{
  project: Project;
  chats: Conversation[];
  activeConversationId: string | null;
  pathname: string;
  onNavigate: () => void;
}>) {
  const current = pathname === `/projects/${project.id}`;
  const containsActiveChat = chats.some(
    (chat) => chat.id === activeConversationId,
  );
  const [expanded, setExpanded] = useState<boolean>();
  const [visibleCount, setVisibleCount] = useState(5);
  const shownCount = Math.max(
    visibleCount,
    chats.findIndex((chat) => chat.id === activeConversationId) + 1,
  );
  const open = expanded ?? (current || containsActiveChat);
  const listId = useId();
  const { createProjectChat, canCreateChat } = useCreateProjectChat();
  const pending = useRef(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  async function newChat() {
    if (pending.current) return;
    pending.current = true;
    setCreating(true);
    setError('');
    try {
      await createProjectChat(project.id);
      setExpanded(true);
      onNavigate();
    } catch {
      setError('Couldn’t create a chat. Try again.');
    } finally {
      pending.current = false;
      setCreating(false);
    }
  }

  return (
    <div className="sidebar-project">
      <div className="sidebar-project-row">
        <Link
          to={`/projects/${project.id}`}
          onClick={onNavigate}
          aria-current={current ? 'page' : undefined}
          title={project.name}
        >
          <FolderOutlinedIcon fontSize="small" />
          <span>{project.name}</span>
        </Link>
        <button
          type="button"
          className="sidebar-icon-button"
          title={`New chat in ${project.name}`}
          aria-label={`New chat in ${project.name}`}
          disabled={creating || !canCreateChat}
          onClick={() => void newChat()}
        >
          <AddIcon fontSize="small" />
        </button>
        <button
          className="sidebar-icon-button"
          type="button"
          aria-label={`${open ? 'Collapse' : 'Expand'} ${project.name} chats`}
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setExpanded(!open)}
        >
          <ChevronRightIcon
            className={open ? 'project-chevron open' : 'project-chevron'}
          />
        </button>
      </div>
      {error && <p className="project-sidebar-status" role="alert">{error}</p>}
      <div id={listId} className="sidebar-project-chats" hidden={!open}>
        {chats.slice(0, shownCount).map((chat) => (
          <Link
            className="project-chat-link"
            key={chat.id}
            to={`/conversations/${chat.id}`}
            onClick={onNavigate}
            aria-current={activeConversationId === chat.id ? 'page' : undefined}
          >
            <span>{chat.title}</span>
            {chat.hasUnread && (
              <span
                className="unread-indicator"
                aria-label="Unread conversation"
              />
            )}
          </Link>
        ))}
        {chats.length === 0 && (
          <span className="project-sidebar-empty">No chats yet</span>
        )}
        {chats.length > shownCount && (
          <button
            type="button"
            className="project-chat-link project-more-chats"
            aria-label={`Load more chats in ${project.name}`}
            onClick={() =>
              setVisibleCount(Math.min(shownCount + 5, chats.length))
            }
          >
            Load more
          </button>
        )}
      </div>
    </div>
  );
}
