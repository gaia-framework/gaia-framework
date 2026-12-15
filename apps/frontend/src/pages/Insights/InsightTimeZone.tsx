import { useEffect, useId, useState } from 'react';
import Autocomplete from '@mui/material/Autocomplete';
import { useTheme } from '../../hooks/useTheme';
import { deviceZone, timeInZone, zoneKey } from './timeZones';
import '../../components/ModelPicker/ModelPicker.css';
import './InsightTimeZone.css';

const cities = Intl.supportedValuesOf?.('timeZone') ?? [];
const label = (zone: string) => zone.replaceAll('_', ' ');
const search = (value: string) => label(value).trim().toLowerCase().replaceAll('/', ' ');

interface Props {
  value: string;
  disabled: boolean;
  change: (zone: string) => void;
}

export default function InsightTimeZone({ value, disabled, change }: Readonly<Props>) {
  const id = useId();
  const { theme } = useTheme();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  const device = deviceZone();
  const valid = zoneKey(value);
  const different = valid !== zoneKey(device);
  const options = [
    ...new Set(['UTC', ...(zoneKey(device) ? [device] : []), ...(valid ? [value] : []), ...cities]),
  ];
  return (
    <div className="insight-zone">
      <div className="insight-zone-title">
        <label htmlFor={id}>Time zone</label>
        {different && zoneKey(device) && (
          <button type="button" disabled={disabled} onClick={() => change(device)}>
            Use device time zone
          </button>
        )}
      </div>
      <Autocomplete
        id={id}
        disabled={disabled}
        options={options}
        value={valid ? value : null}
        getOptionLabel={label}
        openOnFocus
        selectOnFocus
        blurOnSelect
        disableClearable={Boolean(valid)}
        noOptionsText="Search for a city or UTC"
        filterOptions={(choices, { inputValue }) => {
          const query = search(inputValue);
          const matches = choices.filter((item) => search(item).includes(query));
          // Browsers may expose only an older alias for a city in their list.
          const alias = inputValue.trim().replaceAll(' ', '_');
          if (alias.includes('/') && zoneKey(alias) === alias && !matches.includes(alias))
            matches.unshift(alias);
          return matches;
        }}
        onChange={(_, next) => {
          if (next) change(next);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
        }}
        slotProps={{ popper: { className: 'model-picker-menu ' + theme } }}
        renderInput={({ slotProps }) => (
          <div className="insight-zone-input" ref={slotProps.input.ref}>
            <input
              {...slotProps.htmlInput}
              aria-describedby={id + '-preview'}
              placeholder="Find a city or UTC"
            />
            {slotProps.input.endAdornment}
          </div>
        )}
      />
      <div className="insight-zone-hint" id={id + '-preview'}>
        {valid ? (
          <small>Now · {timeInZone(now, value)}</small>
        ) : (
          <small role="alert">Choose a city or UTC to replace the unsupported zone “{value}”.</small>
        )}
        {different && (
          <small>
            Device · {label(device)} · {timeInZone(now, device)}
          </small>
        )}
        <small>Working hours, quiet hours and briefings stay in this zone when you travel.</small>
      </div>
    </div>
  );
}
