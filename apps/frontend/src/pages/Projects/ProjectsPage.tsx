import { FiArrowLeft, FiArrowUpRight, FiFolder, FiSearch } from 'react-icons/fi';
import { useRef, useState } from 'react';
import { Alert, Button, ButtonGroup, Dropdown, Form, Modal, Spinner, Tabs, Tab } from 'react-bootstrap';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Assistant, Project, Conversation } from '@gaia-framework/browser-sdk';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import ProjectPinButton from './ProjectPinButton';
import AddIcon from '@mui/icons-material/Add';
import { useProjects } from '../../contexts/ProjectsContext';
import { useConversation } from '../../hooks/useConversation';
import { useTheme } from '../../hooks/useTheme';
import { useCreateProjectChat } from './useCreateProjectChat';
import ProjectEditor from './ProjectEditor';
import MoveConversationDialog from './MoveConversationDialog';
import './Projects.css';
import { useAssistant } from '../../hooks/useAssistant';
import { useServices } from '../../hooks/useServices';
import KnowledgeImports from '../../components/FileUpload/KnowledgeImports';
import MemorySettings from '../../components/Modals/Settings/MemorySettings';

export default function ProjectsPage() {
  const { projectId } = useParams();
  return <ProjectWorkspace key={projectId ?? 'all'} projectId={projectId} />;
}

