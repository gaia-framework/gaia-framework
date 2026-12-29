import { FiBox, FiUser, FiUsers } from 'react-icons/fi';

const icons = { User: FiUser, Organization: FiUsers };

export default function InstallationIcon({ accountType }: Readonly<{ accountType?: string }>) {
  const Icon = accountType === 'User' || accountType === 'Organization' ? icons[accountType] : FiBox;

  return (
    <span className="integration-avatar" aria-hidden="true">
      <Icon />
    </span>
  );
}
