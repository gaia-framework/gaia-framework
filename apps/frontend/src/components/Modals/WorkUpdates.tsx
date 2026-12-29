import { useId } from 'react';
import { Form } from 'react-bootstrap';

export type WorkUpdates = 'inherit' | 'on_request';

export function WorkUpdatesField({
  value,
  change,
}: Readonly<{
  value: WorkUpdates;
  change: (mode: WorkUpdates) => void;
}>) {
  const id = useId();
  return (
    <Form.Group controlId={id} className="mt-3">
      <Form.Label>Work updates</Form.Label>
      <Form.Select
        value={value}
        aria-describedby={id + '-help'}
        onChange={(event) => change(event.target.value === 'on_request' ? 'on_request' : 'inherit')}
      >
        <option value="inherit">Follow my settings</option>
        <option value="on_request">Only when I ask</option>
      </Form.Select>
      <Form.Text id={id + '-help'}>
        {value === 'inherit'
          ? 'Follow your Insights settings for work suggestions and spoken offers.'
          : 'Skip work suggestions and spoken offers in this chat. Memory and scheduled alerts stay unchanged.'}
      </Form.Text>
    </Form.Group>
  );
}
