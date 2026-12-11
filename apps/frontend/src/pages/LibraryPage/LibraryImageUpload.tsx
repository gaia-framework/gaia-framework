import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, InputGroup, Modal } from 'react-bootstrap';
import FileUploadOutlined from '@mui/icons-material/FileUploadOutlined';
import { toast } from 'react-toastify';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';

type Entry = { file: File; name: string; extension: string; error?: string };

function prepare(file: File): Entry {
  const extension = file.type === 'image/jpeg' ? 'jpg' : file.type.split('/')[1];
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 160) || 'Image';
  return { file, name, extension: extension || file.name.split('.').pop() || 'png' };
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
  const [entries, setEntries] = useState<Entry[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  async function save() {
    if (active.current || !entries.length) return;
    const request = new AbortController();
    active.current = request;
    setSaving(true);
    const failed: Entry[] = [];
    for (const entry of entries) {
      try {
        const name = entry.name.trim() || prepare(entry.file).name;
        const suffix = `.${entry.extension}`;
        const fileName = name.toLowerCase().endsWith(suffix) ? name : name + suffix;
        await mediaService.uploadImage(entry.file, request.signal, fileName);
      } catch (cause) {
        failed.push({ ...entry, error: cause instanceof Error ? cause.message : 'Upload failed. Try again.' });
      }
      if (request.signal.aborted) return;
    }
    const saved = entries.length - failed.length;
    if (saved) {
      onSaved();
      toast.success(saved === 1 ? 'Image saved to your library.' : `${saved} images saved to your library.`);
    }
    setEntries(failed);
    active.current = null;
    setSaving(false);
  }

  return (
    <>
      <button type="button" className="library-create-video library-upload-button" onClick={() => picker.current?.click()}>
        <FileUploadOutlined aria-hidden="true" fontSize="small" /> Upload images
      </button>
      <input hidden multiple type="file" ref={picker} accept="image/png,image/jpeg,image/webp"
        aria-label="Choose images to upload" onChange={event => {
          setEntries(Array.from(event.currentTarget.files ?? [], prepare));
          event.currentTarget.value = '';
        }} />
      <Modal show={entries.length > 0} centered scrollable onHide={() => { if (!saving) setEntries([]); }}
        data-bs-theme={theme} aria-labelledby={title}>
        <Modal.Header closeButton={!saving}><Modal.Title id={title}>Upload images</Modal.Title></Modal.Header>
        <Modal.Body>
          <p>Choose how each image will appear in your library.</p>
          <div className="d-grid gap-3">
            {entries.map((entry, index) => (
              <div key={entry.file.name + index}>
                <Form.Label htmlFor={title + index}>File name</Form.Label>
                <div className="d-flex align-items-center gap-2">
                  <ImagePreview file={entry.file} />
                  <InputGroup>
                    <Form.Control id={title + index} value={entry.name} disabled={saving} maxLength={160}
                      placeholder={prepare(entry.file).name} onChange={event => {
                        const name = event.target.value;
                        setEntries(previous => previous.map(item => item.file === entry.file ? { ...item, name } : item));
                      }} />
                    <InputGroup.Text>.{entry.extension}</InputGroup.Text>
                  </InputGroup>
                </div>
                {entry.error && <Alert role="alert" variant="danger" className="mt-2 mb-0">{entry.error}</Alert>}
              </div>
            ))}
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={saving} onClick={() => setEntries([])}>Cancel</Button>
          <Button disabled={saving} onClick={() => void save()}>{saving ? 'Uploading…' : 'Save to library'}</Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
