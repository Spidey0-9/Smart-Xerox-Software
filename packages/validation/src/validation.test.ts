import { describe, expect, it } from 'vitest';
import { validateFileSignature } from './file-signatures.js';
import { printConfigInputSchema, updateSettingsInputSchema } from './schemas.js';

describe('File signature validation', () => {
  it('accepts valid PDF magic bytes', () => {
    const pdfHeader = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    expect(validateFileSignature(pdfHeader, 'notes.pdf')).toEqual({ valid: true });
  });

  it('rejects spoofed extension when magic bytes do not match', () => {
    const exeHeader = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]); // MZ executable
    const result = validateFileSignature(exeHeader, 'invoice.pdf');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('signature');
  });

  it('rejects unsupported executable extensions', () => {
    const result = validateFileSignature(new Uint8Array([0x4d, 0x5a]), 'script.exe');
    expect(result.valid).toBe(false);
  });

  it('validates PNG and JPEG signatures', () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpgHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    expect(validateFileSignature(pngHeader, 'id-card.png').valid).toBe(true);
    expect(validateFileSignature(jpgHeader, 'photo.jpg').valid).toBe(true);
  });
});

describe('Schema validation', () => {
  it('validates print configuration input', () => {
    const parsed = printConfigInputSchema.parse({
      copies: 3,
      pageRange: '1-4, 7',
      colorMode: 'bw',
      duplexMode: 'double',
      paperSize: 'A4',
      targetPrinterName: 'HP LaserJet Pro',
    });
    expect(parsed.copies).toBe(3);
  });

  it('rejects invalid page range syntax', () => {
    expect(() =>
      printConfigInputSchema.parse({
        copies: 1,
        pageRange: 'drop table jobs',
        colorMode: 'bw',
        duplexMode: 'single',
        paperSize: 'A4',
        targetPrinterName: null,
      }),
    ).toThrow();
  });

  it('rejects invalid cloud API URL in settings update', () => {
    expect(() => updateSettingsInputSchema.parse({ cloudApiUrl: 'javascript:alert(1)' })).toThrow();
  });
});
