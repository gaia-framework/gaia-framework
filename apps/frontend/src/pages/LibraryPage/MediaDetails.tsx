import { useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { useTheme } from '../../hooks/useTheme';
import { formatBytes, mediaTitle } from './mediaPresentation';
import SavedAudio from './SavedAudio';
import type { MediaDto } from '@gaia-framework/browser-sdk';

export default function MediaDetails({ item, error, music, onEditMusic, onClose }: Readonly<{
  item?: MediaDto;
  error: string;
  music?: boolean;
  onEditMusic?: () => void;
  onClose: () => void;
}>) {
  const { theme } = useTheme();
  const title = music ? 'Music details' : !item || item.type === 'video' ? 'Video details' : 'Media details';

  return (
    <Modal show centered scrollable dialogClassName="library-dialog library-video-dialog"
      onHide={onClose} data-bs-theme={theme} aria-label={title}>
      <Modal.Header closeButton><Modal.Title>{title}</Modal.Title></Modal.Header>
      <Modal.Body>
        {item ? <MediaInfo item={item} /> : <p role="status">{error || (music ? 'Loading music…' : 'Loading video…')}</p>}
      </Modal.Body>
      <Modal.Footer>
        {onEditMusic && <Button variant="outline-secondary" onClick={onEditMusic}>Edit music</Button>}
        <Button onClick={onClose}>Done</Button>
      </Modal.Footer>
    </Modal>
  );
}

function MediaInfo({ item }: Readonly<{ item: MediaDto }>) {
  const [dimensions, setDimensions] = useState(item.resolution);
  const [seconds, setSeconds] = useState(item.duration);
  const [copyStatus, setCopyStatus] = useState('');
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const prompt = item.prompt;
  const fileName = item.fileName;

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(label + ' copied.');
    } catch {
      setCopyStatus('Select the text and copy it manually.');
    }
  }

  return (
    <div className="library-video-layout">
      {item.type === 'image' && (
        <div className="library-video-stage">
          <img src={item.signedUrl} alt={fileName || 'Saved image'}
            onLoad={({ currentTarget }) => setDimensions({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })} />
        </div>
      )}
      {item.type === 'audio' && <div>
        {item.metadata?.music === true && typeof item.metadata.songTitle === 'string' &&
          <h3 className="h5 mb-3">{mediaTitle(item, 250)}</h3>}
        <SavedAudio key={item.id} item={item} label="Saved audio playback" />
      </div>}
      {item.type === 'video' && <div className="library-video-stage">
        <video aria-label="Saved video playback" controls playsInline src={item.signedUrl}
          onError={() => setPlaybackFailed(true)}
          onLoadedMetadata={({ currentTarget }) => {
            if (currentTarget.videoWidth && currentTarget.videoHeight) {
              setDimensions({ width: currentTarget.videoWidth, height: currentTarget.videoHeight });
            }
            if (Number.isFinite(currentTarget.duration)) setSeconds(currentTarget.duration);
          }} />
        {playbackFailed && <p role="alert">Video playback is unavailable.</p>}
      </div>}
      <div className="library-video-info">
        <dl className="library-video-facts">
          {item.generationModel && <div><dt>Model</dt><dd>{item.generationModel}</dd></div>}
          {seconds != null && <div><dt>Duration</dt><dd>{Number(seconds.toFixed(1))} s</dd></div>}
          {dimensions && <div><dt>Resolution</dt><dd>{dimensions.width} × {dimensions.height}</dd></div>}
          <div><dt>Type</dt><dd>{item.mimeType}</dd></div>
          <div><dt>Size</dt><dd>{formatBytes(item.fileSize)}</dd></div>
          <div><dt>Created</dt><dd>{new Date(item.createdAt).toLocaleString()}</dd></div>
        </dl>
        {prompt && <section className="library-video-prompt">
          <div><h3>Prompt</h3><button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => copy(prompt, 'Prompt')}>{copyStatus === 'Prompt copied.' ? 'Copied' : 'Copy prompt'}</button></div>
          <p>{prompt}</p>
        </section>}
        {typeof item.metadata?.songText === 'string' && <section className="library-video-prompt">
          <div><h3>Song text</h3>
            <button type="button" className="btn btn-sm btn-outline-secondary"
              onClick={() => copy(String(item.metadata?.songText), 'Song text')}>
              {copyStatus === 'Song text copied.' ? 'Copied' : 'Copy text'}
            </button>
          </div>
          <p>{item.metadata.songText}</p>
        </section>}
        {fileName && <dl className="library-video-filename"><dt>Filename</dt><dd><span>{fileName}</span>
          <button type="button" className="btn btn-link btn-sm" onClick={() => copy(fileName, 'Filename')}>{copyStatus === 'Filename copied.' ? 'Copied' : 'Copy filename'}</button>
        </dd></dl>}
        <span className={copyStatus.endsWith('copied.') ? 'visually-hidden' : ''} role="status">{copyStatus}</span>
      </div>
    </div>
  );
}
