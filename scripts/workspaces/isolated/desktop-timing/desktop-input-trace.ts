// Installed in the synthetic browser before the viewer creates its control socket or decoder.
export function installInputTrace(trace: boolean, channelMode: string | undefined, frameTrace: boolean) {
  const submitted = new Map();
  if ((trace || frameTrace) && typeof VideoDecoder !== 'undefined') {
    const decode = VideoDecoder.prototype.decode;
    VideoDecoder.prototype.decode = function (chunk) {
      const now = performance.now();
      window.gaiaCompoundFrames?.submit(now, chunk.timestamp);
      submitted.set(chunk.timestamp, { submitted: now, encodedBytes: chunk.byteLength });
      if (submitted.size > 128) submitted.delete(submitted.keys().next().value);
      return decode.call(this, chunk);
    };
  }
  const drawImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (frame: CanvasImageSource, ...args: number[]) {
    const result = Reflect.apply(drawImage, this, [frame, ...args]);
    const sample = window.gaiaPaintSample;
    const rtcTrack =
      frame instanceof HTMLVideoElement &&
      frame.srcObject instanceof MediaStream &&
      frame.srcObject.getVideoTracks()[0];
    const vp8 = typeof VideoFrame !== 'undefined' && frame instanceof VideoFrame;
    if (sample && (vp8 || rtcTrack) && this.canvas.closest('.desktop-screen') && !document.hidden) {
      const now = performance.now();
      sample.provider = rtcTrack ? 'livekit' : 'https';
      if (rtcTrack) {
        sample.trackId = rtcTrack.id;
        // A lease can reconnect between the last paint and the final stats query.
        // Record the selected route while the exact track is actually rendering.
        if (
          window.gaiaDesktopRtcStats &&
          sample.rtcProof?.trackId !== rtcTrack.id &&
          !sample.checkingRtc &&
          now >= (sample.nextRtcCheck ?? 0)
        ) {
          sample.checkingRtc = true;
          sample.nextRtcCheck = now + 500;
          window
            .gaiaDesktopRtcStats(rtcTrack.id)
            .then((stats) => {
              if (stats && sample.trackId === rtcTrack.id) sample.rtcProof = { trackId: rtcTrack.id, stats };
            })
            .catch(() => {})
            .finally(() => {
              sample.checkingRtc = false;
            });
        }
        sample.decoded = { provider: 'livekit', drawn: now };
      } else if (vp8 && (trace || frameTrace)) {
        const chunk = submitted.get(frame.timestamp);
        window.gaiaCompoundFrames?.draw(now, frame.timestamp, chunk?.submitted);
        sample.decoded = chunk && { ...chunk, drawn: now, timestampUs: frame.timestamp };
      }
      if (sample.previous !== null) {
        const gap = now - sample.previous;
        sample.maxGapMs = Math.max(sample.maxGapMs, Math.round(gap));
        if (gap > 1000) {
          sample.gapsOverOneSecond++;
          if (sample.gaps.length < 64)
            sample.gaps.push({ resumedAt: new Date().toISOString(), ms: Math.round(gap) });
        }
      }
      sample.previous = now;
      sample.frames++;
    }
    return result;
  };
  const send = WebSocket.prototype.send;
  const watched = new WeakSet();
  window.gaiaPointerSamples = [];
  WebSocket.prototype.send = function (data) {
    if (new URL(this.url).searchParams.get('desktopInput') === '1' && typeof data === 'string') {
      if (channelMode === 'http') {
        this.close();
        return;
      }
      if (!watched.has(this)) {
        watched.add(this);
        this.addEventListener('close', () => {
          if (window.gaiaTimingSocket === this) window.gaiaTimingChannelReady = false;
        });
        const viewer = this.onmessage;
        this.onmessage = (event) => {
          const reply = JSON.parse(event.data);
          if (reply.type === 'desktop.ready') {
            window.gaiaTimingSocket = this;
            window.gaiaTimingChannelReady = true;
            window.gaiaWheelSuccessorReady = reply.wheelSuccessor === true;
          }
          if (reply.type === 'desktop.result') {
            const entry =
              window.gaiaInputStarts.find((item) => item.id === reply.id) ??
              window.gaiaPointerSamples.find((item) => item.id === reply.id);
            if (entry) {
              entry.replyAt = performance.now();
              entry.ingressWall = reply.receivedAt;
              entry.commandId = reply.result?.commandId;
              entry.success = reply.result?.success;
              entry.accepted = reply.result?.accepted;
              if (reply.error === 'desktop_input_unconfirmed') entry.unconfirmed = true;
            }
            if (window.interruptSuccessorAck && entry?.messageType === 'afterWheel' && reply.result?.success) {
              window.interruptSuccessorAck = false;
              window.gaiaInterruptedSocket = this;
              window.interruptedSuccessorCommand = reply.result.commandId;
              this.close();
              return;
            }
            if (window.interruptWheelAck && entry?.action === 'gui_scroll' && reply.result?.success) {
              window.interruptWheelAck = false;
              window.interruptedWheelCommand = reply.result.commandId;
              this.close();
              return;
            }
          }
          viewer?.call(this, event);
        };
      }
      const message = JSON.parse(data);
      if (message.type === 'input' || message.type === 'afterWheel')
        window.gaiaInputStarts.push({
          action: message.body.input.action,
          time: performance.now(),
          transport: 'socket',
          id: message.id,
          operationId: message.body.operationId,
          messageType: message.type,
          afterOperationId: message.body.afterOperationId,
          edgeCount: message.body.input.payload.buttonEdges?.length,
          ...(window.gaiaWheelKeyActive && {
            expectedValue:
              message.body.input.action === 'gui_scroll'
                ? message.body.input.payload.scroll_x === 0 &&
                  message.body.input.payload.scroll_y === window.gaiaWheelKeyActive * 50
                : message.body.input.action === 'gui_type' && message.body.input.payload.text === 'a',
          }),
        });
      if (message.type === 'drag' && Array.isArray(message.body.buttonEdges))
        window.gaiaPointerSamples.push({
          action: 'gestureSample',
          id: message.id,
          sequence: message.body.sequence,
          transport: 'socket',
          time: performance.now(),
          operationId: message.body.operationId,
          edgeCount: message.body.buttonEdges.length,
          close: message.body.release,
        });
    }
    return send.call(this, data);
  };
  const fetchOriginal = window.fetch;
  window.gaiaInputStarts = [];
  window.fetch = function (resource, init) {
    const address = resource instanceof Request ? resource.url : String(resource);
    if (new URL(address, location.href).pathname.endsWith('/gui/input') && typeof init?.body === 'string') {
      const body = JSON.parse(init.body);
      const action = body.input?.action;
      if (['gui_move', 'gui_scroll', 'gui_type', 'gui_drag', 'gui_click', 'gui_double_click'].includes(action)) {
        window.gaiaInputStarts.push({
          action,
          time: performance.now(),
          ...(trace && { operationId: body.operationId }),
        });
      }
    }
    return fetchOriginal.call(this, resource, init);
  };
}
