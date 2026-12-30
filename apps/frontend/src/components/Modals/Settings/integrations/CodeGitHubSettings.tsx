import { useContext, useEffect, useState } from 'react';
import type { CodeClient } from '@gaia-framework/code-preview-client';
import { ServicesContext } from '../../../../contexts/ServicesContext';

type Preferences = Awaited<ReturnType<CodeClient['githubPreferences']>>;
type Level = Preferences['level'];
const labels = { read: 'Read only', contribute: 'Contribute', maintain: 'Maintain' };
const levels = Object.keys(labels) as Level[];

export function CodeGitHubSettings() {
  const api = useContext(ServicesContext)?.codeService;
  const [state, setState] = useState<Preferences>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let active = true;
    setState(undefined);
    if (api?.githubPreferences) void api.githubPreferences().then(data => {
      if (active) setState(data);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api]);
  if (!api || !state?.choices?.length) return null;
  const unique = [...new Set(state.choices.map(choice => choice.repository))];
  const visible = unique.filter(name => state.choices.some(choice => choice.repository === name &&
    [name, choice.host, choice.name].some(text => text.toLowerCase().includes(query.trim().toLowerCase()))));
  const options = (name?: string) => levels.map((value, index) => <option key={value} value={value}
    disabled={!!name && !state.choices.some(choice => choice.repository === name && levels.indexOf(choice.maximum) >= index)}>
    {labels[value]}</option>);
  async function save() {
    if (!state || !api) return;
    setBusy(true);
    try {
      const { version, level, repositories } = state;
      const updated = await api.githubPreferences({ version, level,
        repositories: Object.fromEntries(Object.entries(repositories).filter(([repo]) => unique.includes(repo))) });
      setState(updated);
      setNotice('Saved. Pair affected Code clients again.');
    } catch { setNotice('Refresh GitHub settings and sign in again before retrying.'); }
    finally { setBusy(false); }
  }
  return <details className="border rounded-3 p-3 my-3">
    <summary>GAIA Code access · {unique.length} {unique.length === 1 ? 'repository' : 'repositories'}</summary>
    <p className="text-body-secondary mt-3">Code uses this GitHub connection. Contribute allows pushes and pull requests.
      Maintain also allows approved merges and releases. Repository and host restrictions still apply.</p>
    <fieldset disabled={busy}>
      <label className="d-block mb-3">
        <span>Default for approved repositories</span>
        <select className="form-select" value={state.level} onChange={event => {
          setNotice(''); setState({ ...state, level: event.target.value as Level });
        }}>{options()}</select>
      </label>
      {unique.length > 3 && <input type="search" className="form-control mb-3" value={query}
        aria-label="Find an approved repository" placeholder="Search by repository or host" onChange={event => setQuery(event.target.value)} />}
      {!visible.length && <p>No matching repositories.</p>}
      {visible.map(name => <label key={name} className="d-block mb-3">
        {name}
        <small className="d-block text-body-secondary">{state.choices.filter(item => item.repository === name)
          .map(item => item.host + ' · up to ' + labels[item.maximum]).join(', ')}</small>
        <select className="form-select" value={state.repositories[name] ?? ''} onChange={event => {
          const repositories = { ...state.repositories };
          if (event.target.value) repositories[name] = event.target.value as Level;
          else delete repositories[name];
          setState({ ...state, repositories }); setNotice('');
        }}><option value="">Default · {labels[state.level]}</option>{options(name)}</select>
      </label>)}
      <p className="small">Changing access can interrupt sessions and require pairing again.</p>
      <button type="button" className="btn btn-primary" onClick={() => void save()}>Save Code access</button>
      <output className="ms-2">{notice}</output>
    </fieldset>
  </details>;
}
