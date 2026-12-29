import { useCallback, useId, useState, type RefCallback } from 'react';
import { Button, Modal } from 'react-bootstrap';
import VideocamOutlinedIcon from '@mui/icons-material/VideocamOutlined';
import ScreenShareOutlinedIcon from '@mui/icons-material/ScreenShareOutlined';
import { useTheme } from '../../../hooks/useTheme';
import type { CameraStreamOptions } from '../../../hooks/voice/streamCallVideo';
import { useCallVideo } from '../../../hooks/voice/useCallVideo';
import { VideoCallOverlay, type VideoCallState } from './VideoCallOverlay';
import type { VideoReview } from './VoiceActivity';
import './LiveVideoControl.css';

interface LiveVideoControlProps {
  send: (jpeg: string) => boolean;
  streamOptions?: CameraStreamOptions;
  providerDelegation?: boolean;
  live: VideoCallState;
  onEnd?: () => void;
  reviewRef?: (target?: VideoReview) => void;
}

export function LiveVideoControl({ send, providerDelegation, streamOptions, live, onEnd, reviewRef }: Readonly<LiveVideoControlProps>) {
  const title = useId();
  const { theme } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const video = useCallVideo(send, streamOptions);
  const { preview, capture, pending, error, start, stop } = video;
  const presenting = !!(capture || pending);
  const canShareScreen = typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  const close = useCallback(() => {
    stop();
    setExpanded(false);
  }, [stop]);

  const review = useCallback<RefCallback<HTMLDivElement>>(element => {
    reviewRef?.(element ? { element, closeVideo: close } : undefined);
  }, [close, reviewRef]);

  return <>
    <Button className="voice-video-toggle" size="sm" variant="outline-secondary"
      aria-haspopup="dialog" aria-expanded={expanded} onClick={() => setExpanded(true)}>
      <VideocamOutlinedIcon fontSize="small" /> Share video
    </Button>
    <Modal show={expanded} onHide={close} animation={false} fullscreen={presenting || undefined} centered={!presenting}
      aria-labelledby={title} data-bs-theme={theme}
      dialogClassName={presenting ? 'voice-viewfinder' : 'custom-modal voice-video-start ' + theme}>
      {/* Keep one media element mounted through permissions, preview, sharing and device changes. */}
      <video ref={preview} hidden={!capture} muted playsInline aria-label="Your video preview" />
      {presenting ? <VideoCallOverlay title={title} video={video} live={live} fps={streamOptions?.fps}
        onClose={close} onEnd={onEnd} review={review} /> : <>
        <Modal.Header closeButton>
          <Modal.Title id={title}>Share video</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && <div role="alert" className="alert alert-danger">{error}</div>}
          <p>{streamOptions ? 'The voice model samples your live video. GAIA doesn’t save it.'
            : 'GAIA sends up to one frame per second to the voice model and doesn’t save the video.'}</p>
          {providerDelegation && <p>With Provider (Responses), the model handling a task can also receive sampled frames, even briefly after you stop.</p>}
          <div className="voice-video-actions">
            <Button onClick={() => void start('camera')}>
              <VideocamOutlinedIcon /> Preview camera
            </Button>
            {canShareScreen && <Button variant="outline-secondary" onClick={() => void start('screen')}>
              <ScreenShareOutlinedIcon /> Share screen
            </Button>}
          </div>
        </Modal.Body>
      </>}
    </Modal>
  </>;
}
