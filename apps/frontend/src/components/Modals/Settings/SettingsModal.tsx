import React, { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Form, Modal, Nav, Spinner, Tab } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import {
  FiBell, FiChevronRight, FiCpu, FiDatabase, FiGrid, FiKey, FiLock, FiMic,
  FiMonitor, FiSearch, FiSettings, FiShield, FiSliders, FiStar, FiTool, FiUser,
} from 'react-icons/fi';
import { integrationPath } from './integrations/navigation';
import './SettingsModal.css';
import { useTheme } from '../../../hooks/useTheme';
import {
  SETTINGS_TABS,
  SETTINGS_TAB_LABELS,
  settingsTabMatchesQuery,
  type SettingsTabKey,
} from './settingsRoute';

const sectionIcons = {
  profile: FiUser,
  general: FiSettings,
  notifications: FiBell,
  personalization: FiSliders,
  companion: FiStar,
  memory: FiDatabase,
  identity: FiCpu,
  speech: FiMic,
  tools: FiTool,
  'connected-devices': FiMonitor,
  'linked-accounts': FiShield,
  integrations: FiGrid,
  'api-keys': FiKey,
  account: FiLock,
} satisfies Record<SettingsTabKey, typeof FiUser>;

function SectionIcon({ section }: Readonly<{ section: SettingsTabKey }>) {
  const Icon = sectionIcons[section];
  return <Icon className="settings-section-icon" aria-hidden="true" />;
}

const ProfileSettings = lazy(() => import('./ProfileSettings'));
const GeneralSettings = lazy(() => import('./GeneralSettings'));
const NotificationsSettings = lazy(() => import('./NotificationsSettings'));
const PersonalizationSettings = lazy(() => import('./PersonalizationSettings'));
const CompanionSettings = lazy(() => import('./CompanionSettings'));
const IdentitySummary = lazy(() => import('./IdentitySummary'));
const MemorySettings = lazy(() => import('./MemorySettings'));
const SpeechSettings = lazy(() => import('./SpeechSettings'));
const ToolSettings = lazy(() => import('./ToolSettings'));
const ConnectedDevicesSettings = lazy(() => import('./ConnectedDevicesSettings'));
const LinkedAccountsSettings = lazy(() => import('./linkedAccounts/LinkedAccountsSettings'));
const ApiKeySettings = lazy(() => import('./ApiKeySettings'));
const AccountSettings = lazy(() => import('./AccountSettings'));

const SettingsTabFallback = () => (
  <div className="settings-tab-loading" role="status">
    <Spinner animation="border" size="sm" />
    <span>Loading settings…</span>
  </div>
);

const SettingsTabBoundary = ({ children }: { children: React.ReactNode }) => (
  <Suspense fallback={<SettingsTabFallback />}>
    {children}
  </Suspense>
);

interface SettingsModalProps {
  show: boolean;
  activeKey: SettingsTabKey;
  onSelect: (tabKey: SettingsTabKey) => void;
  handleClose: () => void;
}

