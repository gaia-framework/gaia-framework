import { FiMonitor } from 'react-icons/fi';
import { computerResources, computerOfferDetail } from '../../hooks/computers/computerResources';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router-dom';
import ComputerOutlined from '@mui/icons-material/ComputerOutlined';
import AddRounded from '@mui/icons-material/AddRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import ArrowOutwardRounded from '@mui/icons-material/ArrowOutwardRounded';
import { ApiClientError, type Computer, type ComputerLifecycleAction } from '@gaia-framework/browser-sdk';
import { useComputers } from '../../hooks/computers/useComputers';
import { blockedStateMessage, canSelectComputer, computerDisplayStatus } from '../../hooks/computers/computerAvailability';
import type { ComputerLifecycleRequest } from '../../hooks/computers/ComputerLifecycleRequests';
import type { ComputersService } from '../../services/ComputersService';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import { ComputerWorkspaces } from './components/ComputerWorkspaces';
import './ComputersPage.css';

const computerActionFailures = new Map([
  ['computer_conflict', 'Active work, retained storage, or another original request may prevent this action.'],
  ['computer_not_found', 'This Computer is no longer available to this account.'],
  ['computer_invalid_request', 'The server rejected this request.'],
]);

function actionFailure(error: unknown): string {
  if (error instanceof ApiClientError && error.code) {
    const explanation = computerActionFailures.get(error.code) ?? 'The server did not confirm this action.';
    return `${explanation} Code: ${error.code}. Keep the original request ID; refresh or explicitly reconcile that same request.`;
  }
  return 'Action was not confirmed. Keep its original request ID. Refresh only reads state; reconcile the same request explicitly.';
}

function profileLabel(id: string) {
  return id === 'local-docker' || id === 'legacy-docker' ? 'Local Docker' : id;
}

function computerProfileLabel(computer: Computer) {
  const { profileId, provider } = computer.placement;
  return provider === 'docker' && !computer.resources ? profileLabel(profileId) : profileId;
}

function profileOptionLabel(id: string, { computers, workspacePoolIds }: ReturnType<typeof useComputers>) {
  if (id !== 'local-docker') return profileLabel(id);
  // The advertised ID alone can also refer to a machine or a Kubernetes pool.
  const known = computers.filter(row => row.placement.profileId === id && row.defaultProfileId !== 'legacy-docker');
  if (workspacePoolIds.includes(id) || !known.length || known.some(row => computerProfileLabel(row) === id)) return id;
  return profileLabel(id);
}

function computerSummary(computer: Computer, offerName?: string) {
  if (computer.hosted) {
    return [offerName !== computer.name ? offerName : undefined, 'Azure', computer.hosted.location].filter(Boolean).join(' · ');
  }
  const profile = computerProfileLabel(computer);
  if (profile !== computer.placement.profileId) return profile === computer.name ? 'Standalone workspace' : profile;
  return `${profile} · ${computer.placement.provider}`;
}

function ComputerDetails({ id, ownerId, service }: Readonly<{ id: string; ownerId: string; service: ComputersService }>) {
  const [context, setContext] = useState({ id, ownerId, service });
  const [computer, setComputer] = useState<Computer>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0), request = useRef(0);
  useEffect(() => {
    const revision = ++request.current;
    setContext({ id, ownerId, service });
    setLoading(true);
    setComputer(undefined);
    setError('');
    service.inspect(id).then(value => {
      if (value.id !== id || value.userId !== ownerId) throw new Error('Computer observation differs.');
      if (revision === request.current) setComputer(value);
    }).catch(() => {
      if (revision === request.current) setError('Computer details unavailable. Refresh details to read them again.');
    }).finally(() => { if (revision === request.current) setLoading(false); });
    return () => { request.current++; };
  }, [id, ownerId, service, refresh]);
  const matches = context.id === id && context.ownerId === ownerId && context.service === service;
  const visibleComputer = matches ? computer : undefined;

  const detailStatus = visibleComputer && computerDisplayStatus(visibleComputer);
  const detailBlock = blockedStateMessage(detailStatus);
  return <section className="computer-details" aria-label="Computer details">
    <button type="button" disabled={!matches || loading} onClick={() => setRefresh(value => value + 1)}>Refresh details</button>
    {(!matches || loading) && <p><output>Loading Computer details…</output></p>}
    {matches && error && <p role="alert">{error}</p>}
    {visibleComputer && <dl>
      <dt>Computer ID</dt><dd><code>{visibleComputer.id}</code></dd>
      <dt>State</dt><dd>{detailBlock?.label ?? detailStatus?.replaceAll('_', ' ')}{detailBlock && <p>{detailBlock.help}</p>}</dd>
      <dt>Execution profile</dt><dd>{computerProfileLabel(visibleComputer)}</dd>
      <dt>Profile revision</dt><dd><code>{visibleComputer.placement.profileRevision}</code></dd>
      <dt>Provider</dt><dd>{visibleComputer.placement.provider}</dd>
      <dt>Computer revision</dt><dd>{visibleComputer.revision}</dd>
      <dt>Assignment generation</dt><dd>{visibleComputer.assignmentGeneration}</dd>
      <dt>Last updated</dt><dd>{new Date(visibleComputer.updatedAt).toLocaleString()}</dd>
    </dl>}
  </section>;
}

