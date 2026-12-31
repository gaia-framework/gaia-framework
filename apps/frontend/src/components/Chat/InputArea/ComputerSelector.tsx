import { useEffect, useId, useRef, useState } from 'react';
import { ListSubheader, Menu, MenuItem } from '@mui/material';
import ComputerOutlined from '@mui/icons-material/ComputerOutlined';
import CheckRounded from '@mui/icons-material/CheckRounded';
import type { Computer, PersonalComputerOffer } from '@gaia-framework/browser-sdk';
import { blockedComputerStates, canSelectComputer } from '../../../hooks/computers/computerAvailability';
import { observeSelection, type SelectedComputerObservation } from '../../../hooks/computers/useChatComputer';
import type { ComputersService } from '../../../services/ComputersService';
import { useServices } from '../../../hooks/useServices';
import { computerResources, computerOfferDetail } from '../../../hooks/computers/computerResources';
import './ComputerSelector.css';

interface ComputerSelectorProps {
  value: string;
  ownerId: string | undefined;
  conversationId?: string;
  observation?: SelectedComputerObservation;
  onChange: (id: string) => void;
}

export function ComputerSelector({ value, ownerId, conversationId, observation, onChange }: Readonly<ComputerSelectorProps>) {
  const { computersService } = useServices();
  const [inventory, setInventory] = useState<{
    service: typeof computersService; ownerId: string; rows: Computer[];
    conversationId?: string; offers: PersonalComputerOffer[]; defaultComputerId?: string; conversationComputerId?: string
  }>();
  const [resolving, setResolving] = useState(false), [error, setError] = useState('');
  const session = useRef(0);
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; ownerId: string; service: typeof computersService }>();
  const menuId = useId();
  useEffect(() => {
    if (!computersService || !ownerId) return;
    const scope = ++session.current;
    setError('');
    setResolving(false);
    let active = true;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      const current = () => active && request === revision;
      try {
        const result = await readComputerInventory(computersService, ownerId, conversationId, current);
        if (current()) setInventory({ service: computersService, ownerId, conversationId, ...result });
      } catch {
        if (current()) setInventory(undefined);
      }
    };
    const refresh = () => {
      setInventory(undefined);
      void load();
    };
    void load();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      if (session.current === scope) ++session.current;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [computersService, ownerId, conversationId]);

  if (!ownerId) return null;
  const visible = inventory?.ownerId === ownerId && inventory.service === computersService && inventory.conversationId === conversationId ? inventory : undefined;
  const computers = visible?.rows ?? [];
  const offers = visible?.offers ?? [];
  const override = value || visible?.conversationComputerId;
  const selectedId = override || visible?.defaultComputerId;
  if (!computers.length && !selectedId && !offers.length) return null;
  const offerByProfile = new Map(offers.map(offer => [offer.id, offer]));
  const selected = computers.find(computer => computer.id === selectedId);
  const selectedOffer = hostedOffer(selected, offerByProfile);
  const observed = observation ?? (selected && observeSelection(selected));
  const caption = observed?.name ?? selected?.name ?? 'Selected Computer';
  const statusLabels = {
    checking: 'Checking status',
    recovering: blockedComputerStates.recovery_required.label,
    offline: blockedComputerStates.offline.label,
    revoked: blockedComputerStates.revoked.label,
    unavailable: 'Unavailable',
    ready: observed?.preparation,
  };
  const suffix = selectedId && statusLabels[observed?.status ?? 'unavailable'];
  const label = selectionLabel(selectedId, caption, suffix);
  const anchor = menu?.ownerId === ownerId && menu.service === computersService ? menu.anchor : null;
  const choose = async (next: string) => {
    const scope = session.current;
    setResolving(true);
    setError('');
    try {
      if (conversationId) await computersService.setPreference(next || null, conversationId);
      if (scope !== session.current) return;
      setInventory(previous => previous && { ...previous, conversationComputerId: next || undefined });
      setMenu(undefined);
      onChange(next);
    } catch { if (scope === session.current) setError('Computer selection could not be saved. Try again.'); }
    finally { if (scope === session.current) setResolving(false); }
  };
  const selectPersonal = async (personal: PersonalComputerOffer) => {
    if (resolving) return;
    const scope = session.current;
    setResolving(true);
    setError('');
    try {
      const computer = await computersService.create({ name: personal.name, profileId: personal.id });
      if (scope !== session.current) return;
      if (computer.userId !== ownerId || computer.defaultProfileId !== personal.id || !computer.hosted) throw new Error('Personal Computer changed');
      setInventory(previous => previous && { ...previous, rows: [...previous.rows.filter(row => row.id !== computer.id), computer] });
      await choose(computer.id);
    } catch { if (scope === session.current) setError('My Computer could not be selected. Try again.'); }
    finally { if (scope === session.current) setResolving(false); }
  };
  const defaultName = visible?.defaultComputerId ? 'Account default' : 'Installation default';
  const defaultDetail = visible?.defaultComputerId ? computers.find(row => row.id === visible.defaultComputerId)?.name ?? 'Saved Computer' : undefined;
  const selectedDetail = [suffix, selectedOffer?.name !== caption && selectedOffer?.name, computerResources(selected?.resources), selectedOffer?.costEstimate].filter(Boolean).join(' · ');
  return <>
    <button type="button" className={`icon-button chat-computer-trigger${selectedId ? ' has-selection' : ''}`} title={label}
      aria-label={label} aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor ? menuId : undefined}
      onClick={event => setMenu({ anchor: event.currentTarget, ownerId, service: computersService })}>
      <ComputerOutlined aria-hidden="true" />{selectedId && <span>{caption}{suffix && ` · ${suffix}`}</span>}
    </button>
    <Menu anchorEl={anchor} open={!!anchor} onClose={() => setMenu(undefined)}
      container={anchor?.closest<HTMLElement>('.App') ?? undefined}
      anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      slotProps={{ paper: { className: 'chat-computer-menu' }, list: { id: menuId, 'aria-label': 'Execution Computer' } }}>
      <ListSubheader aria-hidden="true" disableSticky className="chat-computer-menu__title">Run tools on</ListSubheader>
      <MenuItem role="menuitemradio" aria-label={menuLabel(defaultName, defaultDetail)} disabled={resolving} aria-checked={!override} selected={!override} onClick={() => void choose('')}>
        <ComputerMenuLabel name={defaultName} detail={defaultDetail} />{!override && <CheckRounded aria-hidden="true" />}
      </MenuItem>
      {override && <MenuItem aria-label={menuLabel(caption, selectedDetail)} disabled={resolving || Boolean(suffix)} role="menuitemradio" aria-checked="true" selected onClick={() => setMenu(undefined)}>
        <ComputerMenuLabel name={caption} detail={selectedDetail} />{!suffix && <CheckRounded aria-hidden="true" />}
      </MenuItem>}
      {offers.filter(offer => !computers.some(row => row.defaultProfileId === offer.id)).map(offer =>
        <MenuItem key={offer.id} aria-label={menuLabel(offer.name, computerOfferDetail(offer))} role="menuitemradio" aria-checked="false" disabled={resolving}
          onClick={() => void selectPersonal(offer)}><ComputerMenuLabel name={offer.name} detail={computerOfferDetail(offer)} /></MenuItem>)}
      {error && <li role="alert">{error}</li>}
      {computers.filter(computer => canSelectComputer(computer) && computer.id !== override).map(computer => {
        const offer = hostedOffer(computer, offerByProfile);
        const detail = [offer?.name !== computer.name ? offer?.name : undefined, computerResources(computer.resources), offer?.costEstimate].filter(Boolean).join(' · ');
        return <MenuItem key={computer.id} aria-label={menuLabel(computer.name, detail)} role="menuitemradio" aria-checked="false"
          disabled={resolving} onClick={() => void choose(computer.id)}><ComputerMenuLabel name={computer.name} detail={detail} /></MenuItem>;
      })}
    </Menu>
  </>;
}

