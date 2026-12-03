import React from 'react';
import { Button } from 'react-bootstrap';
import MenuIcon from '@mui/icons-material/Menu';
import AddIcon from '@mui/icons-material/Add';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import { Link, useMatch } from 'react-router-dom';
import { useProjects } from '../../contexts/ProjectsContext';
import { Tooltip } from '@mui/material';
import './Header.css';
import { useConversation } from '../../hooks/useConversation';
import { useSidebar } from '../../hooks/useSidebar';
import { useAssistant } from '../../hooks/useAssistant';
import NotificationMenu from './NotificationMenu';

const Header: React.FC = () => {
  const { isSidebarOpen, navigationToggleRef, toggleSidebar } = useSidebar();
  const { startNewChat, conversations } = useConversation();
  const { projects } = useProjects();
  const chatRoute = useMatch('/conversations/:conversationId');
  const conversation = conversations.find(
    (chat) => chat.id === chatRoute?.params.conversationId,
  );
  const project = projects.find((item) => item.id === conversation?.projectId);
  const { resetActiveAssistant } = useAssistant();

  const handleNewChat = () => {
    startNewChat();
    resetActiveAssistant();
  };

  return (
    <header className="header-container" id="header-container">
      <div className="logo-title">
        {!isSidebarOpen && (
          <Tooltip title="Open navigation" arrow>
            <Button
              ref={navigationToggleRef}
              aria-label="Open navigation"
              aria-expanded={false}
              aria-controls="gaia-navigation"
              variant="secondary"
              onClick={toggleSidebar}
              size="sm"
              className="header-action"
            >
              <MenuIcon />
            </Button>
          </Tooltip>
        )}
        <Tooltip title="New Chat" arrow>
          <Button
            aria-label="New Chat"
            variant="secondary"
            onClick={handleNewChat}
            size="sm"
            className="header-action"
          >
            <AddIcon />
          </Button>
        </Tooltip>
        {project && (
          <Link
            className="header-project-link"
            to={`/projects/${project.id}`}
            title={`Open project: ${project.name}`}
            aria-label={`Open project: ${project.name}`}
          >
            <FolderOutlinedIcon aria-hidden="true" />
            <span>{project.name}</span>
          </Link>
        )}
      </div>

      <div className="header-actions">
        <NotificationMenu />
      </div>
    </header>
  );
};

export default Header;
