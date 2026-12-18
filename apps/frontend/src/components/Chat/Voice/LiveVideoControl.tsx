import { useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import VideocamOutlinedIcon from '@mui/icons-material/VideocamOutlined';
import ScreenShareOutlinedIcon from '@mui/icons-material/ScreenShareOutlined';
import type { CameraStreamOptions } from '../../../hooks/voice/streamCallVideo';
import { useCallVideo } from '../../../hooks/voice/useCallVideo';
import './LiveVideoControl.css';

interface LiveVideoControlProps {
  send: (jpeg: string) => boolean;
  streamOptions?: CameraStreamOptions;
  providerDelegation?: boolean;
}

export function LiveVideoControl({ send, providerDelegation, streamOptions }: LiveVideoControlProps) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const { preview, capture, cameras, pending, error, start, stop, shareCamera, fallback } = useCallVideo(send, streamOptions);
  const screen = capture?.source === 'screen';
  const sharing = capture?.sharing;
  const canShareScreen = typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  function toggle() {
    if (expanded) stop();

    setExpanded(!expanded);
  }

  return <>
    <Button className="voice-video-toggle" size="sm" variant={sharing ? 'danger' : 'outline-secondary'}
      aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={toggle}>
      {screen ? <ScreenShareOutlinedIcon fontSize="small" /> : <VideocamOutlinedIcon fontSize="small" />}
      {sharing ? 'Stop sharing' : expanded ? 'Cancel' : 'Share video'}
    </Button>
    {expanded && <section id={id} className="voice-video" aria-label="Share video">
      <video ref={preview} hidden={!capture} muted playsInline aria-label="Your video preview" />
      {capture ? <div className="voice-video-controls">
        <strong role="status" className={sharing ? 'voice-video-live' : undefined}>
          {sharing ? (screen ? 'Sharing screen' : 'Sharing camera') : 'Private preview'}
        </strong>
        {!screen && (cameras.length > 1
          ? <Form.Select size="sm" aria-label="Camera" value={capture.deviceId ?? ''}
            onChange={event => void start('camera', event.target.value)}>
            {!cameras.some(device => device.deviceId === capture.deviceId) &&
              <option value={capture.deviceId ?? ''} disabled>{capture.label || 'Current camera'}</option>}
            {cameras.map((camera, index) =>
              <option key={camera.deviceId} value={camera.deviceId}>{camera.label || 'Camera ' + (index + 1)}</option>)}
          </Form.Select>
          : capture.label && <span className="voice-camera-name" title={capture.label}>{capture.label}</span>)}
        {sharing
          ? <p>{streamOptions && !fallback ? `Live video up to ${streamOptions.fps} fps.` : 'Up to one frame per second.'} Muting your mic keeps video on.</p>
          : <>
            <p>Only you can see this until you share.</p>
            <Button size="sm" onClick={shareCamera}>Share camera</Button>
          </>}
      </div> : <div className="voice-video-controls">
        <strong>{canShareScreen ? 'Share your camera or screen' : 'Share your camera'}</strong>
        <p>{streamOptions ? 'The voice model samples your live video. GAIA doesn’t save it.'
          : 'GAIA sends up to one frame per second to the voice model and doesn’t save the video.'}</p>
        {providerDelegation && <p>With Provider (Responses), the model handling a task can also receive sampled frames, even briefly after you stop.</p>}
        <div className="voice-video-actions">
          <Button size="sm" disabled={!!pending} onClick={() => void start('camera')}>
            <VideocamOutlinedIcon fontSize="small" /> Preview camera
          </Button>
          {canShareScreen && <Button size="sm" disabled={!!pending} variant="outline-secondary"
            onClick={() => void start('screen')}>
            <ScreenShareOutlinedIcon fontSize="small" /> Share screen
          </Button>}
        </div>
        {pending && <p role="status">{pending === 'screen' ? 'Choose what to share…' : 'Opening camera…'}</p>}
        {error && <p role="alert">{error}</p>}
      </div>}
    </section>}
  </>;
}
