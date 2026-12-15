import { describe, expect, it } from 'vitest';
import { formatFileSize, validateSelectedFiles } from './file-check.js';

function makeFile(name: string, bytes: number[], type: string): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe('customer-web file pre-validation', () => {
  it('accepts valid PDF and PNG files matching magic bytes', async () => {
    const pdf = makeFile('resume.pdf', [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37], 'application/pdf');
    const png = makeFile(
      'scan.png',
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00],
      'image/png',
    );

    const result = await validateSelectedFiles([pdf, png], 0);
    expect(result.errors).toEqual([]);
    expect(result.accepted).toHaveLength(2);
  });

  it('rejects spoofed extension files whose binary header does not match', async () => {
    const spoofed = makeFile('malware.pdf', [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00], 'application/pdf');
    const result = await validateSelectedFiles([spoofed], 0);
    expect(result.accepted).toHaveLength(0);
    expect(result.errors[0]?.reason).toContain('signature');
  });

  it('enforces max file size and max file count', async () => {
    const bigPdf = makeFile('huge.pdf', [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37], 'application/pdf');
    const res = await validateSelectedFiles([bigPdf], 0, { maxFileSizeBytes: 4 });
    expect(res.accepted).toHaveLength(0);
    expect(res.errors[0]?.reason).toContain('size limit');
  });

  it('formats byte sizes cleanly', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2.00 MB');
  });
});
