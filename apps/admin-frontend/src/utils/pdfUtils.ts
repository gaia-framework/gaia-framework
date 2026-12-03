import { getDocument, type PDFDocumentProxy } from 'pdfjs-dist';

export const extractTextFromPDF = async (fileData: ArrayBuffer): Promise<string> => {
  const loadingTask = getDocument({ data: fileData });
  const pdf: PDFDocumentProxy = await loadingTask.promise;
  let extractedText = '';

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const textItems = textContent.items
          .filter((item: any) => 'str' in item)
          .map((item: any) => item.str)
          .join(' ');
      extractedText += textItems + ' ';
  }

  return extractedText;
};