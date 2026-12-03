import { IconButton, Tooltip } from '@mui/material';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import { useTheme } from '../hooks/useTheme';

export default function AdminAuthBrand() {
  const { theme, toggleTheme } = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <div className="admin-auth-brand">
      <div className="admin-auth-brand__identity"><img src={`${import.meta.env.BASE_URL}logo192.png`} width="36" height="36" alt="" /><span>GAIA Admin</span></div>
      <Tooltip title={`Switch to ${next} theme`}>
        <IconButton aria-label={`Switch to ${next} theme`} onClick={() => toggleTheme(next)}>
          {theme === 'dark' ? <LightModeOutlinedIcon fontSize="small" /> : <DarkModeOutlinedIcon fontSize="small" />}
        </IconButton>
      </Tooltip>
    </div>
  );
}
