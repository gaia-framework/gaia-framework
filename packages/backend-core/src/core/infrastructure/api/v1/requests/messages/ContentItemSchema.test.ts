import { expect } from 'chai';
import { ContentItemSchema } from './ContentItemSchema.js';

const toolInvocationContent = {
  type: 'tool_invocation',
  toolInvocationId: 'ti_1',
  contentItemId: 'gaia_tool_invocation_1',
  toolId: 'demo-tool',
  functionName: 'demo_function',
  status: 'completed',
  displayArguments: {
    value: { city: 'Seattle' },
    redactions: [],
    collapsed: [],
  },
};

describe('ContentItemSchema', () => {
  it('accepts client-submitted text content', () => {
    const result = ContentItemSchema.safeParse({
      type: 'text',
      text: 'Hello',
    });

    expect(result.success).to.equal(true);
  });

  it('rejects client-submitted tool invocation projections', () => {
    const result = ContentItemSchema.safeParse(toolInvocationContent);

    expect(result.success).to.equal(false);
  });

  it('accepts public audio and video inputs', () => {
    expect(ContentItemSchema.safeParse({
      type: 'audio',
      url: 'data:audio/wav;base64,AA==',
    }).success).to.equal(true);
    expect(ContentItemSchema.safeParse({
      type: 'video',
      url: 'https://media.example/video.mp4',
    }).success).to.equal(true);
  });

  it('accepts user-owned media IDs and rejects storage coordinates', () => {
    expect(ContentItemSchema.safeParse({
      type: 'image',
      mediaId: '11111111-1111-4111-8111-111111111111',
    }).success).to.equal(true);
    expect(ContentItemSchema.safeParse({
      type: 'image',
      bucket: 'private',
      key: 'users/another-user/image.png',
    }).success).to.equal(false);
  });
});