const SettingsModal: React.FC<SettingsModalProps> = ({
  show,
  activeKey,
  onSelect,
  handleClose,
}) => {
  const { theme } = useTheme();
  const titleId = useId();
  const [searchQuery, setSearchQuery] = useState('');
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<SettingsTabKey>>(
    () => new Set([activeKey]),
  );
  const activeTabLabel = SETTINGS_TAB_LABELS[activeKey];
  const navigationRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const visibleTabs = useMemo(
    () => SETTINGS_TABS.filter(tab => settingsTabMatchesQuery(tab, searchQuery)),
    [searchQuery],
  );

  useLayoutEffect(() => {
    if (show && contentRef.current) contentRef.current.scrollTop = 0;
  }, [activeKey, show]);

  useEffect(() => {
    if (!show) {
      return;
    }

    const reveal = () => navigationRef.current
      ?.querySelector<HTMLElement>(`[data-settings-tab="${activeKey}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    reveal();
    // The navigation changes from a sidebar to a horizontal strip on compact screens.
    window.addEventListener('resize', reveal);
    return () => window.removeEventListener('resize', reveal);
  }, [activeKey, searchQuery, show]);

  useEffect(() => {
    setVisitedTabs(current => {
      if (current.has(activeKey)) {
        return current;
      }

      return new Set([...current, activeKey]);
    });
  }, [activeKey]);

  const shouldRenderTab = (tabKey: SettingsTabKey) => (
    tabKey === activeKey || visitedTabs.has(tabKey)
  );

  return (
    <Modal
      show={show}
      onHide={handleClose}
      centered
      className={`settings-modal ${theme}`}
      aria-labelledby={`${titleId}-root ${titleId}-active`}
    >
      <Modal.Header closeButton className={`modal-header-${theme}`}>
        <Modal.Title className="settings-modal-title">
          <span id={`${titleId}-root`} className="settings-modal-title__root">Settings</span>
          <span className="settings-modal-title__separator" aria-hidden="true">/</span>
          <span id={`${titleId}-active`} className="settings-modal-title__active">{activeTabLabel}</span>
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="settings-modal__body">
        <Tab.Container activeKey={activeKey} onSelect={(key) => key && onSelect(key as SettingsTabKey)}>
          <aside className="settings-navigation">
            <Form.Group className="settings-search" controlId="settings-search">
              <Form.Label className="visually-hidden">Search settings</Form.Label>
              <FiSearch className="settings-search-icon" aria-hidden="true" />
              <Form.Control
                type="search"
                value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)}
                placeholder="Search settings"
                aria-describedby="settings-search-help"
                autoComplete="off"
              />
              <span id="settings-search-help" className="visually-hidden">
                Filter settings sections by name or topic.
              </span>
            </Form.Group>
            <div ref={navigationRef} className="nav settings-nav">
              <Nav variant="pills" className="settings-tab-items" aria-label="Settings sections">
                {visibleTabs.filter(tab => tab.key !== 'integrations').map(tab => (
                  <Nav.Item key={tab.key}>
                    <Nav.Link eventKey={tab.key} data-settings-tab={tab.key}>
                      <SectionIcon section={tab.key} />
                      {tab.label}
                    </Nav.Link>
                  </Nav.Item>
                ))}
              </Nav>
              {visibleTabs.some(tab => tab.key === 'integrations') && (
                <Link className="nav-link settings-page-link" data-settings-tab="integrations"
                  to={integrationPath()} state={{ fromSettings: true }} aria-label="Open Integrations page">
                  <SectionIcon section="integrations" />
                  Integrations <FiChevronRight className="ms-auto" aria-hidden="true" />
                </Link>
              )}
            </div>
            {visibleTabs.length === 0 && (
              <div className="settings-search-empty" role="status">
                <p>No settings found.</p>
                <button type="button" className="settings-search-clear" onClick={() => setSearchQuery('')}>
                  Clear search
                </button>
              </div>
            )}
          </aside>
          <Tab.Content ref={contentRef} className="settings-content">
            <Tab.Pane eventKey="profile">
              <SettingsTabBoundary>
                {shouldRenderTab('profile') && <ProfileSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="general">
              <SettingsTabBoundary>
                {shouldRenderTab('general') && <GeneralSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="notifications">
              <SettingsTabBoundary>
                {shouldRenderTab('notifications') && <NotificationsSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="personalization">
              <SettingsTabBoundary>
                {shouldRenderTab('personalization') && <PersonalizationSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="companion" data-bs-theme={theme}>
              <SettingsTabBoundary>
                {show && activeKey === 'companion' && <CompanionSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="memory">
              <SettingsTabBoundary>
                {shouldRenderTab('memory') && <MemorySettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="identity">
              <SettingsTabBoundary>{shouldRenderTab('identity') && <IdentitySummary />}</SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="speech">
              <SettingsTabBoundary>
                {shouldRenderTab('speech') && <SpeechSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="tools">
              <SettingsTabBoundary>
                {shouldRenderTab('tools') && <ToolSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="connected-devices">
              <SettingsTabBoundary>
                {shouldRenderTab('connected-devices') && <ConnectedDevicesSettings surface="settings" />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="linked-accounts">
              <SettingsTabBoundary>
                {shouldRenderTab('linked-accounts') && <LinkedAccountsSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="api-keys">
              <SettingsTabBoundary>
                {shouldRenderTab('api-keys') && <ApiKeySettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
            <Tab.Pane eventKey="account">
              <SettingsTabBoundary>
                {shouldRenderTab('account') && <AccountSettings />}
              </SettingsTabBoundary>
            </Tab.Pane>
          </Tab.Content>
        </Tab.Container>
      </Modal.Body>
    </Modal>
  );
};

export default SettingsModal;
