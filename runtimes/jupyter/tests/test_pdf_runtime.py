"""Offline integration checks for the packaged Python runtime."""

import importlib.util
from io import BytesIO
import subprocess
import sys
import unittest

import pymupdf
from PIL import Image, UnidentifiedImageError
from nltk.tokenize import TreebankWordTokenizer
from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, NumberObject


def text_pdf(text):
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((72, 72), text)
        return document.tobytes()


def image_pdf(image_format):
    """Build a PDF whose image claims JPEG independently of its actual format."""
    image_bytes = BytesIO()
    Image.new("RGB", (2, 2), (25, 80, 190)).save(image_bytes, format=image_format)
    image = DecodedStreamObject()
    image.set_data(image_bytes.getvalue())
    image.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Image"),
        NameObject("/Width"): NumberObject(2),
        NameObject("/Height"): NumberObject(2),
        NameObject("/ColorSpace"): NameObject("/DeviceRGB"),
        NameObject("/BitsPerComponent"): NumberObject(8),
        NameObject("/Filter"): NameObject("/DCTDecode"),
    })
    writer = PdfWriter()
    page = writer.add_blank_page(width=72, height=72)
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/XObject"): DictionaryObject({NameObject("/Fixture"): writer._add_object(image)}),
    })
    result = BytesIO()
    writer.write(result)
    result.seek(0)
    return result


class PdfRuntimeTests(unittest.TestCase):
    def test_only_maintained_pdf_namespace_is_installed(self):
        self.assertIsNone(importlib.util.find_spec("PyPDF2"))

    def test_read_merge_write_extract_and_metadata(self):
        writer = PdfWriter()
        writer.append(BytesIO(text_pdf("GAIA PDF fixture: 37 * 14 = 518")))
        writer.append(BytesIO(text_pdf("Second page")))
        writer.add_metadata({"/Title": "GAIA runtime PDF"})

        output = BytesIO()
        writer.write(output)
        output.seek(0)
        reader = PdfReader(output)

        self.assertEqual(len(reader.pages), 2)
        self.assertIn("37 * 14 = 518", reader.pages[0].extract_text())
        self.assertIn("Second page", reader.pages[1].extract_text())
        self.assertEqual(reader.metadata.title, "GAIA runtime PDF")

    def test_aes_encryption_and_decryption(self):
        writer = PdfWriter()
        writer.append(BytesIO(text_pdf("Encrypted fixture")))
        writer.encrypt("fixture-password", algorithm="AES-256")

        output = BytesIO()
        writer.write(output)
        output.seek(0)
        reader = PdfReader(output)

        self.assertTrue(reader.is_encrypted)
        self.assertEqual(reader.decrypt("incorrect-password"), 0)
        self.assertNotEqual(reader.decrypt("fixture-password"), 0)
        self.assertIn("Encrypted fixture", reader.pages[0].extract_text())

    def test_unterminated_comment_finishes_in_bounded_process(self):
        # GHSA-4vvm-4w3v-6mr8: EOF must terminate comment parsing.
        code = """
from pypdf.generic import ContentStream, DecodedStreamObject

stream = DecodedStreamObject()
stream.set_data(b"% comment without a newline")
assert ContentStream(stream, None).operations == []
"""
        result = subprocess.run(
            [sys.executable, "-c", code],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)

    def test_truncated_pdf_is_rejected(self):
        source = BytesIO(b"%PDF-1.7\n1 0 obj\n<<")
        with self.assertRaises(PdfReadError):
            PdfReader(source, strict=True)

    def test_jpeg_image_extraction_is_preserved(self):
        reader = PdfReader(image_pdf("JPEG"))
        extracted = reader.pages[0].images[0]
        self.assertEqual(extracted.image.format, "JPEG")
        self.assertEqual(extracted.image.size, (2, 2))

    def test_jpeg_filter_rejects_other_image_formats(self):
        for image_format in ("PNG", "BMP", "GIF", "TIFF"):
            with self.subTest(image_format=image_format):
                reader = PdfReader(image_pdf(image_format))
                with self.assertRaises(UnidentifiedImageError):
                    reader.pages[0].images[0]

    def test_offline_nltk_tokenization_is_preserved(self):
        tokens = TreebankWordTokenizer().tokenize("GAIA keeps local NLP working.")

        self.assertEqual(tokens, ["GAIA", "keeps", "local", "NLP", "working", "."])


if __name__ == "__main__":
    unittest.main(verbosity=2)
