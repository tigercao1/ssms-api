import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type PDFFont,
  type PDFImage,
  type PDFPage,
  rgb,
} from '@cantoo/pdf-lib';
import { wrap } from './pdf-stamper';

export const ISSUER = {
  legalName: 'Serendipity Snow Inc.',
  operatingAs:
    'operating as Serendipity Snow School and Serendipity Ski and Snowboard Club',
  address: '24 Mount St. Louis Road West, Coldwater, Ontario L0K 1E0',
  phone: '+1 647 521 6850',
  email: 'admin@ssnow.club',
  website: 'https://ssnow.club',
  businessNumber: '749052213',
} as const;

export const LETTERHEAD_LOGO = join(
  __dirname,
  '..',
  '..',
  'assets',
  'letterhead',
  'logo.png',
);

export const PAGE_SIZE: [number, number] = [612, 792];
export const PAGE_MARGIN = 72;
export const TEXT_COLOUR = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.35, 0.35, 0.35);
const RULE_COLOUR = rgb(0.6, 0.6, 0.6);
const TOP = 40;
const LOGO_HEIGHT = 56;
const LOGO_GAP = 18;
const NAME_SIZE = 11;
const DETAIL_SIZE = 8;
const DETAIL_GAP = 3;
const FOOTER_SIZE = 8;
const FOOTER_Y = 36;

let logoBytes: Promise<Uint8Array> | null = null;

export function loadLetterheadLogo(): Promise<Uint8Array> {
  logoBytes ??= readFile(LETTERHEAD_LOGO).catch((err: unknown) => {
    logoBytes = null;
    throw err;
  });
  return logoBytes;
}

export function documentReference(
  secret: string,
  prefix: string,
  issueDate: string,
  ...parts: string[]
): string {
  const code = createHmac('sha256', secret)
    .update([prefix, issueDate, ...parts].join('.'))
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `${prefix}-${issueDate.replaceAll('-', '')}-${code}`;
}

export function drawLetterhead(
  page: PDFPage,
  font: PDFFont,
  logo: PDFImage,
): number {
  const { width, height } = page.getSize();
  const right = width - PAGE_MARGIN;
  const top = height - TOP;
  const logoWidth = (logo.width / logo.height) * LOGO_HEIGHT;
  page.drawImage(logo, {
    x: PAGE_MARGIN,
    y: top - LOGO_HEIGHT,
    width: logoWidth,
    height: LOGO_HEIGHT,
  });
  const columnWidth = right - (PAGE_MARGIN + logoWidth + LOGO_GAP);
  const rows: [string, number][] = [
    [ISSUER.legalName, NAME_SIZE],
    ...wrap(ISSUER.operatingAs, font, DETAIL_SIZE, columnWidth).map(
      (row): [string, number] => [row, DETAIL_SIZE],
    ),
    [ISSUER.address, DETAIL_SIZE],
    [`Business Number ${ISSUER.businessNumber}`, DETAIL_SIZE],
    [`${ISSUER.phone}  |  ${ISSUER.email}  |  ${ISSUER.website}`, DETAIL_SIZE],
  ];
  let y = top;
  for (const [text, size] of rows) {
    y -= size;
    page.drawText(text, {
      x: right - font.widthOfTextAtSize(text, size),
      y,
      size,
      font,
      color: size === NAME_SIZE ? TEXT_COLOUR : MUTED,
    });
    y -= DETAIL_GAP;
  }
  const ruleY = Math.min(y, top - LOGO_HEIGHT) - 10;
  page.drawLine({
    start: { x: PAGE_MARGIN, y: ruleY },
    end: { x: right, y: ruleY },
    thickness: 0.75,
    color: RULE_COLOUR,
  });
  return ruleY - 24;
}

export function drawFooter(
  page: PDFPage,
  font: PDFFont,
  text: string,
  pageLabel?: string,
): void {
  page.drawText(text, {
    x: PAGE_MARGIN,
    y: FOOTER_Y,
    size: FOOTER_SIZE,
    font,
    color: MUTED,
  });
  if (pageLabel) {
    page.drawText(pageLabel, {
      x:
        page.getWidth() -
        PAGE_MARGIN -
        font.widthOfTextAtSize(pageLabel, FOOTER_SIZE),
      y: FOOTER_Y,
      size: FOOTER_SIZE,
      font,
      color: MUTED,
    });
  }
}
