"""Offline audio, video and image checks for the packaged Jupyter runtime.

These cover every video path the image provides: PyAV, the ffmpeg command line,
OpenCV, and imageio through both its PyAV plugin and its imageio-ffmpeg plugin.
"""

from pathlib import Path
import importlib.util
import subprocess
import tempfile
import unittest

import av
import cv2
import imageio.v2 as imageio_v2
import imageio.v3 as imageio
import numpy as np
from PIL import Image

COLOR = (25, 80, 190)
SIZE = 32
FRAMES = 6


def solid_frames(color=COLOR, count=FRAMES):
    frame = np.zeros((SIZE, SIZE, 3), dtype=np.uint8)
    frame[:, :] = color
    return [frame.copy() for _ in range(count)]


def assert_close(test, actual, expected, tolerance=12):
    for got, want in zip(actual, expected):
        test.assertLessEqual(abs(int(got) - int(want)), tolerance, f"{tuple(actual)} != {expected}")


class MediaRuntimeTests(unittest.TestCase):
    def test_moviepy_is_replaced_by_pyav(self):
        self.assertIsNone(importlib.util.find_spec("moviepy"))
        self.assertEqual(av.__version__.split(".")[0], "18")

    def test_pyav_decodes_audio_with_named_speaker_channels(self):
        channels = ("FL", "FR", "TC")
        rate = 16000
        ramp = np.arange(4096, dtype=np.int16)
        samples = np.column_stack((ramp, -ramp, ramp // 2))

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "multichannel.wav"
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-f", "s16le", "-ar", str(rate),
                    "-ac", str(len(channels)), "-channel_layout", "+".join(channels), "-i", "pipe:0",
                    "-c:a", "pcm_s16le", str(path),
                ],
                input=samples.tobytes(),
                check=True,
            )
            with av.open(str(path)) as container:
                frames = list(container.decode(audio=0))

        self.assertTrue(frames)
        decoded = []
        for frame in frames:
            self.assertEqual(frame.sample_rate, rate)
            self.assertEqual(tuple(channel.name for channel in frame.layout.channels), channels)
            decoded.append(frame.to_ndarray().reshape(-1, len(channels)))
        np.testing.assert_array_equal(np.concatenate(decoded), samples)

    def test_pyav_encodes_and_decodes_video_through_pillow(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"

            with av.open(str(path), mode="w") as container:
                stream = container.add_stream("mpeg4", rate=12)
                stream.width = SIZE
                stream.height = SIZE
                stream.pix_fmt = "yuv420p"
                for array in solid_frames():
                    for packet in stream.encode(av.VideoFrame.from_ndarray(array, format="rgb24")):
                        container.mux(packet)
                for packet in stream.encode():
                    container.mux(packet)

            with av.open(str(path)) as container:
                frames = [frame.to_image() for frame in container.decode(video=0)]

            self.assertEqual(len(frames), FRAMES)
            image = frames[0]
            self.assertIsInstance(image, Image.Image)
            self.assertEqual(image.size, (SIZE, SIZE))
            assert_close(self, image.convert("RGB").getpixel((SIZE // 2, SIZE // 2)), COLOR)

            output = Path(directory) / "frame.png"
            image.save(output)
            with Image.open(output) as saved:
                self.assertEqual(saved.size, (SIZE, SIZE))

    def test_ffmpeg_cli_video_is_readable_by_opencv(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ffmpeg.mp4"
            hex_color = "0x{:02X}{:02X}{:02X}".format(*COLOR)
            subprocess.run(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                    "-i", f"color=c={hex_color}:s={SIZE}x{SIZE}:d=0.5:r=12",
                    "-c:v", "mpeg4", "-pix_fmt", "yuv420p", str(path),
                ],
                check=True,
                timeout=60,
            )

            capture = cv2.VideoCapture(str(path))
            try:
                self.assertTrue(capture.isOpened())
                ok, frame = capture.read()
            finally:
                capture.release()

            self.assertTrue(ok)
            self.assertEqual(frame.shape[:2], (SIZE, SIZE))
            blue, green, red = frame[SIZE // 2, SIZE // 2]
            assert_close(self, (red, green, blue), COLOR)

    def test_opencv_writes_video_read_back_by_pyav(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "opencv.mp4"
            writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 12, (SIZE, SIZE))
            try:
                self.assertTrue(writer.isOpened())
                for array in solid_frames():
                    writer.write(cv2.cvtColor(array, cv2.COLOR_RGB2BGR))
            finally:
                writer.release()

            with av.open(str(path)) as container:
                frames = [frame.to_ndarray(format="rgb24") for frame in container.decode(video=0)]

            self.assertEqual(len(frames), FRAMES)
            assert_close(self, frames[0][SIZE // 2, SIZE // 2], COLOR)

    def test_imageio_pyav_plugin_round_trip(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "imageio-pyav.mp4"
            imageio.imwrite(path, np.stack(solid_frames()), plugin="pyav", codec="mpeg4", fps=12)
            frames = imageio.imread(path, plugin="pyav")

            self.assertEqual(frames.shape[0], FRAMES)
            assert_close(self, frames[0][SIZE // 2, SIZE // 2], COLOR)

    def test_imageio_ffmpeg_plugin_round_trip(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "imageio-ffmpeg.mp4"
            with imageio_v2.get_writer(path, format="FFMPEG", fps=12, codec="mpeg4", macro_block_size=1) as writer:
                for array in solid_frames():
                    writer.append_data(array)

            with imageio_v2.get_reader(path, format="FFMPEG") as reader:
                frames = [frame for frame in reader]

            self.assertEqual(len(frames), FRAMES)
            assert_close(self, frames[0][SIZE // 2, SIZE // 2], COLOR)


if __name__ == "__main__":
    unittest.main()
