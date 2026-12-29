import { expect } from 'chai';
import type { Notification } from '../../../domain/models/Notification.js';
import { buildFcmDataPayload } from './fcmPayload.js';

const notification = (overrides: Partial<Notification> = {}): Notification => ({
  id: 'notification-1',
  userId: 'user-1',
  type: 'conversation_response.completed',
  title: 'Response ready',
  preview: 'GAIA finished responding.',
  body: null,
  priority: 'normal',
  read: false,
  archived: false,
  action: { type: 'open_conversation', targetId: 'conversation-1' },
  sourceType: null,
  sourceId: null,
  metadata: null,
  createdAt: new Date('2026-08-23T00:00:00.000Z'),
  updatedAt: new Date('2026-08-23T00:00:00.000Z'),
  readAt: null,
  archivedAt: null,
  ...overrides,
});

describe('buildFcmDataPayload', () => {
  it('redacts assignments and allows only a structured, local assignment target', () => {
    const id = '00d43b4f-6d7f-440f-a656-b6811e38b987';
    for (const targetId of [id, '../private', 'https://other.test/private']) {
      const data = buildFcmDataPayload(notification({
        type: 'activity.updated',
        title: 'private subject',
        body: 'private body',
        metadata: { conversationId: 'private-id' },
        action: { type: 'open_activity', targetId, href: '/private' },
      }));
      expect(data.url).to.equal(targetId === id ? '/activity/' + id : '/activity');
      expect(data).not.to.have.property('conversationId');
      expect(JSON.stringify(data)).not.to.contain('private');
    }
  });

  it('omits conversation identifiers and text from insight alerts', () => {
    const data = buildFcmDataPayload(notification({
      type: 'insight.available',
      title: 'private subject',
      body: 'private body',
      metadata: { conversationId: 'private-id' },
      action: { type: 'open_insight', targetId: 'i-1' },
    }));
    expect(data.url).to.equal('/insights/i-1');
    expect(data).not.to.have.property('conversationId');
    expect(JSON.stringify(data)).not.to.contain('private');
  });

  it('creates a versioned, bounded, string-only Android payload', () => {
    const payload = buildFcmDataPayload(notification({
      title: `Response\n${'x'.repeat(200)}`,
    }));

    expect(payload).to.deep.include({
      schemaVersion: '1',
      notificationId: 'notification-1',
      type: 'conversation_response.completed',
      preview: 'GAIA finished responding.',
      url: '/conversations/conversation-1',
      conversationId: 'conversation-1',
    });
    expect(payload.title).to.have.lengthOf(128);
    expect(Object.values(payload).every(value => typeof value === 'string')).to.equal(true);
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).to.be.lessThan(3_500);
  });

  it('rejects unsafe identifiers and external URLs', () => {
    expect(() => buildFcmDataPayload(notification({ id: '../notification' }))).to.throw('Invalid notification ID');
    expect(() => buildFcmDataPayload(notification({
      action: { type: 'open_url', href: 'https://evil.example/collect' },
    }))).to.throw('Invalid notification URL');
  });
});
