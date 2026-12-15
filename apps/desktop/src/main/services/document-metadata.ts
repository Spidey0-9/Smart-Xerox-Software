import { PDFDocument } from 'pdf-lib';

/**
 * Safely determines page count without executing any embedded scripts or macros.
 * Returns `1` for images (JPG/JPEG/PNG), parsed page count for PDFs, and `null`
 * for formats whose rendered pagination depends on an office layout engine (DOC/DOCX).
 */
export async function detectDocumentPageCount(
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
): Promise<number | null> {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = filename.toLowerCase();

  if (
    lowerMime === 'image/jpeg' ||
    lowerMime === 'image/png' ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    lowerName.endsWith('.png')
  ) {
    return 1;
  }

  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    try {
      const pdfDoc = await PDFDocument.load(bytes, {
        ignoreEncryption: true,
        updateMetadata: false,
      });
      const count = pdfDoc.getPageCount();
      return count > 0 ? count : null;
    } catch {
      return null;
    }
  }

  return null;
}
