"""Kernel and PDF capabilities shared by both Jupyter image profiles."""

from pathlib import Path
import tempfile
import unittest

import nbformat
from nbclient import NotebookClient
from nbconvert import HTMLExporter
from pypdf import PdfReader


class KernelRuntimeTests(unittest.TestCase):
    def test_kernel_executes_and_exports_a_notebook(self):
        notebook = nbformat.v4.new_notebook(cells=[
            nbformat.v4.new_code_cell(
                "from pypdf import PdfWriter\n"
                "writer = PdfWriter()\n"
                "writer.add_blank_page(width=72, height=72)\n"
                "writer.encrypt('fixture', algorithm='AES-256')\n"
                "writer.write('result.pdf')\n"
                "print('GAIA notebook:', 17 * 23)"
            ),
        ])

        with tempfile.TemporaryDirectory() as directory:
            executed = NotebookClient(
                notebook,
                timeout=30,
                kernel_name="python3",
                resources={"metadata": {"path": directory}},
            ).execute()
            with (Path(directory) / "result.pdf").open("rb") as pdf:
                reader = PdfReader(pdf)
                self.assertTrue(reader.is_encrypted)
                self.assertNotEqual(reader.decrypt("fixture"), 0)
                self.assertEqual(len(reader.pages), 1)

        self.assertEqual(executed.cells[0].outputs[0].text, "GAIA notebook: 391\n")
        html, _ = HTMLExporter().from_notebook_node(executed)
        self.assertIn("GAIA notebook: 391", html)
