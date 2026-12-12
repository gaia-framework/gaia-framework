import { useEffect, useId, useRef, useState, type ClipboardEvent } from 'react';
import { Alert, Button, Form, InputGroup, Modal, ProgressBar } from 'react-bootstrap';
import { formatBytes, imageUploadError, IMAGE_UPLOAD_TYPES } from './mediaPresentation';
import CloseRounded from '@mui/icons-material/CloseRounded';
import AddPhotoAlternateOutlined from '@mui/icons-material/AddPhotoAlternateOutlined';
import FileUploadOutlined from '@mui/icons-material/FileUploadOutlined';
import { toast } from 'react-toastify';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';

type Entry = { id: number; file: File; name: string; extension: string; error?: string };

function prepare(file: File, id: number): Entry {
  const extension = file.type === 'image/jpeg' ? 'jpg' : file.type.split('/')[1];
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 160) || 'Image';
  return { id, file, name, extension: extension || file.name.split('.').pop() || 'png' };
}

function ImagePreview({ file }: Readonly<{ file: File }>) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <span className="video-reference-thumbnail">{url && <img src={url} alt="" />}</span>;
}

export default function LibraryImageUpload({ onSaved }: Readonly<{ onSaved: () => void }>) {
  const { mediaService } = useServices();
  const { theme } = useTheme();
  const title = useId();
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [warning, setWarning] = useState('');
  const [completed, setCompleted] = useState(0);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  function close() {
    if (active.current) return;
    setEntries([]);
    setWarning('');
    setDragging(false);
    setOpen(false);
  }

  function addFiles(files: FileList) {
    if (active.current || !files.length) return;
    const errors = new Set<string>();
    const additions: Entry[] = [];
    for (const file of Array.from(files)) {
      const error = imageUploadError(file);
      if (error) errors.add(error);
      else additions.push(prepare(file, nextId.current++));
    }
    setWarning([...errors].join(' '));
    setEntries(previous => [...previous, ...additions]);
    setOpen(true);
  }

  async function save() {
    if (active.current || !entries.length) return;
    const request = new AbortController();
    active.current = request;
    setCompleted(0);
    setWarning('');
    setSaving(true);
    const failed: Entry[] = [];
    for (const entry of entries) {
      try {
        const name = entry.name.trim() || prepare(entry.file, entry.id).name;
        const suffix = `.${entry.extension}`;
        const fileName = name.toLowerCase().endsWith(suffix) ? name : name + suffix;
        await mediaService.uploadImage(entry.file, request.signal, fileName);
      } catch (cause) {
        failed.push({ ...entry, error: cause instanceof Error ? cause.message : 'Upload failed. Try again.' });
      }
      if (request.signal.aborted) return;
      setCompleted(count => count + 1);
    }
    const saved = entries.length - failed.length;
    if (saved) {
      onSaved();
      toast.success(saved === 1 ? 'Image saved to your library.' : `${saved} images saved to your library.`);
    }
    setEntries(failed);
    setOpen(failed.length > 0);
    active.current = null;
    setSaving(false);
  }

  return (
    <>
      <button type="button" className="library-create-video library-upload-button" onClick={() => setOpen(true)}>
        <FileUploadOutlined aria-hidden="true" fontSize="small" /> Upload images
      </button>
      <input hidden multiple type="file" ref={picker} accept={IMAGE_UPLOAD_TYPES.join(',')}
        aria-label="Choose images to upload" onChange={event => {
          if (event.currentTarget.files) addFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
      <Modal show={open} centered scrollable onHide={close} dialogClassName="library-dialog library-upload-dialog"
        data-bs-theme={theme} aria-labelledby={title} onPaste={(event: ClipboardEvent<HTMLElement>) => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          addFiles(event.clipboardData.files);
        }}>
        <Modal.Header closeButton={!saving}><Modal.Title id={title}>Upload images</Modal.Title></Modal.Header>
        <Modal.Body>
          <button type="button" className="library-dropzone" data-dragging={dragging} disabled={saving}
            onClick={() => picker.current?.click()}
            onDragOver={event => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              addFiles(event.dataTransfer.files);
            }}>
            <AddPhotoAlternateOutlined fontSize="large" aria-hidden="true" />
            <span><strong>Choose images</strong> or drop them here</span>
            <small>PNG, JPEG or WebP · Up to 20 MB each</small>
            <small>You can also paste from the clipboard.</small>
          </button>
          {warning && <Alert role="alert" variant="warning" className="mt-3 mb-0">{warning}</Alert>}
          {entries.length > 0 && (
            <>
              <div className="library-upload-summary" role="status">
                <strong>{saving ? `Uploading ${Math.min(completed + 1, entries.length)} of ${entries.length}`
                  : `${entries.length} ${entries.length === 1 ? 'image' : 'images'} selected`}</strong>
                <span>{formatBytes(entries.reduce((total, item) => total + item.file.size, 0))}</span>
              </div>
              {saving && <ProgressBar now={completed} max={entries.length} aria-label="Images processed" />}
              <ul className="library-upload-queue">
                {entries.map(entry => (
                  <li key={entry.id}>
                    <ImagePreview file={entry.file} />
                    <div className="library-upload-name">
                      <Form.Label htmlFor={title + entry.id} className="visually-hidden">File name</Form.Label>
                      <InputGroup>
                        <Form.Control id={title + entry.id} value={entry.name} disabled={saving} maxLength={160}
                          placeholder={prepare(entry.file, entry.id).name} onChange={event => {
                            const name = event.target.value;
                            setEntries(previous => previous.map(item => item.id === entry.id ? { ...item, name } : item));
                          }} />
                        <InputGroup.Text>.{entry.extension}</InputGroup.Text>
                      </InputGroup>
                      <small>
                        <span title={entry.file.name}>{entry.file.name}</span>
                        <span>{formatBytes(entry.file.size)}</span>
                      </small>
                    </div>
                    <button type="button" className="library-remove-upload" disabled={saving}
                      aria-label={`Remove ${entry.file.name}`} title="Remove from upload"
                      onClick={() => setEntries(previous => previous.filter(item => item.id !== entry.id))}>
                      <CloseRounded fontSize="small" />
                    </button>
                    {entry.error && <Alert role="alert" variant="danger" className="mb-0">{entry.error}</Alert>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={saving} onClick={close}>Cancel</Button>
          <Button disabled={saving || !entries.length} onClick={() => void save()}>
            {saving ? 'Uploading…' : 'Save to library'}
          </Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
