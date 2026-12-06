import { strict as assert } from 'node:assert';
import type { Message } from '../../models/messages/Message.js';
import { hasVideoInput, projectVideoHistory } from './VideoInputPolicy.js';

describe('video history projection', () => {
  it('preserves the report and resolves the canonical clip again when switching back', () => {
    const history: Message[] = [
      { role: 'user', content: [{ type: 'video', mediaId: 'private-clip-id' }, { type: 'text', text: 'What changed?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'The background changed from red to blue.' }] },
    ];
    const text = projectVideoHistory(history, false);

    assert.equal(text.some(hasVideoInput), false);
    assert.doesNotMatch(JSON.stringify(text), /private-clip-id/);
    assert.match(JSON.stringify(text[0].content), /cannot inspect the clip/);
    assert.equal(text[1], history[1]);
    assert.equal(text[0].content.length, 2);
    assert.match(JSON.stringify(text[0].content), /What changed\?/);
    assert.equal(projectVideoHistory(history, true)[0].content[0], history[0].content[0]);
  });
});
