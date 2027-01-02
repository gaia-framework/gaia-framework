import React from 'react';
import { Dropdown } from 'react-bootstrap';
import EditIcon from '@mui/icons-material/Edit';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SettingsIcon from '@mui/icons-material/Settings';
import TuneOutlinedIcon from '@mui/icons-material/TuneOutlined';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks';
import { buildSettingsHash, type SettingsTabKey } from '../Modals/Settings/settingsRoute';

const getInitials = (name?: string, email?: string): string => {
  const source = name?.trim() || email?.trim() || 'GAIA';
  const parts = source.split(/\s+/).filter(Boolean);

  if (parts.length > 1) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  return source.slice(0, 2).toUpperCase();
};

const AccountMenu: React.FC = () => {
  const { currentUser, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const displayName = currentUser?.name?.trim() || currentUser?.email?.trim() || 'GAIA account';
  const secondaryText = currentUser?.email?.trim() || 'Manage your account';

  const openSettings = (tabKey: SettingsTabKey) => {
    navigate({
      pathname: location.pathname,
      search: location.search,
      hash: buildSettingsHash(tabKey),
    });
  };

  return (
    <Dropdown drop="up" align="end" className="account-menu">
      <Dropdown.Toggle
        variant="link"
        className="account-menu__trigger"
        aria-label={`Open account menu for ${displayName}`}
      >
        <span className="account-menu__avatar" aria-hidden="true">
          {getInitials(currentUser?.name, currentUser?.email)}
        </span>
        <span className="account-menu__identity">
          <span className="account-menu__name">{displayName}</span>
          <span className="account-menu__email">{secondaryText}</span>
        </span>
        <ExpandMoreIcon className="account-menu__chevron" aria-hidden="true" />
      </Dropdown.Toggle>

      <Dropdown.Menu className="account-menu__popover">
        <div className="account-menu__summary">
          <span className="account-menu__avatar" aria-hidden="true">
            {getInitials(currentUser?.name, currentUser?.email)}
          </span>
          <span>
            <strong>{displayName}</strong>
            <small>{secondaryText}</small>
          </span>
        </div>
        <Dropdown.Divider />
        <Dropdown.Item onClick={() => openSettings('profile')}>
          <EditIcon aria-hidden="true" />
          Profile
        </Dropdown.Item>
        <Dropdown.Item onClick={() => openSettings('personalization')}>
          <TuneOutlinedIcon aria-hidden="true" />
          Personalization
        </Dropdown.Item>
        <Dropdown.Item onClick={() => openSettings('general')}>
          <SettingsIcon aria-hidden="true" />
          Settings
        </Dropdown.Item>
        <Dropdown.Divider />
        <Dropdown.Item className="account-menu__logout" title="Logging out also disconnects GAIA Code devices approved by this session." onClick={() => void logout()}>
          <span className="account-menu__item-symbol" aria-hidden="true">↪</span>
          {"Log out"}
        </Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  );
};

export default AccountMenu;
