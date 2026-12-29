import type { SpeechOptions, VoiceOption, VoiceChoice } from '@gaia-framework/code-preview-client';
import { FiMoon, FiSun, FiServer, FiUser, FiLogOut } from 'react-icons/fi';
import { choose, providerLabel, type Preferences } from './Preferences';
import { DeviceCheck } from './DeviceCheck';

function VoiceFields({
  options,
  current,
  change,
  section,
}: Readonly<{
  options: VoiceOption[];
  current?: VoiceChoice;
  change: (value?: VoiceChoice) => void;
  section: string;
}>) {
  if (!options.length) return <p>No voices are available on this server.</p>;
  const providers = Array.from(new Set(options.map((model) => model.provider)));
  if (!current)
    return (
      <div>
        <p role="alert">Your saved provider is unavailable. Choose a replacement to continue.</p>
        <label>
          Provider{' '}
          <select
            aria-label={section + ' provider'}
            value=""
            onChange={(e) => change(choose(options.filter((x) => x.provider === e.target.value)))}
          >
            <option value="" disabled>
              Choose provider
            </option>
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerLabel(p)}
              </option>
            ))}
          </select>
        </label>
      </div>
    );
  const models = options.filter((x) => x.provider === current.provider);
  const voices = models.find((x) => x.model === current.model)?.voices ?? [];
  return (
    <div className="speech-fields">
      <label>
        Provider{' '}
        <select
          aria-label={section + ' provider'}
          value={current.provider}
          onChange={(e) => change(choose(options.filter((x) => x.provider === e.target.value)))}
        >
          {providers.map((p) => (
            <option key={p} value={p}>
              {providerLabel(p)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Model{' '}
        <select
          aria-label={section + ' model'}
          value={current.model}
          onChange={(e) => change(choose(models, { ...current, model: e.target.value }))}
        >
          {models.map((m) => (
            <option key={m.model} value={m.model}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Voice{' '}
        <select
          aria-label={section + ' voice'}
          value={current.voice}
          onChange={(e) => {
            const voice = voices.find((v) => v.id === e.target.value);
            if (voice) change({ ...current, voice: voice.id });
          }}
        >
          {voices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

type Props = {
  catalog?: SpeechOptions;
  preferences: Preferences;
  save: (value: Preferences) => void;
  light: boolean;
  toggle: () => void;
  logout: () => void;
  models: string[];
  codingModel: string;
  selectModel: (model: string) => void;
};

export function SpeechSettings({
  catalog,
  preferences,
  save,
  light,
  toggle,
  logout,
  models,
  codingModel,
  selectModel,
}: Readonly<Props>) {
  return (
    <div className="settings-body">
      <div className="device-row">
        <div>
          <b>
            <FiUser /> {catalog?.account || 'Paired account'}
          </b>
          <span>
            <FiServer /> {location.host}
          </span>
        </div>
        <button type="button" onClick={logout}>
          <FiLogOut /> Disconnect
        </button>
      </div>
      <div className="device-row">
        <h3>Appearance</h3>
        <div className="theme-choices">
          <button
            type="button"
            onClick={() => {
              if (!light) toggle();
            }}
            aria-pressed={light}
          >
            <FiSun />
            Light
          </button>
          <button
            type="button"
            onClick={() => {
              if (light) toggle();
            }}
            aria-pressed={!light}
          >
            <FiMoon />
            Dark
          </button>
        </div>
      </div>
      {!!models.length && (
        <label className="device-row">
          <h3>Default coding model</h3>
          <select
            value={preferences.codingModel || codingModel}
            onChange={(e) => {
              const model = models.find((id) => id === e.target.value);
              if (!model) return;
              selectModel(model);
              save({ ...preferences, codingModel: model });
            }}
          >
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
      )}
      <section>
        <h3>Read aloud</h3>
        <p>Send saved answers to this provider for text-to-speech playback.</p>
        {catalog && (
          <VoiceFields
            section="Read aloud"
            options={catalog.tts}
            current={preferences.tts}
            change={(tts) => save({ ...preferences, tts })}
          />
        )}
      </section>
      <section>
        <h3>Voice calls</h3>
        <p>The voice model handles conversation. The coding model works on the repository.</p>
        {catalog && (
          <VoiceFields
            section="Call"
            options={catalog.calls}
            current={preferences.calls}
            change={(calls) => save({ ...preferences, calls })}
          />
        )}
        <DeviceCheck />
      </section>
      <p>Preferences are saved on this device. Changing the coding default applies to new tasks.</p>
    </div>
  );
}