function ProjectWorkspace({ projectId }: Readonly<{ projectId?: string }>) {
  const { projects, loading, error, refresh, remove } = useProjects();
  const { conversations } = useConversation();
  const { assistants } = useAssistant();
  const { createProjectChat, canCreateChat } = useCreateProjectChat();
  const { embeddingService } = useServices();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [editor, setEditor] = useState<Project | 'new' | null>(null);
  const [moving, setMoving] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const mutationPending = useRef(false);
  const [actionError, setActionError] = useState('');
  const [search, setSearch] = useState('');
  const project = projects.find((item) => item.id === projectId);
  const defaultAssistant = assistants.find(item => item.id === project?.defaultAssistantId);
  const loadingFirstProjects = loading && projects.length === 0;
  const visibleProjects = projects.filter((item) =>
    item.name.toLowerCase().includes(search.toLowerCase()),
  );
  const projectChats = conversations.filter(
    (chat) => chat.projectId === projectId,
  );
  const chats = projectChats.filter((chat) =>
    chat.title.toLowerCase().includes(search.toLowerCase()),
  );

  async function newChat(assistant?: Assistant | null) {
    if (!project || mutationPending.current) return;
    mutationPending.current = true;
    setBusy(true);
    setActionError('');

    try {
      await createProjectChat(project.id, assistant);
    } catch (failure) {
      setActionError(
        failure instanceof Error ? failure.message : 'Unable to create chat.',
      );
    } finally {
      mutationPending.current = false;
      setBusy(false);
    }
  }

  async function deleteProject() {
    if (!project || mutationPending.current) return;
    mutationPending.current = true;
    setBusy(true);
    setActionError('');

    try {
      await remove(project);
      navigate('/projects');
    } catch (failure) {
      setActionError(
        failure instanceof Error
          ? failure.message
          : 'Unable to delete project.',
      );
      setDeleting(false);
    } finally {
      mutationPending.current = false;
      setBusy(false);
    }
  }

  const projectDescription = project?.memoryMode === 'project-only'
    ? 'Project-only context: GAIA retrieves memories, chat history and Knowledge only from this project.'
    : 'Default context: personal and Default-project context is available.';

  return (
    <main className={`projects-page workspace-page-scroll ${theme}`} data-bs-theme={theme}>
      <div className="workspace-page-body">
        {project && <Link to="/projects" className="project-breadcrumb"><FiArrowLeft aria-hidden="true" /> Projects</Link>}
        <WorkspacePageHeader title={project?.name ?? 'Projects'} icon={<FiFolder />}
          description={project ? undefined : 'Keep related chats, instructions and references together.'}>
          {project ? (
            <div className="project-actions">
              <ProjectPinButton project={project} onError={setActionError} />
              <Link className="btn btn-outline-secondary" to={'/insights?projectId=' + encodeURIComponent(project.id)}>
                Insights
              </Link>
              <Button
                variant="outline-secondary"
                onClick={() => setEditor(project)}
              >
                Settings
              </Button>
              <Dropdown as={ButtonGroup}>
                <Button
                  disabled={busy || !canCreateChat}
                  onClick={() => void newChat()}
                  title={defaultAssistant ? `New chat with ${defaultAssistant.name}` : 'New project chat'}
                >
                  <AddIcon fontSize="small" /> New chat
                </Button>
                {(assistants.length > 0 || project.defaultAssistantId) && (
                  <>
                    <Dropdown.Toggle split disabled={busy || !canCreateChat} aria-label="Choose Assistant for new chat" />
                    <Dropdown.Menu align="end" className="project-assistant-menu">
                      <Dropdown.Header>Start a chat with</Dropdown.Header>
                      <Dropdown.Item onClick={() => void newChat(null)}>
                        No Assistant{!project.defaultAssistantId && ' (default)'}
                      </Dropdown.Item>
                      {assistants.map(item => (
                        <Dropdown.Item key={item.id} onClick={() => void newChat(item)}>
                          {item.name}{project.defaultAssistantId === item.id && ' (default)'}
                        </Dropdown.Item>
                      ))}
                    </Dropdown.Menu>
                  </>
                )}
              </Dropdown>
            </div>
          ) : (
            <Button onClick={() => setEditor('new')}>
              <AddIcon fontSize="small" /> New project
            </Button>
          )}
        </WorkspacePageHeader>
        {project && <p className="project-memory-note">{projectDescription}</p>}
        {(error || actionError) && (
          <Alert variant="danger">
            {error || actionError}{' '}
            <Button
              variant="link"
              onClick={() => {
                void refresh();
              }}
            >
              Refresh
            </Button>
          </Alert>
        )}
        {loadingFirstProjects && (
          <p role="status">
            <Spinner size="sm" /> Loading projects…
          </p>
        )}
        {projectId && !project && !loading && !error && (
          <Alert variant="warning">
            This project is no longer available.{' '}
            <Link to="/projects">View your projects</Link>
          </Alert>
        )}
        {!projectId && (
          <>
            {projects.length > 0 && (
              <div className="workspace-search project-search">
                <FiSearch aria-hidden="true" />
                <Form.Control
                  type="search"
                  aria-label="Search projects"
                  placeholder="Search projects"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            )}
            <div className="projects-grid">
              {visibleProjects.map((item) => (
                <Link
                  key={item.id}
                  to={`/projects/${item.id}`}
                  className="project-card"
                >
                  <div className="project-card__icons" aria-hidden="true">
                    <FiFolder />
                    <FiArrowUpRight />
                  </div>
                  <h2>{item.name}</h2>
                  <p>
                    {
                      conversations.filter((chat) => chat.projectId === item.id)
                        .length
                    }{' '}
                    {conversations.filter((chat) => chat.projectId === item.id)
                      .length === 1
                      ? 'chat'
                      : 'chats'}
                  </p>
                </Link>
              ))}
              {!loading && !error && projects.length === 0 && (
                <div className="project-empty">
                  <FolderOutlinedIcon />
                  <h2>A place for your next idea</h2>
                  <p>
                    Create a project, then start a chat or move one from Chats.
                  </p>
                </div>
              )}
              {projects.length > 0 &&
                visibleProjects.length === 0 && (
                  <div className="project-empty">
                    <h2>No matching projects</h2>
                    <p>Try a different search.</p>
                  </div>
                )}
            </div>
          </>
        )}
        {project && (
          <>
            {project.instructions && (
              <details className="project-instructions">
                <summary>Project instructions</summary>
                <p>{project.instructions}</p>
              </details>
            )}
            <Tabs
              defaultActiveKey="chats"
              id="project-context-tabs"
              mountOnEnter
              unmountOnExit
              className="project-context-tabs mb-3"
            >
              <Tab eventKey="chats" title="Chats">
                <div className="project-list-heading">
                  <h2>
                    Chats <span>{projectChats.length}</span>
                  </h2>
                  <span>Most recent first</span>
                </div>
                <div className="workspace-search project-search">
                  <FiSearch aria-hidden="true" />
                  <Form.Control
                    aria-label="Search project chats"
                    type="search"
                    placeholder="Search chats in this project"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <ul className="project-chats">
                  {chats.map((chat) => (
                    <li key={chat.id}>
                      <Link to={`/conversations/${chat.id}`}>
                        <strong>{chat.title}</strong>
                        {chat.hasUnread && (
                          <span
                            className="unread-indicator"
                            aria-label="Unread conversation"
                          />
                        )}
                        <small>{chat.model}</small>
                      </Link>
                      <Button
                        variant="outline-secondary"
                        size="sm"
                        onClick={() => setMoving(chat)}
                      >
                        Move
                      </Button>
                    </li>
                  ))}
                </ul>
                {chats.length === 0 && (
                  <div className="project-empty">
                    <h2>{search ? 'No matching chats' : 'Start something here'}</h2>
                    <p>
                      {search
                        ? 'Try a different search.'
                        : 'Start a new chat, or use “Move to project” from any chat’s menu.'}
                    </p>
                  </div>
                )}
              </Tab>
              <Tab eventKey="knowledge" title="Knowledge">
                <KnowledgeImports
                  key={project.id}
                  projectId={project.id}
                  embeddingService={embeddingService}
                />
              </Tab>
              <Tab eventKey="memories" title="Memories">
                <MemorySettings key={project.id} projectId={project.id} />
              </Tab>
            </Tabs>
          </>
        )}
      </div>
      {editor && (
        <ProjectEditor
          project={editor === 'new' ? undefined : editor}
          onClose={() => setEditor(null)}
          onDelete={
            editor === 'new'
              ? undefined
              : () => {
                  setEditor(null);
                  setDeleting(true);
                }
          }
          onSaved={(saved) => {
            setEditor(null);
            navigate(`/projects/${saved.id}`);
          }}
        />
      )}
      {moving && (
        <MoveConversationDialog
          conversation={moving}
          onClose={() => setMoving(null)}
        />
      )}
      <Modal
        aria-label={`Delete ${project?.name}?`}
        show={deleting}
        centered
        onHide={() => {
          if (!busy) setDeleting(false);
        }}
        className={`project-modal ${theme}`}
      >
        <Modal.Header closeButton={!busy}>
          <Modal.Title>Delete {project?.name}?</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {project?.memoryMode === 'project-only'
            ? 'Move or delete all chats, memories and Knowledge first. Deleting a Project-only project never moves its contents into your personal context.'
            : 'Move or delete project memories and Knowledge first. Remaining chats and their history will be kept in Chats. Project instructions will no longer apply to future responses.'}
        </Modal.Body>
        <Modal.Footer>
          <Button
            autoFocus
            variant="secondary"
            disabled={busy}
            onClick={() => setDeleting(false)}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              void deleteProject();
            }}
          >
            {busy ? 'Deleting…' : 'Delete project'}
          </Button>
        </Modal.Footer>
      </Modal>
    </main>
  );
}
