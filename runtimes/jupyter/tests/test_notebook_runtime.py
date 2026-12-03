"""Offline execution contracts for the packaged notebook and scientific stack."""

from io import BytesIO
import unittest

import imageio.v3 as imageio
import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import spacy
import xarray as xr
from scipy.linalg import solve
from scrapy.http import HtmlResponse
from sklearn.linear_model import LinearRegression


class NotebookRuntimeTests(unittest.TestCase):
    def test_scientific_data_fits_and_renders(self):
        frame = pd.DataFrame({"x": [1.0, 2.0, 3.0], "y": [3.0, 5.0, 7.0]})
        model = LinearRegression().fit(frame[["x"]], frame["y"])
        np.testing.assert_allclose(model.predict(pd.DataFrame({"x": [4.0]})), [9.0])
        np.testing.assert_allclose(solve([[2.0, 0.0], [0.0, 4.0]], [6.0, 8.0]), [3.0, 2.0])

        dataset = xr.Dataset.from_dataframe(frame)
        self.assertEqual(float(dataset.y.mean()), 5.0)

        figure, axis = plt.subplots()
        try:
            axis.plot(frame["x"], frame["y"])
            output = BytesIO()
            figure.savefig(output, format="png")
            pixels = imageio.imread(output.getvalue(), extension=".png")
            self.assertGreater(pixels.shape[0], 100)
            self.assertGreater(pixels.shape[1], 100)
            self.assertGreater(int(pixels.max()) - int(pixels.min()), 0)
        finally:
            plt.close(figure)

    def test_html_extraction_and_local_tokenization(self):
        response = HtmlResponse(
            url="https://example.invalid/fixture",
            body=b"<html><body><p>GAIA runtime works.</p></body></html>",
            encoding="utf-8",
        )
        text = response.css("p::text").get()
        self.assertEqual(text, "GAIA runtime works.")
        document = spacy.blank("en")(text)
        self.assertEqual([token.text for token in document], ["GAIA", "runtime", "works", "."])


if __name__ == "__main__":
    unittest.main(verbosity=2)
