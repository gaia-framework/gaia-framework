import { Button, FormControl, InputLabel, MenuItem, Select } from '@mui/material';
import type { User } from '../../types';
import { providerLabel, userProviders } from '../../utils/adminUsers';

interface UserFiltersProps {
  users: User[];
  role: string;
  status: string;
  provider: string;
  hasSearch: boolean;
  onRoleChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onProviderChange: (value: string) => void;
  onClear: () => void;
}

function UserFilter({ label, value, options, onChange, format = value => value }: Readonly<{
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  format?: (value: string) => string;
}>) {
  const labelId = `users-${label.toLowerCase()}-filter`;
  const plural = label === 'Status' ? 'statuses' : `${label.toLowerCase()}s`;
  return <FormControl size="small">
    <InputLabel id={labelId}>{label}</InputLabel>
    <Select labelId={labelId} label={label} value={value} onChange={event => onChange(event.target.value)}>
      <MenuItem value="">All {plural}</MenuItem>
      {options.map(option => <MenuItem key={option} value={option}>{format(option)}</MenuItem>)}
    </Select>
  </FormControl>;
}

export default function AdminUserFilters({ users, role, status, provider, hasSearch, onRoleChange, onStatusChange, onProviderChange, onClear }: Readonly<UserFiltersProps>) {
  const providers = [...new Set([...users.flatMap(userProviders), ...(provider ? [provider] : [])])].sort((left, right) => left.localeCompare(right));
  const statuses = [...new Set([...users.map(user => user.status), ...(status ? [status] : [])])].sort((left, right) => left.localeCompare(right));
  return <div className="admin-user-filters">
    <UserFilter label="Role" value={role} options={['owner', 'admin', 'user']} onChange={onRoleChange} />
    <UserFilter label="Status" value={status} options={statuses} onChange={onStatusChange} />
    <UserFilter label="Provider" value={provider} options={providers} onChange={onProviderChange} format={providerLabel} />
    <Button onClick={onClear} disabled={!role && !status && !provider && !hasSearch}>Clear filters</Button>
  </div>;
}
