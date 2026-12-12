import { PDFDocument } from '@cantoo/pdf-lib';
import { firstPageImageCount } from '../../test/helpers/pdf-fixtures';
import { pdftotext } from '../../test/helpers/pdf-render';
import { signaturePng } from '../../test/helpers/png-fixtures';
import {
  decodeLetterSignature,
  EMPLOYMENT_LETTER_PLACEHOLDERS,
  EmploymentLetterTemplateError,
  type EmploymentLetterValues,
  fillEmploymentLetter,
  LetterSignatureError,
  MAX_LETTER_SIGNATURE_BYTES,
  readEmploymentLetterTemplate,
  renderEmploymentLetter,
} from './employment-letter-pdf';

jest.setTimeout(30_000);

const values: EmploymentLetterValues = {
  legal_name: 'Alice Wang',
  issue_date: 'October 19, 2026',
  reference: 'SSL-20261019-ABC123',
  season: '2026/27',
  season_start: 'November 1, 2026',
  season_end: 'April 30, 2027',
  email: 'alice@example.com',
  certifications: '',
};

describe('fillEmploymentLetter', () => {
  it('replaces every placeholder, with or without inner spaces', () => {
    expect(
      fillEmploymentLetter('{{legal_name}} / {{ email }} / {{season}}', values),
    ).toBe('Alice Wang / alice@example.com / 2026/27');
  });

  it('rejects an unknown placeholder', () => {
    expect(() => fillEmploymentLetter('Dear {{display_name}}', values)).toThrow(
      EmploymentLetterTemplateError,
    );
  });

  it('does not treat inherited keys as placeholders', () => {
    expect(() => fillEmploymentLetter('{{constructor}}', values)).toThrow(
      EmploymentLetterTemplateError,
    );
  });
});

