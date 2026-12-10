import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as fontkit from '@cantoo/fontkit';
import { PDFDocument } from '@cantoo/pdf-lib';
import {
  drawFooter,
  drawLetterhead,
  ISSUER,
  loadLetterheadLogo,
  PAGE_MARGIN,
  PAGE_SIZE,
  TEXT_COLOUR,
} from './letterhead';
import { loadStampFonts, wrap } from './pdf-stamper';

export const EMPLOYMENT_LETTER_TEMPLATE = join(
  __dirname,
  '..',
  '..',
  'assets',
  'employment-letter',
  'template.txt',
);

export const EMPLOYMENT_LETTER_PLACEHOLDERS = [
  'legal_name',
  'issue_date',
  'reference',
  'season',
  'season_start',
  'season_end',
  'email',
  'certifications',
] as const;

export type EmploymentLetterValues = Record<
  (typeof EMPLOYMENT_LETTER_PLACEHOLDERS)[number],
  string
>;

const BODY_SIZE = 11;
const HEADING_SIZE = 16;
const LINE_GAP = 5;
const PARAGRAPH_GAP = 10;
const PLACEHOLDER = /\{\{\s*([^}]*?)\s*\}\}/g;
const SIGNATURE_HEIGHT = 40;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
export const MAX_LETTER_SIGNATURE_BYTES = 200 * 1024;

export class EmploymentLetterTemplateError extends Error {}
export class LetterSignatureError extends Error {}

export async function decodeLetterSignature(
  base64: string | undefined,
): Promise<Uint8Array | null> {
  const value = base64?.replace(/\s+/g, '') ?? '';
  if (value === '') {
    return null;
  }
  if (!BASE64.test(value)) {
    throw new LetterSignatureError('not valid base64');
  }
  const bytes = new Uint8Array(Buffer.from(value, 'base64'));
  if (bytes.length >= MAX_LETTER_SIGNATURE_BYTES) {
    throw new LetterSignatureError(
      `${bytes.length} bytes, the limit is ${MAX_LETTER_SIGNATURE_BYTES}`,
    );
  }
  if (!PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    throw new LetterSignatureError('not a PNG');
  }
  try {
    await (await PDFDocument.create()).embedPng(bytes);
  } catch (err) {
    throw new LetterSignatureError(
      `PNG cannot be decoded: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return bytes;
}

export function readEmploymentLetterTemplate(
  path: string = EMPLOYMENT_LETTER_TEMPLATE,
): Promise<string> {
  return readFile(path, 'utf8');
}

export function fillEmploymentLetter(
  template: string,
  values: EmploymentLetterValues,
): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    if (!Object.hasOwn(values, name)) {
      throw new EmploymentLetterTemplateError(
        `Unknown letter placeholder {{${name}}}`,
      );
    }
    return values[name as keyof EmploymentLetterValues];
  });
}

export async function renderEmploymentLetter(
  text: string,
  reference: string,
  signature: Uint8Array | null = null,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle('Letter of engagement');
  doc.setAuthor(ISSUER.legalName);
  doc.setProducer(ISSUER.legalName);
  const font = await doc.embedFont((await loadStampFonts()).text, {
    subset: true,
  });
  const logo = await doc.embedPng(await loadLetterheadLogo());
  const signatureImage = signature ? await doc.embedPng(signature) : null;
  const width = PAGE_SIZE[0] - 2 * PAGE_MARGIN;
  let page = doc.addPage(PAGE_SIZE);
  let y = drawLetterhead(page, font, logo);
  const reserve = (height: number) => {
    if (y - height < PAGE_MARGIN) {
      page = doc.addPage(PAGE_SIZE);
      y = PAGE_SIZE[1] - PAGE_MARGIN;
    }
    y -= height;
  };
  const line = (value: string, size: number) => {
    reserve(size);
    page.drawText(value, { x: PAGE_MARGIN, y, size, font, color: TEXT_COLOUR });
    y -= LINE_GAP;
  };
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');
  for (const [index, trimmed] of paragraphs.entries()) {
    if (signatureImage && index === paragraphs.length - 1) {
      const scaled = signatureImage.scaleToFit(width, SIGNATURE_HEIGHT);
      reserve(scaled.height);
      page.drawImage(signatureImage, { x: PAGE_MARGIN, y, ...scaled });
      y -= LINE_GAP;
    }
    const heading = trimmed.startsWith('# ');
    const size = heading ? HEADING_SIZE : BODY_SIZE;
    const body = heading ? trimmed.slice(2).trim() : trimmed;
    for (const row of wrap(body, font, size, width)) {
      line(row, size);
    }
    y -= PARAGRAPH_GAP;
  }
  for (const each of doc.getPages()) {
    drawFooter(
      each,
      font,
      `Issued electronically by ${ISSUER.legalName} Reference ${reference}.`,
    );
  }
  return doc.save({ useObjectStreams: true });
}
