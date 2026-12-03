"""Offline checks for the standalone Python image's retained capabilities."""

from io import BytesIO
import os
from pathlib import Path
import tempfile
import unittest

from bs4 import BeautifulSoup
import imageio.v3 as imageio
import jupyterlab
import matplotlib
matplotlib.use("Agg")
from matplotlib import pyplot
import numpy as np
import pandas as pd
from PIL import Image
import requests
from sklearn.linear_model import LinearRegression


class PythonRuntimeTests(unittest.TestCase):
    def test_non_root_identity(self):
        self.assertEqual(os.getuid(), 10001)

    def test_dataframes_and_model_execution(self):
        frame = pd.DataFrame({"x": [1, 2, 3], "y": [2, 4, 6]})
        model = LinearRegression().fit(frame[["x"]], frame["y"])

        self.assertAlmostEqual(model.predict(pd.DataFrame({"x": [4]}))[0], 8)
        self.assertEqual(np.array(frame["x"]).sum(), 6)

    def test_plot_and_image_round_trip(self):
        with tempfile.TemporaryDirectory() as directory:
            plot = Path(directory) / "plot.png"
            figure, axes = pyplot.subplots()
            axes.plot([1, 2], [3, 4])
            figure.savefig(plot)
            pyplot.close(figure)

            self.assertGreater(imageio.imread(plot).size, 0)

        buffer = BytesIO()
        Image.new("RGB", (8, 8), "blue").save(buffer, format="PNG")
        buffer.seek(0)
        self.assertEqual(Image.open(buffer).size, (8, 8))

    def test_http_preparation_and_html_parsing_without_network(self):
        request = requests.Request("GET", "https://example.test", params={"q": "a b"}).prepare()

        self.assertEqual(request.url, "https://example.test/?q=a+b")
        self.assertEqual(BeautifulSoup("<p>GAIA</p>", "html.parser").p.text, "GAIA")
        self.assertTrue(jupyterlab.__version__)


if __name__ == "__main__":
    unittest.main(verbosity=2)
