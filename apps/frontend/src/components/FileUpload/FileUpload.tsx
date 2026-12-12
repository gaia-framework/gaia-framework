import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import { FiFileText, FiUploadCloud } from 'react-icons/fi';
import type { EmbeddingService } from '../../services/EmbeddingService';

interface FileUploadProps {
  embeddingService: Pick<EmbeddingService, 'uploadDocument'>;
  onUploaded?: () => void;
  projectId?: string;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

function documentIssue(file: File | null) {
  if (!file) return '';
  if (!/\.(pdf|md|txt)$/i.test(file.name)) return 'Choose a PDF, Markdown or UTF-8 text file.';
  if (file.size > MAX_FILE_BYTES) return 'Choose a document up to 20 MiB.';
  if (file.name.length > 255) return 'Shorten the filename to 255 characters or fewer.';
  return '';
}

export default function FileUpload({ embeddingService, onUploaded, projectId }: Readonly<FileUploadProps>) {
  const [file, setFile] = useState<File | null>(null);
  const issue = documentIssue(file);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const uploadId = useRef(crypto.randomUUID());

  useEffect(() => () => request.current?.abort(), []);

  const upload = async () => {
    if (!file || issue || request.current) return;

    setError('');
    setNotice('');

    const controller = new AbortController();
    request.current = controller;
    setProgress('Uploading document…');

    try {
      await embeddingService.uploadDocument(file, uploadId.current, controller.signal, projectId);
      controller.signal.throwIfAborted();

      setFile(null);
      uploadId.current = crypto.randomUUID();
      if (input.current) input.current.value = '';
      setNotice('Document accepted. Processing continues even if you leave this page.');
      onUploaded?.();
    } catch (error_) {
      if (!controller.signal.aborted) {
        setError(error_ instanceof Error ? error_.message : 'Could not add knowledge. Please try again.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setProgress('');
      }
    }
  };

  const cancel = () => {
    request.current?.abort();
    setNotice('Upload cancelled. Refresh the list before retrying in case it finished saving.');
    onUploaded?.();
  };

  return (
    <div className="knowledge-upload">
      <div className="knowledge-upload-heading">
        <strong>Add a reference</strong>
      </div>
      <Form.Group controlId={inputId}>
        <Form.Label className="visually-hidden">Document</Form.Label>
        <div className={`knowledge-picker${file ? ' has-file' : ''}${progress ? ' is-busy' : ''}`}>
          <span className="knowledge-picker-icon" aria-hidden="true">
            {file ? <FiFileText /> : <FiUploadCloud />}
          </span>
          <div className="knowledge-picker-copy" aria-hidden="true">
            <strong>{file?.name ?? 'Choose a document'}</strong>
            {file && (
              <span>
                {file.size < 1024
                  ? `${file.size} B`
                  : `${(file.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KiB`}
                {!issue && !progress && !error && !notice && ' · Ready to add'}
              </span>
            )}
          </div>
          <span className="knowledge-browse" aria-hidden="true">
            {file ? 'Change' : 'Browse files'}
          </span>
          <Form.Control
            ref={input}
            className="knowledge-file-input"
            type="file"
            accept=".md,.txt,.pdf"
            disabled={Boolean(progress)}
            aria-invalid={Boolean(issue)}
            aria-describedby={issue ? `${inputId}-issue` : `${inputId}-help`}
            onChange={(event) => {
              setFile((event.target as HTMLInputElement).files?.[0] ?? null);
              uploadId.current = crypto.randomUUID();
              setError('');
              setNotice('');
            }}
          />
        </div>
        <p id={`${inputId}-help`} className="knowledge-helper">
          PDF, Markdown or UTF-8 text · Up to 20 MiB
        </p>
      </Form.Group>
      {issue && <Alert id={`${inputId}-issue`} variant="danger">{issue}</Alert>}
      {error && <Alert variant="danger">{error}</Alert>}
      {notice && <Alert variant="info">{notice}</Alert>}
      <div className="knowledge-upload-actions">
        <Button
          className="knowledge-primary"
          onClick={() => void upload()}
          disabled={!file || Boolean(progress) || Boolean(issue)}
        >
          <FiUploadCloud aria-hidden="true" /> Add knowledge
        </Button>
        {progress && (
          <Button variant="outline-secondary" onClick={cancel}>
            Cancel
          </Button>
        )}
        <output className="knowledge-progress">
          {progress && (
            <>
              <Spinner size="sm" aria-hidden="true" /> {progress}
            </>
          )}
        </output>
      </div>
      <details className="knowledge-explainer">
        <summary>How your knowledge is used</summary>
        <p>
          Original files are saved privately. GAIA extracts text on the server and sends it to your configured
          embedding provider so assistants can find relevant passages.
        </p>
        <p>
          PDF extraction uses your administrator’s local or Azure configuration. Azure processing sends the
          PDF to Document Intelligence; local processing needs a text-based PDF. Limits: 500 pages and 1
          million text characters.
        </p>
      </details>
    </div>
  );
}