function ComputerPageContent({ state }: Readonly<{ state: ReturnType<typeof useComputers> }>) {
  const { computers, cursor, loading, error, refresh, operate, service, requests, requestsError, canOperate } = state;
  const [name, setName] = useState(''), [profileId, setProfileId] = useState('');
  const [busy, setBusy] = useState(''), [notice, setNotice] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [adding, setAdding] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const profileAvailable = !profileId || state.executionProfiles.includes(profileId);
  useEffect(() => {
    if (adding) nameInput.current?.focus();
  }, [adding]);

  const create = async (event: SyntheticEvent, personalProfileId?: string) => {
    event.preventDefault();
    if (!canOperate || busy || (!personalProfileId && !profileAvailable)) return;

    setBusy('create');
    setNotice('');
    try {
      const input = personalProfileId
        ? { name: 'My Computer', profileId: personalProfileId }
        : { name: name.trim(), ...(profileId ? { profileId } : {}) };
      await service.create(input);
      setName('');
      setProfileId('');
      setAdding(false);
      await refresh();
    } catch {
      setNotice('Computer creation was not confirmed. Refresh before creating another Computer. Check its name and configured profile.');
    } finally {
      setBusy('');
    }
  };

  const changeDefault = async (id: string | null) => {
    if (!canOperate || busy) return;
    setBusy('default');
    setNotice('');
    try {
      await service.setPreference(id);
      await refresh();
    }
    catch { setNotice('Your default Computer could not be saved. Refresh and try again.'); }
    finally { setBusy(''); }
  };
  const act = async (id: string, action: ComputerLifecycleAction, original?: ComputerLifecycleRequest) => {
    if (!canOperate || busy) return;
    if (action === 'delete' && !original && !window.confirm('Delete this Computer? All retained workspaces must be deleted separately first.')) return;
    setBusy(id);
    setNotice('');
    try {
      await operate(id, action, original);
      setNotice('The server confirmed this original request. Refresh reads its current state.');
    }
    catch (error_) { setNotice(actionFailure(error_)); }
    finally { setBusy(''); }
  };
  return <main className="computers-page workspace-page-scroll" aria-labelledby="computers-title">
    <div className="workspace-page-body">
      <WorkspacePageHeader title="Computers" icon={<FiMonitor />}
          description="Manage the computers and workspaces GAIA can use in chat." id="computers-title">
        <button type="button" className="computer-refresh" title="Refresh" aria-label="Refresh"
          disabled={loading || !!busy} onClick={() => void refresh()}>
          <RefreshRounded />
        </button>
        <button type="button" className="computer-primary" aria-expanded={adding}
          aria-controls={adding ? "computer-create-form" : undefined} onClick={() => setAdding(!adding)}>
          <AddRounded /> Add Computer
        </button>
      </WorkspacePageHeader>
      {adding && <form id="computer-create-form" onSubmit={event => void create(event)} className="computer-create">
        <label>Computer name<input ref={nameInput} required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        <label>{"Execution profile"}
          <select value={profileId} onChange={event => setProfileId(event.target.value)}>
            <option value="">Installation default</option>
            {!profileAvailable && <option value={profileId} disabled>{profileOptionLabel(profileId, state)} (unavailable)</option>}
            {state.executionProfiles.map(id => <option key={id} value={id}>{profileOptionLabel(id, state)}</option>)}
          </select>
        </label>
        <button type="submit" disabled={!canOperate || !!busy || !name.trim() || !profileAvailable}>Create Computer</button>
      </form>}
      {(notice || error) && <p role="alert">{notice || error}</p>}
      {requestsError && <p role="alert">{requestsError}</p>}
      {!!requests.length && <section className="computer-requests" aria-label="Unconfirmed Computer requests">
        <h2>Unconfirmed requests</h2>
        <p>These original requests were retained before sending. Refresh only reads current Computer state; it does not retry an action or establish its original outcome. Reconcile sends only that original action and request ID. Failed and uncertain requests keep their original IDs.</p>
        <ul>{requests.map(original => <li key={original.operationId} aria-label={`Original request ${original.operationId}`}>
          <span>{original.action} · Computer <code>{original.computerId}</code></span>
          <span>Original request <code>{original.operationId}</code></span>
          <button type="button" disabled={!canOperate || !!busy} onClick={() => void act(original.computerId, original.action, original)}>Reconcile original request</button>
        </li>)}</ul>
      </section>}
      {loading && <p><output>Loading Computers…</output></p>}
      {!loading && !error && state.offers.filter(offer => !computers.some(row => row.defaultProfileId === offer.id)).map(offer =>
        <div key={offer.id} className="computer-actions">
          <button type="button" className="computer-primary" disabled={!canOperate || !!busy}
            onClick={event => void create(event, offer.id)}>Set up {offer.name}</button>
          {computerOfferDetail(offer) && <span>{computerOfferDetail(offer)}</span>}
        </div>)}
      {!loading && !error && !computers.length && !state.offers.length && (
        <div className="workspace-empty">
          <FiMonitor aria-hidden="true" />
          <h2>No Computers yet</h2>
          <p>Existing workspaces appear here automatically.</p>
        </div>
      )}
      {state.defaultComputerId && <button type="button" disabled={!canOperate || !!busy} onClick={() => void changeDefault(null)}>Clear account default</button>}
      <div className="computer-list">{computers.map(computer => {
        const awaitingOriginal = requests.some(original => original.computerId === computer.id);
        const displayStatus = computerDisplayStatus(computer);
        const blockedState = blockedStateMessage(displayStatus);
        const canWithdrawStart = computer.status === 'starting' && computer.hostedCapacityLimit === 'provisioned_computers';
        const offer = computer.hosted && state.offers.find(item => item.id === computer.defaultProfileId);
        return <article key={computer.id} aria-label={computer.name}>
          <div className="computer-summary"><span className="computer-glyph"><ComputerOutlined /></span>
            <div className="computer-identity"><h2>{computer.name}</h2><p>{computerSummary(computer, offer?.name)}</p></div>
            <span className="computer-state" data-state={displayStatus}>{blockedState?.label ?? (computer.hostedCapacityLimit ? 'Capacity unavailable'
              : computer.hosted && displayStatus === 'starting' ? 'Preparing' : displayStatus.replaceAll('_', ' '))}</span></div>
          {blockedState && <p>{blockedState.help}</p>}
          {computer.resources && <p>{computerResources(computer.resources)}</p>}
          {offer?.costEstimate && <p>{offer.costEstimate}</p>}
          {computer.hostedCapacityLimit && <output>Waiting for {computer.hostedCapacityLimit.replaceAll('_', ' ')} capacity.
            Your request is saved. An installation operator can free capacity or raise this limit.</output>}
          <div className="computer-actions">
            {!error && !loading && canSelectComputer(computer) && <Link className="computer-primary" to={`/?computerId=${encodeURIComponent(computer.id)}`}>Use in chat <ArrowOutwardRounded /></Link>}
            {computer.id === state.defaultComputerId ? <span>Account default</span> :
              canSelectComputer(computer) && <button type="button" disabled={!canOperate || !!busy} onClick={() => void changeDefault(computer.id)}>Make account default</button>}
            {computer.status === 'stopped' && <button type="button" disabled={!canOperate || !!busy || awaitingOriginal} onClick={() => void act(computer.id, 'start')}>Start</button>}
            <button type="button" onClick={() => setExpanded(expanded === computer.id ? undefined : computer.id)} aria-expanded={expanded === computer.id}>Details and workspaces</button>
            <details className="computer-manage"><summary>Manage</summary><div className="computer-manage-options">
              <p>{computer.hosted ? 'Stopping deallocates the Azure VM. Files stay on its retained disk.' : 'Stopping a local Computer pauses new work. Docker keeps running.'}</p>
              {(['start', 'drain', 'stop', 'delete'] as const).filter(action =>
                (action !== 'start' || !['ready', 'stopped'].includes(computer.status))
                && (!computer.hosted || action !== 'delete' && !(action === 'stop' && computer.status === 'stopped'))
              ).map(action => <button type="button" key={action} data-action={action}
                disabled={!canOperate || !!busy || awaitingOriginal || (['starting', 'stopping', 'deleting'].includes(computer.status) && !(action === 'stop' && canWithdrawStart)) || (action === 'drain' && computer.status !== 'ready')}
                onClick={() => void act(computer.id, action)}>{action === 'stop' && canWithdrawStart ? 'Cancel start' : action[0].toUpperCase() + action.slice(1)}</button>)}
            </div></details>
          </div>
          {expanded === computer.id && <>
            <ComputerDetails key={`${computer.id}:details:${displayStatus}`} id={computer.id} ownerId={computer.userId} service={service} />
            <ComputerWorkspaces key={`${computer.id}:workspaces`} id={computer.id} service={service} />
          </>}
        </article>;
      })}</div>
      {cursor && <button type="button" disabled={loading || !!busy} onClick={() => void refresh(cursor)}>Load more Computers</button>}
    </div>
  </main>;
}

export default function ComputersPage() {
  const state = useComputers();
  return <ComputerPageContent key={state.scope} state={state} />;
}
