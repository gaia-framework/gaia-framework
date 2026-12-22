import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildSettingsHash } from '../../components/Modals/Settings/settingsRoute';
import { useServices } from '../../hooks/useServices';
import { useSettings } from '../../hooks/useSettings';

const toolLabels = {
  list_integrations: 'List my connected accounts',
  find_desk_items: 'Look up mail, people and files',
  prepare_desk_mail: 'Prepare and revise email for review',
  prepare_desk_action: 'Summarize mail and prepare changes to mail, contacts or files',
  track_mail_reply: 'Propose a follow-up on a sent message',
  schedule_mail_briefing: 'Propose a scheduled inbox check',
  list_mail_tracking: 'List my follow-ups and inbox briefings',
  cancel_mail_tracking: 'Propose stopping a mail check',
};

export type MailTool = keyof typeof toolLabels;

function toolsFor(tool: MailTool): MailTool[] {
  if (tool === 'cancel_mail_tracking') return ['list_mail_tracking', tool];
  if (tool === 'schedule_mail_briefing') return ['list_integrations', tool];

  return ['list_integrations', 'find_desk_items', tool];
}

function useMailToolCatalog() {
  const { toolService } = useServices();
  const [catalog, setCatalog] = useState<Set<string> | null>();
  useEffect(() => {
    let active = true;
    void toolService.listTools().then(tools => {
      if (!active) return;
      const builtIn = tools.filter(group => group.provider === 'gaia-framework'
        && (group.id === 'integrations' || group.id === 'insights'));
      setCatalog(new Set(builtIn.flatMap(group => group.functions.map(fn => fn.name))));
    }).catch(() => { if (active) setCatalog(null); });

    return () => { active = false; };
  }, [toolService]);

  return catalog;
}

export default function MailToolSettings({ tool, busy }: Readonly<{ tool: MailTool; busy: boolean }>) {
  const { settings, setSettings } = useSettings();
  const catalog = useMailToolCatalog();
  if (catalog === undefined) return <p role="status">Checking mail tools…</p>;
  if (!catalog) return <p role="status">Couldn’t check mail tools. You can still ask GAIA for help.</p>;
  const tools = toolsFor(tool);

  function update(name: MailTool, checked: boolean) {
    setSettings(current => ({ ...current, enabledTools: { ...current.enabledTools, [name]: checked } }));
  }

  return <fieldset className="desk-tools" disabled={busy}>
    <legend>Chat tools for this request</legend>
    <p>Check the tools GAIA can use. Changes apply to other chats in this browser. Account permissions stay the same.</p>
    {tools.map(name => <label key={name}>
      <input type="checkbox" checked={catalog.has(name) && !!settings.enabledTools?.[name]}
        disabled={!catalog.has(name)} onChange={event => update(name, event.target.checked)} />
      <span>{toolLabels[name]}{!catalog.has(name) && ' · unavailable on this server'}</span>
    </label>)}
    <p>{settings.realtimeUseSelectedTools ? 'Realtime voice uses the tools enabled in ' : 'To use these tools in realtime voice, turn on voice access in '}
      <Link to={{ hash: buildSettingsHash('tools') }}>Tool settings</Link>.</p>
    {(tool === 'schedule_mail_briefing' || tool === 'track_mail_reply') && <p>
      For background checks, enable follow-ups and mailbox access in <Link to="/insights?view=settings">Insights settings</Link>.
    </p>}
  </fieldset>;
}
