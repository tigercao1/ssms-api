import * as fontkit from '@cantoo/fontkit';
import {
  PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  rgb,
} from '@cantoo/pdf-lib';
import { longDate } from '../documents/employment-letter.service';
import {
  drawFooter,
  drawLetterhead,
  ISSUER,
  loadLetterheadLogo,
  PAGE_MARGIN,
  PAGE_SIZE,
  TEXT_COLOUR,
} from '../documents/letterhead';
import { loadStampFonts, wrap } from '../documents/pdf-stamper';
import type { EarningsStatement, StatementLine } from './earnings-statements';

export const STATEMENT_TITLE = 'Statement of Earnings';
export const STATEMENT_SUBTITLE = 'Independent Contractor';
export const NO_DEDUCTIONS_NOTE =
  'No source deductions are withheld. Payee is an independent contractor; amounts are reported on a T4A.';

const MUTED = rgb(0.4, 0.4, 0.4);
const SHADE = rgb(0.94, 0.95, 0.97);
const RULE_COLOUR = rgb(0.75, 0.75, 0.75);
const LEFT = PAGE_MARGIN;
const RIGHT = PAGE_SIZE[0] - PAGE_MARGIN;
const DETAILS_X = LEFT + 250;
const TITLE_SIZE = 16;
const LABEL_SIZE = 7.5;
const TEXT_SIZE = 9;
const NOTE_SIZE = 8.5;
const SUMMARY_SIZE = 9.5;
const ROW_HEIGHT = 18;
const WRAP_HEIGHT = 11;
const SUMMARY_HEIGHT = 150;

const COLUMNS = {
  date: LEFT + 6,
  description: LEFT + 82,
  descriptionWidth: 180,
  hours: LEFT + 330,
  rate: LEFT + 400,
  amount: RIGHT - 6,
};

const SHORT_DATE = new Intl.DateTimeFormat('en-CA', {
  dateStyle: 'medium',
  timeZone: 'UTC',
});

function shortDate(isoDate: string): string {
  return SHORT_DATE.format(new Date(`${isoDate}T00:00:00Z`));
}

export function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat('en-CA', {
    style: 'currency',
    currency,
  }).format(cents / 100);
}

function rateLabel(line: StatementLine, currency: string): string {
  if (line.rate === null) {
    return '';
  }
  const money = formatMoney(Math.round(line.rate * 100), currency);
  return line.rateUnit === 'day' ? `${money}/day` : money;
}

class StatementWriter {
  readonly pages: PDFPage[] = [];
  page: PDFPage;
  y: number;

  constructor(
    private readonly doc: PDFDocument,
    readonly font: PDFFont,
    logo: PDFImage,
  ) {
    this.page = doc.addPage(PAGE_SIZE);
    this.pages.push(this.page);
    this.y = drawLetterhead(this.page, font, logo);
  }

  room(height: number): boolean {
    return this.y - height >= PAGE_MARGIN;
  }

  newPage(): void {
    this.page = this.doc.addPage(PAGE_SIZE);
    this.pages.push(this.page);
    this.y = PAGE_SIZE[1] - PAGE_MARGIN;
  }

  text(
    value: string,
    x: number,
    size: number,
    options: { right?: boolean; muted?: boolean; y?: number } = {},
  ): void {
    this.page.drawText(value, {
      x: options.right ? x - this.font.widthOfTextAtSize(value, size) : x,
      y: options.y ?? this.y,
      size,
      font: this.font,
      color: options.muted ? MUTED : TEXT_COLOUR,
    });
  }

  rule(from: number, to: number, y: number, strong = false): void {
    this.page.drawLine({
      start: { x: from, y },
      end: { x: to, y },
      thickness: strong ? 0.75 : 0.4,
      color: strong ? TEXT_COLOUR : RULE_COLOUR,
    });
  }
}

function drawHeading(out: StatementWriter, statement: EarningsStatement): void {
  out.text(STATEMENT_TITLE, LEFT, TITLE_SIZE);
  out.text(STATEMENT_SUBTITLE, RIGHT, 10, {
    right: true,
    muted: true,
    y: out.y + 2,
  });
  out.y -= 30;
  out.text('PAYEE', LEFT, LABEL_SIZE, { muted: true });
  out.text('STATEMENT DETAILS', DETAILS_X, LABEL_SIZE, { muted: true });
  const top = out.y - 15;
  out.text(statement.payeeName, LEFT, 10.5, { y: top });
  out.text(statement.payeeEmail, LEFT, TEXT_SIZE, { y: top - 14 });
  const parts = `Role: ${statement.payeeRole}`.split('; ');
  const role = parts.flatMap((part, index) =>
    wrap(
      index < parts.length - 1 ? `${part};` : part,
      out.font,
      TEXT_SIZE,
      DETAILS_X - LEFT - 20,
    ),
  );
  role.forEach((row, index) =>
    out.text(row, LEFT, TEXT_SIZE, { y: top - 28 - index * 12 }),
  );
  const details: [string, string][] = [
    ['Statement no.', statement.number],
    ['Issue date', longDate(statement.issueDate)],
    [
      'Pay period',
      `${shortDate(statement.startsOn)} to ${shortDate(statement.endsOn)}`,
    ],
    ['Payment date', longDate(statement.paidOn)],
    ['Currency', statement.currency],
  ];
  details.forEach(([label, value], index) => {
    const y = top - index * 14;
    out.text(label, DETAILS_X, TEXT_SIZE, { muted: true, y });
    out.text(value, RIGHT, TEXT_SIZE, { right: true, y });
  });
  out.y = Math.min(top - details.length * 14, top - 28 - role.length * 12) - 14;
}

