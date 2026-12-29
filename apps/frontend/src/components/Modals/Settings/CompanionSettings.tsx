import { useContext, type ReactNode } from 'react';
import { Form } from 'react-bootstrap';
import { AuthContext } from '../../../contexts/AuthContext';
import { useSettings } from '../../../hooks/useSettings';
import type { CompanionPreferences } from '../../../types';
import { companionPreferences, saveCompanionPreferences } from '../../../utils/companionPreferences';
import CompanionPreview from './CompanionPreview';
import './CompanionSettings.css';

interface RowProps {
  id: string;
  label: string;
  help: ReactNode;
  children: ReactNode;
}

function Row({ id, label, help, children }: Readonly<RowProps>) {
  return <div className="companion-settings__row">
    <Form.Label htmlFor={id}>{label}</Form.Label>
    {children}
    <div className="settings-help-text" id={id + '-help'}>{help}</div>
  </div>;
}

export default function CompanionSettings() {
  const userId = useContext(AuthContext)?.currentUser?.id;
  const { settings, setSettings } = useSettings();
  const prefs = companionPreferences(settings, userId);
  const enabled = prefs.enabled !== false;
  const change = (patch: Partial<CompanionPreferences>) => {
    if (userId) setSettings(current => saveCompanionPreferences(current, userId, patch));
  };

  return <fieldset className="companion-settings" disabled={!userId}>
    <legend className="visually-hidden">AI Companion</legend>
    <Row id="companion-enabled" label="Enable AI Companion"
      help={enabled
        ? 'Choose where the companion appears. Turn off to hide it everywhere.'
        : 'No companion requests are sent. Turn it back on to restore your choices.'}>
      <Form.Check type="switch" role="switch" id="companion-enabled" checked={enabled}
        aria-describedby="companion-enabled-help" onChange={event => change({ enabled: event.currentTarget.checked })} />
    </Row>
    {enabled && <CompanionOptions prefs={prefs} change={change} />}
    <div className="companion-settings__footer">
      <span>Saved for this account on this browser.</span>
      {enabled && <button type="button" onClick={() => change(companionPreferences(undefined, userId))}>
        Reset to defaults
      </button>}
    </div>
  </fieldset>;
}

interface CompanionOptionsProps {
  prefs: CompanionPreferences;
  change: (patch: Partial<CompanionPreferences>) => void;
}

function CompanionOptions({ prefs, change }: Readonly<CompanionOptionsProps>) {
  const toggle = (id: string, key: 'auto' | 'personalize' | 'still') => (
    <Form.Check type="switch" id={id} checked={prefs[key]} aria-describedby={id + '-help'}
      onChange={event => change({ [key]: event.currentTarget.checked })} />
  );

  return <>
    <CompanionPreview style={prefs.style} onStyle={style => change({ style })} still={prefs.still} />
    <Row id="auto-companion" label="Show in new voice calls"
      help="You can also turn it on mid-call. Reactions use up to four caption lines or a task status and add AI usage.">
      {toggle('auto-companion', 'auto')}
    </Row>
    <Row id="companion-text" label="Text chats"
      help="Activity stays local. Expressive uses up to 480 characters of your new message in the open chat and can send task status separately. Extra AI usage applies.">
      <Form.Select id="companion-text" aria-describedby="companion-text-help" value={prefs.text}
        onChange={event => {
          const text = event.currentTarget.value;
          change({ text: text === 'activity' || text === 'expressive' ? text : 'off' });
        }}>
        <option value="off">Off</option>
        <option value="activity">Activity</option>
        <option value="expressive">Expressive (AI)</option>
      </Form.Select>
    </Row>
    <Row id="companion-background" label="Background tasks"
      help="After you leave a chat, see approvals and results in a small window. All activity also shows work in progress.">
      <Form.Select id="companion-background" aria-describedby="companion-background-help" value={prefs.background}
        onChange={event => {
          const background = event.currentTarget.value;
          change({ background: background === 'important' || background === 'all' ? background : 'off' });
        }}>
        <option value="off">Off</option>
        <option value="important">Key updates</option>
        <option value="all">All activity</option>
      </Form.Select>
    </Row>
    <Row id="personalize-companion" label="Personalize AI reactions"
      help="Let the reaction model use short excerpts from your preferences and Adaptive Identity, except in fresh chats.">
      {toggle('personalize-companion', 'personalize')}
    </Row>
    <Row id="still-companion" label="Always show a still image"
      help="Still images and reduced motion both skip AI reactions.">
      {toggle('still-companion', 'still')}
    </Row>
  </>;
}
