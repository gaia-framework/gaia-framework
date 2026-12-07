import { useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import type { ToolInfo } from '@gaia-framework/browser-sdk';

type Schema = ToolInfo['functions'][number]['parameters'];

export default function WatcherArguments({ schema, text, change }: Readonly<{
  schema: Schema;
  text: string;
  change: (text: string) => void;
}>) {
  const [advanced, setAdvanced] = useState(false);
  const properties = Object.entries(schema?.properties ?? {});
  const required = new Set<string>(schema?.required ?? []);
  let values: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed;
  } catch { /* Keep an unfinished JSON edit intact. */ }
  const scalar = properties.length > 0 && properties.every(([, field]) =>
    ['string', 'integer', 'number', 'boolean'].includes(field.type));
  const simple = scalar && values && Object.entries(values).every(([name, value]) =>
    properties.some(([key, field]) => key === name && typeof value === (field.type === 'integer' ? 'number' : field.type)));

  const missing = [...required].filter(key => !Object.hasOwn(values ?? {}, key));

  function edit(name: string, type: string, value: string) {
    const next = { ...values };
    if (value === '') delete next[name];
    else if (type === 'number' || type === 'integer') next[name] = Number(value);
    else if (type === 'boolean') next[name] = value === 'true';
    else next[name] = value;
    change(JSON.stringify(next, null, 2));
  }

  return <>
    {simple && <Form.Check type="switch" id="watcher-json-mode" label="Edit arguments as JSON"
      checked={advanced} onChange={event => setAdvanced(event.target.checked)} />}
    {simple && !advanced ? properties.map(([key, field]) => {
      const options = field.type === 'boolean' ? ['true', 'false'] : field.enum;
      const value = String(values?.[key] ?? '');
      return <Form.Group key={key} controlId={'watcher-arg-' + key}>
        <Form.Label>{key}{required.has(key) ? ' (required)' : ' (optional)'}</Form.Label>
        {options ? <Form.Select value={value} required={required.has(key)} onChange={e => edit(key, field.type, e.target.value)}>
          <option value="">{required.has(key) ? 'Choose a value' : 'Use tool default'}</option>
          {options.map(option => <option key={option}>{option}</option>)}
        </Form.Select> : <Form.Control type={field.type === 'string' ? 'text' : 'number'} value={value}
          required={required.has(key)} step={field.type === 'integer' ? '1' : 'any'}
          onChange={e => edit(key, field.type, e.target.value)} />}
        {field.description && <Form.Text>{field.description}</Form.Text>}
      </Form.Group>;
    }) : <Form.Group controlId="watcher-arguments">
      <Form.Label>Function arguments (JSON)</Form.Label>
      <Form.Control as="textarea" rows={4} className="font-monospace" required value={text}
        onChange={event => change(event.target.value)} />
      {values && missing.length > 0 &&
        <Button size="sm" variant="outline-secondary" className="mt-2" onClick={() => {
          const template = Object.fromEntries(missing.map(key => [key, null]));
          change(JSON.stringify({ ...template, ...values }, null, 2));
        }}>Insert missing required keys</Button>}
      {properties.map(([key, field]) => <Form.Text key={key} className="d-block">
        {key} ({required.has(key) ? 'required' : 'optional'}{field.type && ', ' + field.type}) {field.description}
      </Form.Text>)}
    </Form.Group>}
  </>;
}
