import TimelineOutlined from '@mui/icons-material/TimelineOutlined';
import ProjectsSection from './ProjectsSection';
import MoveConversationDialog from '../../pages/Projects/MoveConversationDialog';
import React, { useEffect, useRef, useState } from 'react';
import { Offcanvas, Button, Modal, Alert } from 'react-bootstrap';
import AddConversationModal from '../Modals/AddConversationModal';
import AddAssistantModal from '../Modals/AddAssistantModal';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import CloseIcon from '@mui/icons-material/Close';
import ChatIcon from '@mui/icons-material/Chat';
import RobotIcon from '@mui/icons-material/SmartToy';
import Section from './Section';
import ItemList from './ItemList';
import { identityPath } from '../Modals/Settings/IdentityPageLink';
import './Sidebar.css';
import { useTheme } from '../../hooks/useTheme';
import SimpleSection from './SimpleSection';
import EditConversationModal from '../Modals/EditConversationModal';
import type { Conversation } from "@gaia-framework/browser-sdk";
import { useConversation } from '../../hooks/useConversation';
import { useSidebar } from '../../hooks/useSidebar';
import { useAssistant } from '../../hooks/useAssistant';
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import TipsAndUpdatesOutlinedIcon from '@mui/icons-material/TipsAndUpdatesOutlined';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import MenuBookIcon from '@mui/icons-material/MenuBook';
import { useLocation, useNavigate } from 'react-router-dom';
import logger from '../../utils/logger';
import DescriptionIcon from '@mui/icons-material/Description';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import DevicesOtherIcon from '@mui/icons-material/DevicesOther';
import { InspectConversation } from '../Chat/Runs/ConversationInspectionHost';
import AccountMenu from './AccountMenu';
import EventAvailableIcon from '@mui/icons-material/EventAvailable';

