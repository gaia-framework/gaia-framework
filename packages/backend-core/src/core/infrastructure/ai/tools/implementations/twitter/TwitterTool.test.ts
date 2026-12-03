import { expect } from 'chai';
import sinon from 'sinon';
import { TwitterTool } from './TwitterTool.js';
import { TwitterToolService } from './TwitterToolService.js';

describe('TwitterTool', () => {
  it('exposes bookmarks for the primary linked account without a handle argument', async () => {
    const service = sinon.createStubInstance(TwitterToolService);
    service.getUserBookmarks.resolves('[]');
    const tool = new TwitterTool(service);
    const bookmarkFunction = tool.getFunctions().find(
      candidate => candidate.schema.name === 'get_user_bookmarks',
    );

    expect(bookmarkFunction?.schema.parameters).to.deep.equal({});
    expect(bookmarkFunction?.schema.description).to.equal(
      "Get bookmarked posts from the user's primary linked X (Twitter) account",
    );

    const result = await bookmarkFunction?.handler({}, 'gaia-user-1');

    expect(result).to.equal('[]');
    sinon.assert.calledOnceWithExactly(service.getUserBookmarks, 'gaia-user-1');
  });
});
