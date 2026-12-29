import { useSyncExternalStore, type RefCallback } from 'react';
import { Button, Form, Spinner } from 'react-bootstrap';
import CallEndRoundedIcon from '@mui/icons-material/CallEndRounded';
import ScreenShareOutlinedIcon from '@mui/icons-material/ScreenShareOutlined';
import VideocamOutlinedIcon from '@mui/icons-material/VideocamOutlined';
import type { useLiveVoiceProtocol } from '../../../hooks/voice/useLiveVoiceProtocol';
import type { useCallVideo } from '../../../hooks/voice/useCallVideo';
import { VoiceAudioButtons } from './VoiceMediaRow';

export type VideoCallState = Pick<ReturnType<typeof useLiveVoiceProtocol>,
  'microphoneMuted' | 'outputMuted' | 'setMicrophoneMuted' | 'setOutputMuted' | 'entries' | 'previews'>;

interface VideoOverlayProps {
  title: string;
  video: ReturnType<typeof useCallVideo>;
  fps?: number;
  live: VideoCallState;
  onClose: () => void;
  onEnd?: () => void;
  review: RefCallback<HTMLDivElement>;
}

function CameraCaption({ live }: Readonly<{ live: VideoCallState }>) {
  const captions = useSyncExternalStore(live.previews.subscribe, live.previews.getSnapshot);
  const latest = captions.at(-1) ?? live.entries.at(-1);

  return <div className="voice-viewfinder-caption" aria-live="off">
    {latest && <>
      <strong>{latest.speaker === 'user' ? 'You' : 'GAIA'}</strong>
      <div dir="auto" key={latest.id} ref={node => { if (node) node.scrollTop = node.scrollHeight; }}>{latest.text}</div>
    </>}
  </div>;
}

function CameraPicker({ video }: Readonly<{ video: VideoOverlayProps['video'] }>) {
  const { capture, cameras, start } = video;
  if (capture?.source !== 'camera') return null;
  if (cameras.length < 2) return null;

  return <Form.Select aria-label="Camera" value={capture.deviceId ?? ''}
    onChange={event => void start('camera', event.target.value)}>
    {!cameras.some(device => device.deviceId === capture.deviceId) &&
      <option value={capture.deviceId ?? ''} disabled>{capture.label || 'Current camera'}</option>}
    {cameras.map((camera, index) =>
      <option key={camera.deviceId} value={camera.deviceId}>{camera.label || 'Camera ' + (index + 1)}</option>)}
  </Form.Select>;
}

function videoStatus({ pending, capture }: VideoOverlayProps['video']) {
  if (pending) return pending === 'screen' ? 'Choose what to share…' : 'Opening camera…';
  if (!capture?.sharing) return 'Private preview';
  return capture.source === 'screen' ? 'Sharing screen' : 'Sharing camera';
}

export function VideoCallOverlay({ title, video, live, fps, onClose, onEnd, review }: Readonly<VideoOverlayProps>) {
  const { capture, pending, shareCamera } = video;
  const screen = (capture?.source ?? pending) === 'screen';
  const sharing = capture?.sharing;
  const rate = fps ? `Up to ${fps} fps` : 'Up to 1 frame per second';

  return <>
    {pending && <div className="voice-viewfinder-loading"><Spinner aria-hidden="true" /></div>}
    <header>
      <div className="voice-viewfinder-status" role="status">
        <strong id={title}>
          {screen ? <ScreenShareOutlinedIcon /> : <VideocamOutlinedIcon />}
          {videoStatus(video)}
        </strong>
        {sharing && <small>{rate}</small>}
      </div>
      <Button variant={sharing ? 'primary' : 'outline-secondary'} onClick={onClose}>
        {sharing ? 'Stop sharing' : 'Cancel'}
      </Button>
    </header>
    <div className="voice-viewfinder-info">
      <CameraPicker video={video} />
      {capture && !sharing && <>
        <p>Only you can see this until you share.</p>
        <Button variant="primary" onClick={shareCamera}>Share camera</Button>
      </>}
      {sharing && live.microphoneMuted && <p>Microphone muted. Video is still on.</p>}
      <div className="voice-viewfinder-review" role="status" ref={review} />
    </div>
    <CameraCaption live={live} />
    <footer aria-label="Call controls">
      <VoiceAudioButtons live={live} ready compact />
      {onEnd && <Button variant="danger" aria-label="End call" title="End call" onClick={() => { onClose(); onEnd(); }}>
        <CallEndRoundedIcon />
      </Button>}
    </footer>
  </>;
}