function drawTableHeader(out: StatementWriter): void {
  out.page.drawRectangle({
    x: LEFT,
    y: out.y - 6,
    width: RIGHT - LEFT,
    height: 20,
    color: SHADE,
  });
  const label = { muted: true };
  out.text('DATE', COLUMNS.date, LABEL_SIZE, label);
  out.text('DESCRIPTION', COLUMNS.description, LABEL_SIZE, label);
  out.text('HOURS', COLUMNS.hours, LABEL_SIZE, { ...label, right: true });
  out.text('RATE', COLUMNS.rate, LABEL_SIZE, { ...label, right: true });
  out.text('AMOUNT', COLUMNS.amount, LABEL_SIZE, { ...label, right: true });
  out.y -= 22;
}

function drawLines(out: StatementWriter, statement: EarningsStatement): void {
  drawTableHeader(out);
  for (const line of statement.lines) {
    const description = wrap(
      line.description,
      out.font,
      TEXT_SIZE,
      COLUMNS.descriptionWidth,
    );
    if (!out.room(ROW_HEIGHT + (description.length - 1) * WRAP_HEIGHT)) {
      out.newPage();
      drawTableHeader(out);
    }
    out.text(line.date ? shortDate(line.date) : '', COLUMNS.date, TEXT_SIZE);
    out.text(
      line.minutes === null ? '' : (line.minutes / 60).toFixed(2),
      COLUMNS.hours,
      TEXT_SIZE,
      { right: true },
    );
    out.text(rateLabel(line, statement.currency), COLUMNS.rate, TEXT_SIZE, {
      right: true,
    });
    out.text(
      formatMoney(line.amountCents, statement.currency),
      COLUMNS.amount,
      TEXT_SIZE,
      { right: true },
    );
    description.forEach((row, index) => {
      out.text(row, COLUMNS.description, TEXT_SIZE, {
        y: out.y - index * WRAP_HEIGHT,
      });
    });
    out.y -= (description.length - 1) * WRAP_HEIGHT + 6;
    out.rule(LEFT, RIGHT, out.y);
    out.y -= 12;
  }
  if (!out.room(ROW_HEIGHT)) {
    out.newPage();
  }
  const minutes = statement.lines.reduce(
    (sum, line) => sum + (line.minutes ?? 0),
    0,
  );
  out.text('Total hours', COLUMNS.description, TEXT_SIZE);
  out.text((minutes / 60).toFixed(2), COLUMNS.hours, TEXT_SIZE, {
    right: true,
  });
  out.y -= 30;
}

function drawSummary(out: StatementWriter, statement: EarningsStatement): void {
  if (!out.room(SUMMARY_HEIGHT)) {
    out.newPage();
  }
  const money = (cents: number) => formatMoney(cents, statement.currency);
  const top = out.y + 14;
  wrap(NO_DEDUCTIONS_NOTE, out.font, NOTE_SIZE, 230).forEach((row, index) =>
    out.text(row, LEFT, NOTE_SIZE, { muted: true, y: top - 14 - index * 12 }),
  );
  const row = (label: string, value: string) => {
    out.text(label, DETAILS_X + 10, SUMMARY_SIZE);
    out.text(value, RIGHT - 10, SUMMARY_SIZE, { right: true });
    out.y -= 16;
  };
  out.text('SUMMARY', DETAILS_X + 10, LABEL_SIZE, { muted: true });
  out.y -= 18;
  row('Gross earnings', money(statement.grossCents));
  row('Income tax withheld', money(0));
  row('CPP contributions', money(0));
  row('EI premiums', money(0));
  out.rule(DETAILS_X + 10, RIGHT - 10, out.y + 10, true);
  out.y -= 2;
  row('Net paid', money(statement.grossCents));
  out.y -= 4;
  row(`Year-to-date gross (${statement.ytdYear})`, money(statement.ytdCents));
  out.page.drawRectangle({
    x: DETAILS_X,
    y: out.y + 6,
    width: RIGHT - DETAILS_X,
    height: top - out.y - 6,
    borderColor: RULE_COLOUR,
    borderWidth: 0.75,
  });
}

function describeStatement(doc: PDFDocument, issueDate: string): void {
  const issuedAt = new Date(`${issueDate}T00:00:00Z`);
  doc.setCreationDate(issuedAt);
  doc.setModificationDate(issuedAt);
  doc.setTitle(STATEMENT_TITLE);
  doc.setAuthor(ISSUER.legalName);
  doc.setProducer(ISSUER.legalName);
}

export async function renderEarningsStatements(
  statements: EarningsStatement[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  describeStatement(
    doc,
    statements.map((s) => s.issueDate).sort()[statements.length - 1],
  );
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont((await loadStampFonts()).text, {
    subset: true,
  });
  const logo = await doc.embedPng(await loadLetterheadLogo());
  for (const statement of statements) {
    const out = new StatementWriter(doc, font, logo);
    drawHeading(out, statement);
    drawLines(out, statement);
    drawSummary(out, statement);
    out.pages.forEach((page, index) =>
      drawFooter(
        page,
        font,
        `Issued electronically by ${ISSUER.legalName} Statement ${statement.number}.`,
        `Page ${index + 1} of ${out.pages.length}`,
      ),
    );
  }
  return doc.save({ useObjectStreams: true });
}

export async function combineEarningsStatements(
  issued: { issueDate: string; bytes: Uint8Array }[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  describeStatement(
    doc,
    issued.map((s) => s.issueDate).sort()[issued.length - 1],
  );
  for (const { bytes } of issued) {
    const source = await PDFDocument.load(bytes, { updateMetadata: false });
    const pages = await doc.copyPages(source, source.getPageIndices());
    pages.forEach((page) => doc.addPage(page));
  }
  return doc.save({ useObjectStreams: true });
}
