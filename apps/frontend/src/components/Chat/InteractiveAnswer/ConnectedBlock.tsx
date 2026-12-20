import { useContext } from 'react';
import { useInRouterContext } from 'react-router-dom';
import { AuthContext } from '../../../contexts/AuthContext';
import { ServicesContext } from '../../../contexts/ServicesContext';
import { ConnectedActions } from './ConnectedActions';
import { ConnectedList } from './ConnectedList';
import './ConnectedBlock.css';

export type ConnectedProps = Readonly<{
  kind: string;
  action?: 'reminder' | 'draft';
  label: string;
  value: string;
  items: ReadonlyArray<Readonly<{ label: string; value: string; detail: string }>>;
}>;

export function ConnectedBlock(props: ConnectedProps) {
  const { kind, label, value } = props;
  const auth = useContext(AuthContext);
  const services = useContext(ServicesContext);
  const routed = useInRouterContext();
  const owner = auth?.authResolved && (auth.loggedIn ?? !!auth.accessToken) && auth.currentUser?.id;
  if (!owner || !services || !routed) return <small>Open this answer in GAIA to use these controls.</small>;

  // Clear private results and in-progress reviews when the signed-in account changes.
  if (kind === 'button') return <ConnectedActions key={owner} {...props} />;
  if (kind === 'tasks' || kind === 'workflows' || kind === 'devices'
    || kind === 'approvals' || kind === 'media' || kind === 'image') {
    return <ConnectedList key={JSON.stringify([owner, kind])} kind={kind} label={label} filter={value} />;
  }
  return null;
}