function hostedOffer(computer: Computer | undefined, offers: ReadonlyMap<string, PersonalComputerOffer>) {
  if (!computer?.hosted || !computer.defaultProfileId) return undefined;
  return offers.get(computer.defaultProfileId);
}

function selectionLabel(id: string | undefined, caption: string, status?: string) {
  if (!id) return 'Choose a Computer';
  const description = status ? `${caption} (${status})` : caption;
  return `Computer: ${description}. Change Computer`;
}

async function readComputerInventory(service: ComputersService, ownerId: string, conversationId: string | undefined, current: () => boolean) {
  const rows: Computer[] = [];
  let cursor: string | undefined;
  for (; ;) {
    const page = await service.list({ cursor, limit: 100, ...(conversationId && { conversationId }) });
    if (page.computers.some(computer => computer.userId !== ownerId)) throw new Error('Computer owner observation differs.');
    rows.push(...page.computers);
    cursor = page.nextCursor;
    if (!cursor || !current()) {
      const offers = page.personalProfiles ?? (page.personalProfile ? [{ ...page.personalProfile, name: 'My Computer', primary: true }] : []);
      return { rows, offers, defaultComputerId: page.defaultComputerId, conversationComputerId: page.conversationComputerId };
    }
  }
}

function ComputerMenuLabel({ name, detail }: Readonly<{ name: string; detail?: string }>) {
  return <span className="chat-computer-menu__label">
    <span className="chat-computer-menu__name" title={name}>{name}</span>
    {detail && <span className="chat-computer-menu__detail">{detail}</span>}
  </span>;
}

function menuLabel(name: string, detail?: string) {
  return detail ? name + ' ' + detail : name;
}