export const Sidebar: React.FC = () => {
  const inspectConversation = React.useContext(InspectConversation);
  const {
    conversations,
    removeConversation,
    addConversation,
    activeConversationId,
    setActiveConversation,
    startNewChat
  } = useConversation();
  const {
    assistants,
    addAssistant,
    updateAssistant,
    activeAssistantId,
    setActiveAssistant,
    removeAssistant
  } = useAssistant();
  const [deletion, setDeletion] = useState<{ kind: 'chat' | 'assistant'; id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletionInFlight = useRef(false);
  const [deleteError, setDeleteError] = useState('');
  const [movingConversation, setMovingConversation] = useState<Conversation | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showAssistantModal, setShowAssistantModal] = useState(false);
  const { isSidebarOpen, isDesktop, closeSidebar, toggleSidebar, navigationToggleRef } = useSidebar();
  const { theme } = useTheme();
  const collapseButton = useRef<HTMLButtonElement>(null);
  const previouslyOpen = useRef(isSidebarOpen);

  useEffect(() => {
    if (isDesktop && isSidebarOpen && !previouslyOpen.current) collapseButton.current?.focus();
    previouslyOpen.current = isSidebarOpen;
  }, [isDesktop, isSidebarOpen]);
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [assistantsOpen, setAssistantsOpen] = useState(false); // Collapsed by default
  const [chatsOpen, setChatsOpen] = useState(true); // Expanded by default
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingAssistantId, setEditingAssistantId] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const handleCloseModal = () => setShowEditModal(false);
  const finishNavigation = () => {
    if (!isDesktop) {
      closeSidebar();
    }
  };

  const restoreNavigationFocus = () => {
    if (!isDesktop) navigationToggleRef.current?.focus();
  };

  const handleConversationSelect = (id: string) => {
    logger.log("Setting active convo to: " + id);
    const selected = conversations.find(conversation => conversation.id === id) ?? null;

    setSelectedConversation(selected);
    void setActiveConversation(id);
    finishNavigation();
  };

  function handleAssistantSelect(id: string): void {
    const selected = assistants.find(assistant => assistant.id === id) ?? null;

    logger.log(`Selected Assistant: ${JSON.stringify(selected)}`);
    logger.log("Setting active assistant to: " + id);

    setActiveAssistant(id);
    finishNavigation();
  }

  const handleRemoveConversation = (id: string) => {
    const chat = conversations.find(item => item.id === id);
    if (chat) requestDeletion('chat', id, chat.title || 'Untitled chat');
  };

  function generateClassNames(baseClass: string, activeClass: string, condition: boolean) {
    return condition ? `${baseClass} ${activeClass}` : baseClass;
  }

  function handleRemoveAssistant(id: string) {
    const assistant = assistants.find(item => item.id === id);
    if (assistant) requestDeletion('assistant', id, assistant.name);
  }

  function requestDeletion(kind: 'chat' | 'assistant', id: string, name: string) {
    setDeleteError('');
    setDeletion({ kind, id, name });
    finishNavigation();
  }

  async function confirmDeletion() {
    if (!deletion || deletionInFlight.current) return;
    deletionInFlight.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      if (deletion.kind === 'chat') {
        await removeConversation(deletion.id);
      } else {
        await removeAssistant(deletion.id);
        if (activeAssistantId === deletion.id) setActiveAssistant(null);
      }
      setDeletion(null);
    } catch {
      setDeleteError(`Could not delete this ${deletion.kind}. Please try again.`);
    } finally {
      deletionInFlight.current = false;
      setDeleting(false);
    }
  }

  const handleEditChat = (id: string) => {
    const selected = conversations.find(conversation => conversation.id === id) ?? null;

    setSelectedConversation(selected);
    setShowEditModal(true);
    finishNavigation();
  };

  const handleEditAssistant = (id: string) => {
    setEditingAssistantId(id);
    finishNavigation();
  };

  const sidebarHeader = (
    <div className="sidebar-header">
      <div className="sidebar-brand" aria-label="GAIA">
        <span className="sidebar-brand__mark" aria-hidden="true">
          <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} alt="" />
        </span>
        <span className="sidebar-brand__name">GAIA</span>
      </div>
      <Button
        variant="secondary"
        onClick={toggleSidebar}
        size="sm"
        className="toggle-sidebar"
        ref={collapseButton}
        aria-label={isDesktop ? 'Collapse sidebar' : 'Close navigation'}
        title={isDesktop ? 'Collapse sidebar' : 'Close navigation'}
        aria-expanded={isSidebarOpen}
        aria-controls="gaia-navigation"
      >
        {isDesktop ? <ChevronLeftIcon /> : <CloseIcon />}
      </Button>
    </div>
  );

  const sidebarNavigation = (
    <nav className="sidebar-navigation" aria-label="Primary navigation">
      <div className="sidebar-primary-actions">
        <SimpleSection
          title="New Chat"
          icon={<ChatIcon className="section-icon" />}
          isActive={location.pathname === '/'}
          onClick={() => {
            startNewChat();
            finishNavigation();
          }}
        />

        <hr className="sidebar-navigation-divider" />

        <SimpleSection
          title="Library"
          icon={<PhotoLibraryIcon className="section-icon" />}
          isActive={location.pathname === '/library'}
          onClick={() => {
            navigate('/library');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Knowledge"
          icon={<MenuBookIcon className="section-icon" />}
          isActive={location.pathname === '/knowledge'}
          onClick={() => {
            navigate('/knowledge');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Activity"
          icon={<TimelineOutlined className="section-icon" />}
          isActive={location.pathname.startsWith('/activity')}
          onClick={() => {
            navigate('/activity');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Insights"
          icon={<TipsAndUpdatesOutlinedIcon className="section-icon" />}
          isActive={location.pathname.startsWith('/insights')}
          onClick={() => {
            navigate('/insights');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Tasks"
          icon={<EventAvailableIcon className="section-icon" />}
          isActive={location.pathname === '/tasks'}
          onClick={() => {
            navigate('/tasks');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Watchers"
          icon={<VisibilityOutlinedIcon className="section-icon" />}
          isActive={location.pathname === '/watchers'}
          onClick={() => {
            navigate('/watchers');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Prompts"
          icon={<DescriptionIcon className="section-icon" />}
          isActive={location.pathname === '/prompts'}
          onClick={() => {
            navigate('/prompts');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Workflows"
          icon={<AccountTreeOutlinedIcon className="section-icon" />}
          isActive={location.pathname.startsWith('/workflows') || location.pathname.startsWith('/workflow-executions/')}
          onClick={() => {
            navigate('/workflows');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Speech"
          icon={<GraphicEqIcon className="section-icon" />}
          isActive={location.pathname.startsWith('/speech')}
          onClick={() => {
            navigate('/speech');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Computers"
          icon={<DevicesOtherIcon className="section-icon" />}
          isActive={location.pathname === '/computers'}
          onClick={() => {
            navigate('/computers');
            finishNavigation();
          }}
        />

        <SimpleSection
          title="Connected Devices"
          icon={<DevicesOtherIcon className="section-icon" />}
          isActive={location.pathname === '/connected-devices'}
          onClick={() => {
            navigate('/connected-devices');
            finishNavigation();
          }}
        />
      </div>

      <div className="sidebar-collections">
        <Section
          title="Assistants"
          icon={<RobotIcon className="section-icon" />}
          addButtonLabel="New assistant"
          onAddButtonClick={() => {
            setShowAssistantModal(true);
            finishNavigation();
          }}
          isOpen={assistantsOpen}
          setIsOpen={setAssistantsOpen}
        >
          <ItemList
            items={[...assistants].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())}
            activeItemId={activeAssistantId}
            onSelect={handleAssistantSelect}
            onRemove={handleRemoveAssistant}
            onEdit={handleEditAssistant}
            onOpenInsights={id => {
              void navigate('/insights?assistantId=' + encodeURIComponent(id));
              finishNavigation();
            }}
            onOpenIdentity={id => { void navigate(identityPath(id), { state: { identityReturn: location.pathname + location.search } }); finishNavigation(); }}
            generateClassNames={generateClassNames}
            initialShowCount={5}
            renderDetail={(item) => <span>{item.model}</span>}
          />
        </Section>

        <ProjectsSection onNavigate={finishNavigation} />

        <Section
          title="Chats"
          icon={<ChatIcon className="section-icon" />}
          addButtonLabel="New chat"
          onAddButtonClick={() => {
            setShowModal(true);
            finishNavigation();
          }}
          isOpen={chatsOpen}
          setIsOpen={setChatsOpen}
        >
          <ItemList
            items={conversations}
            activeItemId={activeConversationId}
            onSelect={handleConversationSelect}
            onRemove={handleRemoveConversation}
            onEdit={handleEditChat}
            onInspect={inspectConversation}
            onOpenIdentity={id => {
              const chat = conversations.find(item => item.id === id);
              if (!chat) return;
              void navigate(identityPath(chat.assistantId, chat.projectId ?? undefined, chat.fresh), { state: { identityReturn: '/conversations/' + encodeURIComponent(id) } });
              finishNavigation();
            }}
            onMove={id => setMovingConversation(conversations.find(chat => chat.id === id) ?? null)}
            generateClassNames={generateClassNames}
            initialShowCount={5}
            renderDetail={(item) => {
              const assistant = item.assistantId
                ? assistants.find(a => a.id === item.assistantId)
                : null;

              return (
                <div className="sidebar-item-detail">
                  <span>{item.model}</span>
                  {assistant && <span>{assistant.name}</span>}
                </div>
              );
            }}
          />
        </Section>
      </div>
    </nav>
  );

  const desktopPanel = isSidebarOpen ? (
    <aside id="gaia-navigation" className={`sidebar sidebar-desktop-panel ${theme}`} aria-label="GAIA navigation">
      {sidebarHeader}
      <div className="sidebar-body">{sidebarNavigation}</div>
      <div className="sidebar-footer"><AccountMenu /></div>
    </aside>
  ) : null;

  return (
    <>
      {isDesktop ? desktopPanel : (
        <Offcanvas
          id="gaia-navigation"
          show={isSidebarOpen}
          onHide={closeSidebar}
          onExited={() => navigationToggleRef.current?.focus()}
          placement="start"
          className={`sidebar sidebar-drawer ${theme}`}
          aria-label="GAIA navigation"
        >
          {sidebarHeader}
          <Offcanvas.Body>{sidebarNavigation}</Offcanvas.Body>
          <div className="sidebar-footer"><AccountMenu /></div>
        </Offcanvas>
      )}

      {deletion && (
        <Modal show centered aria-labelledby="sidebar-delete-title" data-bs-theme={theme}
          onHide={() => { if (!deletionInFlight.current) setDeletion(null); }}>
          <Modal.Header closeButton={!deleting}>
            <Modal.Title id="sidebar-delete-title">Delete {deletion.kind}?</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <p>Delete “{deletion.name}”? This cannot be undone.</p>
            {deleteError && <Alert variant="danger" role="alert">{deleteError}</Alert>}
          </Modal.Body>
          <Modal.Footer>
            <Button autoFocus variant="secondary" disabled={deleting} onClick={() => setDeletion(null)}>Cancel</Button>
            <Button variant="danger" disabled={deleting} onClick={() => void confirmDeletion()}>
              {deleting ? 'Deleting…' : `Delete ${deletion.kind}`}
            </Button>
          </Modal.Footer>
        </Modal>
      )}
      <>{movingConversation && <MoveConversationDialog conversation={movingConversation} onClose={() => setMovingConversation(null)} />}</>
      <AddConversationModal
        show={showModal}
        onHide={() => setShowModal(false)}
        onExited={restoreNavigationFocus}
        addConversation={addConversation}
      />

      <AddAssistantModal
        show={showAssistantModal}
        onHide={() => setShowAssistantModal(false)}
        onExited={restoreNavigationFocus}
        addAssistant={addAssistant}
      />

      <AddAssistantModal
        show={Boolean(editingAssistantId)}
        onHide={() => setEditingAssistantId(null)}
        assistantId={editingAssistantId ?? undefined}
        updateAssistant={updateAssistant}
      />

      {selectedConversation && (
        <EditConversationModal
          show={showEditModal}
          onHide={handleCloseModal}
          conversationId={selectedConversation.id}
        />
      )}
    </>
  );
};
