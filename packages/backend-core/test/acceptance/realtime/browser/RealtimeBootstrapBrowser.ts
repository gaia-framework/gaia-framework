import { BrowserTransport } from '../../../../../browser-sdk/src/transport/BrowserTransport';
import { BrowserRealtimeClient } from '../../../../../browser-sdk/src/clients/BrowserRealtimeClient';
import { RealtimeAudioProbe } from './RealtimeAudioProbe';

async function exchangeDirectly(sdp: string, secret: string): Promise<string> {
  const reply = await fetch('https://api.openai.com/v1/realtime/calls', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/sdp' },
    body: sdp,
  });
  if (!reply.ok) throw new Error('Direct SDP exchange failed with status ' + reply.status);
  return reply.text();
}

export async function runBootstrap(useProvider: boolean, audio = false, direct = false) {
  const endpoint = location.origin + '/api/v1';
  const rejected = await fetch(endpoint + '/realtime/sessions', { method: 'POST' });
  const rejectedSdp = await fetch(endpoint + '/realtime', {
    method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: 'v=0',
  });
  const transport = new BrowserTransport({ endpoint, auth: { session: { mode: 'cookies', clientId: 'gaia-web' } } });
  const client = new BrowserRealtimeClient(transport);
  let peer: RTCPeerConnection | undefined;
  let audioProbe: RealtimeAudioProbe | undefined;
  try {
    const browserSecret = await client.getEphemeralSessionToken();
    if (typeof browserSecret !== 'string' || !browserSecret) throw new Error('Missing browser bootstrap secret');
    if (!useProvider) {
      const answer = await client.startSession('v=0\r\nfixture-offer\r\n');
      if (!answer.includes('fixture-answer')) throw new Error('Unexpected fixture SDP');
      return { csrfRejection: rejected.status, sdpCsrfRejection: rejectedSdp.status, connected: false, bootstrap: true };
    }
    peer = new RTCPeerConnection();
    if (audio) {
      audioProbe = new RealtimeAudioProbe(peer);
      await audioProbe.prepare();
    } else {
      peer.addTransceiver('audio', { direction: 'sendrecv' });
    }
    const channel = peer.createDataChannel('oai-events');
    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebRTC data channel timed out')), 25_000);
      channel.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    // Observe rejection even if SDP negotiation fails before awaiting the channel.
    void opened.catch(() => undefined);
    const offer = await peer.createOffer();
    if (!offer.sdp) throw new Error('Browser did not generate an SDP offer');
    await peer.setLocalDescription(offer);
    const answer = direct
      ? await exchangeDirectly(offer.sdp, browserSecret)
      : await client.startSession(offer.sdp);
    await peer.setRemoteDescription({ type: 'answer', sdp: answer });
    await opened;
    const audioResult = await audioProbe?.run(channel);
    return { csrfRejection: rejected.status, sdpCsrfRejection: rejectedSdp.status, connected: true, bootstrap: true, audio: audioResult };
  } finally {
    peer?.close();
    await audioProbe?.close();
    transport.clearAuth();
  }
}
