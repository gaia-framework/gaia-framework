import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import { videoProviderRequest } from './VideoProviderRequest.js';
import { VideoGenerationFailure } from '../../../domain/models/videos/VideoGenerationRequest.js';

describe('Video provider submission and completion failures', () => {
  it('distinguishes explicit creation rejections from later errors and ambiguous submission', async () => {
    for (const phase of ['creation', 'completion'] as const) {
      for (const status of [400, 410, 429, 500, undefined]) {
        const action = sinon
          .stub()
          .rejects(Object.assign(new Error('Private provider details'), { status }));
        const rejected = phase === 'creation' && (status === 400 || status === 410 || status === 429);
        await rejects(
          videoProviderRequest(action, new AbortController().signal, phase),
          (error) => {
            expect(error).to.be.instanceOf(VideoGenerationFailure);
            expect(error).to.include({ uncertain: !rejected, status: rejected ? status : 502 });
            if (rejected && status === 410) expect(error).to.include({ code: 'video_model_unavailable' });
            expect((error as Error).message).not.to.include('Private');
            return true;
          },
        );
        expect(action.calledOnce).to.equal(true);
      }
    }
  });

  it('preserves typed errors and marks completion failures as already executed', async () => {
    const known = new VideoGenerationFailure('fixture_failure', 403, 'Sanitized fixture');
    await rejects(
      videoProviderRequest(
        async () => {
          throw known;
        },
        new AbortController().signal,
        'creation',
      ),
      { code: known.code, uncertain: false },
    );
    await rejects(
      videoProviderRequest(
        async () => {
          throw known;
        },
        new AbortController().signal,
        'completion',
      ),
      { code: known.code, status: 403, uncertain: true },
    );
  });

  it('keeps pre-creation cancellation known and cancellation after submission uncertain', async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    const action = sinon.stub();
    await rejects(videoProviderRequest(action, cancelled.signal, 'creation'), { uncertain: false });
    await rejects(videoProviderRequest(action, cancelled.signal, 'completion'), {
      uncertain: true,
    });
    expect(action.called).to.equal(false);

    const submitting = new AbortController();
    await rejects(
      videoProviderRequest(
        async () => {
          submitting.abort();
          throw new Error('Submission outcome unknown');
        },
        submitting.signal,
        'creation',
      ),
      { code: 'video_cancelled', uncertain: true },
    );
  });
});
