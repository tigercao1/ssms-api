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

export class EmploymentLetterTemplateError extends Error {}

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
  const width = PAGE_SIZE[0] - 2 * PAGE_MARGIN;
  let page = doc.addPage(PAGE_SIZE);
  let y = drawLetterhead(page, font, logo);
  const line = (value: string, size: number) => {
    if (y - size < PAGE_MARGIN) {
      page = doc.addPage(PAGE_SIZE);
      y = PAGE_SIZE[1] - PAGE_MARGIN;
    }
    y -= size;
    page.drawText(value, { x: PAGE_MARGIN, y, size, font, color: TEXT_COLOUR });
    y -= LINE_GAP;
  };
  for (const paragraph of text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const trimmed = paragraph.trim();
    if (trimmed === '') {
      continue;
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