describe('the bundled template', () => {
  it('uses only known placeholders and includes the legal name', async () => {
    const template = await readEmploymentLetterTemplate();
    const used = [...template.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map(
      (m) => m[1],
    );
    expect(used).toContain('legal_name');
    for (const name of used) {
      expect(EMPLOYMENT_LETTER_PLACEHOLDERS).toContain(name);
    }
    expect(fillEmploymentLetter(template, values)).not.toContain('{{');
  });

  it('leaves no paragraph behind when there are no certifications', async () => {
    const template = await readEmploymentLetterTemplate();
    const withoutBlock = template.replace('{{certifications}}\n\n', '');
    expect(withoutBlock).not.toContain('{{certifications}}');
    const paragraphs = (text: string) =>
      text.split(/\n\s*\n/).map((paragraph) => paragraph.trim());
    expect(paragraphs(fillEmploymentLetter(template, values))).toEqual(
      paragraphs(fillEmploymentLetter(withoutBlock, values)),
    );
  });
});

describe('renderEmploymentLetter', () => {
  it('renders the bundled letter on letterhead without stating employment', async () => {
    const bytes = await renderEmploymentLetter(
      fillEmploymentLetter(await readEmploymentLetterTemplate(), values),
      values.reference,
    );
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe('Letter of engagement');
    const text = (await pdftotext(bytes)).replace(/\s+/g, ' ');
    expect(text).toContain('Serendipity Snow Inc.');
    expect(text).toContain(
      'operating as Serendipity Snow School and Serendipity Ski and Snowboard Club',
    );
    expect(text).toContain(
      '24 Mount St. Louis Road West, Coldwater, Ontario L0K 1E0',
    );
    expect(text).toContain('Business Number 749052213');
    expect(text).toContain('+1 647 521 6850');
    expect(text).toContain('https://ssnow.club');
    expect(text).toContain('Confirmation of Engagement');
    expect(text).toContain('Reference: SSL-20261019-ABC123');
    expect(text).toContain(
      'Alice Wang is engaged by Serendipity Snow Inc., operating as Serendipity Snow School and Serendipity Ski and Snowboard Club, as a seasonal independent contractor',
    );
    expect(text).toContain(
      'Mount St. Louis Moonstone, 24 Mount St. Louis Road West, Coldwater, Ontario L0K 1E0, and is an active instructor',
    );
    expect(text).toContain(
      'Mount St. Louis Moonstone lists Serendipity Snow as an approved partner snow school at https://www.mountstlouis.com/partnered-clubs-and-groups/.',
    );
    expect(text).toContain('Wenyue Deng Chief Executive Officer');
    expect(text).toContain(
      'Issued electronically by Serendipity Snow Inc. Reference SSL-20261019-ABC123.',
    );
    expect(text).not.toMatch(/employ|full-time/i);
    expect(text).not.toContain('alice@example.com');
    expect(text).not.toContain('holds the following');
  });

  it('prints the certifications paragraph after the place of work', async () => {
    const bytes = await renderEmploymentLetter(
      fillEmploymentLetter(await readEmploymentLetterTemplate(), {
        ...values,
        certifications:
          'Alice Wang holds the following certification, verified by Serendipity Snow Inc. against the certificate on file:\nCASI Level 2 (snowboard instructor), valid until November 30, 2027',
      }),
      values.reference,
    );
    const text = (await pdftotext(bytes)).replace(/\s+/g, ' ');
    expect(text).toContain(
      'https://www.mountstlouis.com/partnered-clubs-and-groups/. Alice Wang holds the following certification, verified by Serendipity Snow Inc. against the certificate on file: CASI Level 2 (snowboard instructor), valid until November 30, 2027 For verification',
    );
    expect(text).not.toMatch(/employ|full-time/i);
  });

  it('draws the heading, keeps line breaks and renders Chinese text', async () => {
    const bytes = await renderEmploymentLetter(
      '# Letter title\n\nFirst line\nSecond line\n\n兹证明 Alice Wang 受雇于 SSnow。',
      'SSL-20261019-ABC123',
    );
    const text = await pdftotext(bytes);
    expect(text).toContain('Letter title');
    expect(text).toMatch(/First line\s*\nSecond line/);
    expect(text).toContain('兹证明 Alice Wang 受雇于 SSnow。');
    expect(text).not.toContain('# ');
  });

  it('wraps long paragraphs and continues on a new page', async () => {
    const paragraph = 'engagement '.repeat(120).trim();
    const bytes = await renderEmploymentLetter(
      Array.from({ length: 8 }, () => paragraph).join('\n\n'),
      'SSL-20261019-ABC123',
    );
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    const pages = (await pdftotext(bytes)).split('\f').filter(Boolean);
    for (const page of pages) {
      expect(page).toContain('Reference SSL-20261019-ABC123.');
    }
  });
});

describe('decodeLetterSignature', () => {
  it('treats an unset or blank value as no signature', async () => {
    await expect(decodeLetterSignature(undefined)).resolves.toBeNull();
    await expect(decodeLetterSignature('  ')).resolves.toBeNull();
  });

  it('decodes a base64 PNG', async () => {
    const png = signaturePng(300, 100);
    await expect(
      decodeLetterSignature(png.toString('base64')),
    ).resolves.toEqual(new Uint8Array(png));
  });

  it.each([
    ['text that is not base64', 'not a png!'],
    ['a file that is not a PNG', Buffer.from('%PDF-1.7').toString('base64')],
    [
      'a truncated PNG',
      signaturePng(300, 100).subarray(0, 60).toString('base64'),
    ],
  ])('rejects %s', async (_label, value) => {
    await expect(decodeLetterSignature(value)).rejects.toThrow(
      LetterSignatureError,
    );
  });

  it('rejects a PNG of 200 KB or more', async () => {
    const png = signaturePng(400, 200, { noise: true });
    expect(png.length).toBeGreaterThanOrEqual(MAX_LETTER_SIGNATURE_BYTES);
    await expect(decodeLetterSignature(png.toString('base64'))).rejects.toThrow(
      LetterSignatureError,
    );
  });
});

describe('the signature image', () => {
  const letter = async () =>
    fillEmploymentLetter(await readEmploymentLetterTemplate(), values);

  it('draws the signature above the typed name when one is given', async () => {
    const bytes = await renderEmploymentLetter(
      await letter(),
      values.reference,
      new Uint8Array(signaturePng(300, 100)),
    );
    expect(await firstPageImageCount(bytes)).toBe(2);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    const text = (await pdftotext(bytes)).replace(/\s+/g, ' ');
    expect(text).toContain('Sincerely, Wenyue Deng Chief Executive Officer');
  });

  it('draws only the logo without a signature', async () => {
    const bytes = await renderEmploymentLetter(
      await letter(),
      values.reference,
    );
    expect(await firstPageImageCount(bytes)).toBe(1);
  });
});
