import React, { useId } from 'react';
import VolumeDown from '@mui/icons-material/VolumeDown';
import VolumeUp from '@mui/icons-material/VolumeUp';
import { useAudio } from '../../hooks/audio/useAudio';

const VolumeSlider: React.FC = () => {
  const { volume, setVolume } = useAudio();
  const id = useId();
  const percent = Math.round(volume * 100);

  return (
    <section className="mb-4" aria-labelledby={`${id}-label`}>
      <div className="d-flex justify-content-between align-items-center gap-3 mb-2">
        <label id={`${id}-label`} htmlFor={id} className="fw-semibold">Playback volume</label>
        <span className="small" aria-hidden="true">{percent === 0 ? 'Muted' : `${percent}%`}</span>
      </div>
      <div className="d-flex align-items-center gap-3 mb-2">
        <VolumeDown aria-hidden="true" />
        <input
          id={id}
          type="range"
          className="form-range mb-0"
          value={percent}
          onChange={event => setVolume(Number(event.target.value) / 100)}
          aria-describedby={`${id}-help`}
          aria-valuetext={percent === 0 ? 'Muted' : `${percent}%`}
          min={0}
          max={100}
          step={1}
        />
        <VolumeUp aria-hidden="true" />
      </div>
      <p id={`${id}-help`} className="small opacity-75 mb-0">
        Adjust read-aloud speech and saved voice recordings on this browser. Your system volume still applies.
      </p>
    </section>
  );
};

export default VolumeSlider;
