/** Installed only in the isolated QA browser. Avoid collecting ICE addresses or media credentials. */
export function installDesktopRtcTiming(forceRelay: boolean) {
  const peers = new Set<RTCPeerConnection>();
  const NativePeer = window.RTCPeerConnection;
  if (!NativePeer) return;
  window.RTCPeerConnection = new Proxy(NativePeer, {
    construct(target, args, newTarget) {
      const config = (c?: RTCConfiguration): RTCConfiguration | undefined =>
        forceRelay ? { ...c, iceTransportPolicy: 'relay' } : c;
      const peer: RTCPeerConnection = Reflect.construct(target, [config(args[0])], newTarget);
      if (forceRelay) {
        const configure = peer.setConfiguration.bind(peer);
        peer.setConfiguration = (value) => configure(config(value));
      }
      peers.add(peer);
      for (const item of peers) if (item.connectionState === 'closed') peers.delete(item);

      return peer;
    },
  });
  async function statsForTrack(trackId: string) {
    for (const peer of peers) {
      if (peer.connectionState !== 'connected') continue;
      if (!peer.getReceivers().some((r) => r.track?.kind === 'video' && r.track.id === trackId)) continue;
      const report = await peer.getStats(),
        all = [...report.values()];
      const video = all.find(
        (s) => s.type === 'inbound-rtp' && s.kind === 'video' && s.trackIdentifier === trackId,
      );
      const transport = report.get(video?.transportId),
        pair = report.get(transport?.selectedCandidatePairId);
      const local = report.get(pair?.localCandidateId),
        remote = report.get(pair?.remoteCandidateId);
      if (!video?.framesDecoded || !local || !remote || pair?.state !== 'succeeded') continue;
      return {
        codec: report.get(video.codecId)?.mimeType,
        framesDecoded: video.framesDecoded,
        framesDropped: video.framesDropped,
        payloadBytesReceived: video.bytesReceived,
        packetsLost: video.packetsLost,
        freezeCount: video.freezeCount,
        rttMs: Math.round(pair.currentRoundTripTime * 1000),
        localCandidate: local.candidateType,
        remoteCandidate: remote.candidateType,
        protocol: local.protocol,
        relayProtocol: local.relayProtocol,
        jitterBufferMs: video.jitterBufferEmittedCount
          ? Math.round((video.jitterBufferDelay * 1000) / video.jitterBufferEmittedCount)
          : undefined,
      };
    }
  }
  window.gaiaDesktopRtcStats = statsForTrack;
  return statsForTrack;
}
