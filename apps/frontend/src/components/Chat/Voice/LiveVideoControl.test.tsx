import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveVideoControl } from './LiveVideoControl';

function camera(deviceId = 'front') {
  const stop = vi.fn();
  const track = Object.assign(new EventTarget(), { stop, getSettings: () => ({ deviceId }) });
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };

  return { stream, stop, track };
}

const integrated = { kind: 'videoinput', deviceId: 'front', label: 'Integrated Camera' };
const external = { kind: 'videoinput', deviceId: 'usb', label: 'USB Webcam' };

function setup(withScreen = false, providerDelegation = false) {
  const front = camera();
  const getUserMedia = vi.fn().mockResolvedValue(front.stream);
  const enumerateDevices = vi.fn().mockResolvedValue([integrated]);
  const devices = Object.assign(new EventTarget(), { getUserMedia, enumerateDevices });
  const getDisplayMedia = vi.fn().mockResolvedValue(front.stream);
  if (withScreen) Object.assign(devices, { getDisplayMedia });
  vi.stubGlobal('navigator', { mediaDevices: devices });
  vi.spyOn(HTMLVideoElement.prototype, 'play').mockResolvedValue(undefined);

  const send = vi.fn(() => true);
  const view = render(<LiveVideoControl send={send} providerDelegation={providerDelegation} />);
  fireEvent.click(screen.getByText('Share video'));

  const video = screen.getByLabelText('Your video preview');
  Object.defineProperties(video, {
    videoWidth: { value: 1920 }, videoHeight: { value: 1080 }, readyState: { value: 2 },
  });
  const drawImage = vi.fn();
  const canvas: { getContext(type: '2d'): Pick<CanvasRenderingContext2D, 'drawImage'> | null } = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, 'getContext').mockReturnValue({ drawImage });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/2Q==');

  return { ...front, getDisplayMedia, getUserMedia, enumerateDevices, devices, view, send, video, drawImage };
}

async function previewCamera() {
  fireEvent.click(screen.getByText('Preview camera'));
  await screen.findByText('Private preview');
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('discloses sharing with the delegated model before requesting access to a camera or screen', () => {
  const { getUserMedia, getDisplayMedia, send } = setup(true, true);

  expect(screen.getByText(/Provider \(Responses\).*sampled frames/)).toBeInTheDocument();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(getDisplayMedia).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('keeps the camera private until confirmation and releases it when hidden', async () => {
  const { getUserMedia, send, drawImage, video, stop } = setup();
  expect(screen.queryByText(/sampled frames/)).toBeNull();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(screen.queryByText('Share screen')).toBeNull();

  await previewCamera();
  expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  expect(send).not.toHaveBeenCalled();
  expect(drawImage).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('Share camera'));
  expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 768, 432);
  expect(send).toHaveBeenCalledWith('/9j/2Q==');

  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(stop).toHaveBeenCalledOnce();
  expect(screen.queryByText('Sharing camera')).toBeNull();
});

it('detects a new webcam, pauses sharing before switching and never auto-selects on unplug', async () => {
  const { devices, getUserMedia, enumerateDevices, send, stop } = setup();
  await previewCamera();
  fireEvent.click(screen.getByText('Share camera'));
  expect(screen.queryByRole('combobox')).toBeNull();

  enumerateDevices.mockResolvedValue([integrated, { kind: 'audioinput', deviceId: 'mic' }, external]);
  act(() => { devices.dispatchEvent(new Event('devicechange')); });
  const picker = await screen.findByRole('combobox', { name: 'Camera' });
  expect(screen.getAllByRole('option')).toHaveLength(2);
  expect(getUserMedia).toHaveBeenCalledOnce();

  const usb = camera('usb');
  getUserMedia.mockResolvedValueOnce(usb.stream);
  fireEvent.change(picker, { target: { value: 'usb' } });
  expect(stop).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenLastCalledWith({
    video: { width: { ideal: 640 }, frameRate: { ideal: 30 }, deviceId: { exact: 'usb' } }, audio: false,
  });
  await screen.findByText('Private preview');
  expect((await screen.findByRole('combobox') as HTMLSelectElement).value).toBe('usb');
  expect(send).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByText('Share camera'));
  expect(send).toHaveBeenCalledTimes(2);
  act(() => { usb.track.dispatchEvent(new Event('ended')); });
  expect(screen.getByRole('alert').textContent).toContain('Camera disconnected');
  expect(usb.stop).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenCalledTimes(2);
});

it('releases late permission grants when the call ends', async () => {
  const { getUserMedia, stream, stop, send, view } = setup();
  const pending = Promise.withResolvers<unknown>();
  getUserMedia.mockReturnValue(pending.promise);
  fireEvent.click(screen.getByText('Preview camera'));
  view.unmount();
  pending.resolve(stream);
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(send).not.toHaveBeenCalled();
});

it.each([['NotFoundError', 'Connect a webcam'], ['NotAllowedError', 'permissions'], ['NotReadableError', 'Close other apps']])(
  'explains %s and allows retrying without sending a frame', async (name, hint) => {
    const { getUserMedia, send } = setup();
    getUserMedia.mockRejectedValueOnce(new DOMException('camera failed', name));
    fireEvent.click(screen.getByText('Preview camera'));
    expect((await screen.findByRole('alert')).textContent).toContain(hint);
    await previewCamera();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  },
);

it('stops rather than reporting a healthy feed when no frames can be sent', async () => {
  const { send, stop } = setup();
  await previewCamera();
  vi.useFakeTimers();
  send.mockReturnValue(false);
  fireEvent.click(screen.getByText('Share camera'));
  act(() => vi.advanceTimersByTime(6_000));
  expect(screen.getByRole('alert').textContent).toContain('couldn’t be sent');
  expect(stop).toHaveBeenCalledOnce();
});

it('only shares the chosen screen, without desktop audio, and honors browser stop', async () => {
  const { getDisplayMedia, drawImage, getUserMedia, video, track, stop } = setup(true);
  fireEvent.click(screen.getByText('Share screen'));

  await screen.findByText('Sharing screen');
  expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
  expect(getUserMedia).not.toHaveBeenCalled();
  await waitFor(() => expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 1280, 720));

  act(() => { track.dispatchEvent(new Event('ended')); });
  expect(stop).toHaveBeenCalledOnce();
  expect(screen.queryByText('Stop sharing')).toBeNull();
});
