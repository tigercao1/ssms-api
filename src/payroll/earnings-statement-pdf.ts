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

export const STATEMENT_TITLE = 'Statement of Earnings (Independent Contractor)';
export const NO_DEDUCTIONS_NOTE =
  'No source deductions are withheld. Payee is an independent contractor; amounts are reported on a T4A.';

const MUTED = rgb(0.35, 0.35, 0.35);
const RULE_COLOUR = rgb(0.6, 0.6, 0.6);
const TITLE_SIZE = 15;
const TEXT_SIZE = 10;
const TABLE_SIZE = 9;
const NOTE_SIZE = 8.5;
const ROW_GAP = 5;
const LABEL_WIDTH = 110;
const RIGHT = PAGE_SIZE[0] - PAGE_MARGIN;
const SUMMARY_HEIGHT = 150;

const COLUMNS = {
  date: PAGE_MARGIN,
  description: PAGE_MARGIN + 68,
  descriptionWidth: 225,
  hours: 400,
  rate: 470,
  amount: RIGHT,
};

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
  return line.rateUnit === 'day' ? `${money}/day` : `${money}/h`;
}

class StatementWriter {
  readonly pages: PDFPage[] = [];
  private page: PDFPage;
  private y: number;

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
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

  advance(height: number): void {
    if (!this.room(height)) {
      this.newPage();
    }
    this.y -= height;
  }

  gap(height: number): void {
    this.y -= height;
  }

  text(
    value: string,
    x: number,
    size: number,
    options: { right?: boolean; muted?: boolean } = {},
  ): void {
    this.page.drawText(value, {
      x: options.right ? x - this.font.widthOfTextAtSize(value, size) : x,
      y: this.y,
      size,
      font: this.font,
      color: options.muted ? MUTED : TEXT_COLOUR,
    });
  }

  rule(): void {
    this.page.drawLine({
      start: { x: PAGE_MARGIN, y: this.y },
      end: { x: RIGHT, y: this.y },
      thickness: 0.5,
      color: RULE_COLOUR,
    });
  }

  wrap(value: string, size: number, width: number): string[] {
    return wrap(value, this.font, size, width);
  }
}

function drawDetails(out: StatementWriter, statement: EarningsStatement): void {
  const rows: [string, string][] = [
    ['Payee', statement.payeeName],
    ['Email', statement.payeeEmail],
    ['Statement number', statement.number],
    ['Issue date', longDate(statement.issueDate)],
    [
      'Pay period',
      `${longDate(statement.startsOn)} to ${longDate(statement.endsOn)}`,
    ],
    ['Payment date', longDate(statement.paidOn)],
    ['Currency', statement.currency],
  ];
  for (const [label, value] of rows) {
    out.advance(TEXT_SIZE + ROW_GAP);
    out.text(label, PAGE_MARGIN, TEXT_SIZE, { muted: true });
    out.text(value, PAGE_MARGIN + LABEL_WIDTH, TEXT_SIZE);
  }
}

function drawTableHeader(out: StatementWriter): void {
  out.advance(TABLE_SIZE + ROW_GAP);
  out.text('Date', COLUMNS.date, TABLE_SIZE, { muted: true });
  out.text('Description', COLUMNS.description, TABLE_SIZE, { muted: true });
  out.text('Hours', COLUMNS.hours, TABLE_SIZE, { muted: true, right: true });
  out.text('Rate', COLUMNS.rate, TABLE_SIZE, { muted: true, right: true });
  out.text('Amount', COLUMNS.amount, TABLE_SIZE, { muted: true, right: true });
  out.gap(4);
  out.rule();
}

function drawLines(out: StatementWriter, statement: EarningsStatement): void {
  drawTableHeader(out);
  for (const line of statement.lines) {
    const description = out.wrap(
      line.description,
      TABLE_SIZE,
      COLUMNS.descriptionWidth,
    );
    const height = description.length * (TABLE_SIZE + 3) + ROW_GAP;
    if (!out.room(height)) {
      out.newPage();
      drawTableHeader(out);
    }
    out.advance(TABLE_SIZE + ROW_GAP);
    out.text(line.date ?? '', COLUMNS.date, TABLE_SIZE);
    out.text(
      line.minutes === null ? '' : (line.minutes / 60).toFixed(2),
      COLUMNS.hours,
      TABLE_SIZE,
      { right: true },
    );
    out.text(rateLabel(line, statement.currency), COLUMNS.rate, TABLE_SIZE, {
      right: true,
    });
    out.text(
      formatMoney(line.amountCents, statement.currency),
      COLUMNS.amount,
      TABLE_SIZE,
      { right: true },
    );
    description.forEach((row, index) => {
      if (index > 0) {
        out.advance(TABLE_SIZE + 3);
      }
      out.text(row, COLUMNS.description, TABLE_SIZE);
    });
  }
  out.gap(6);
  out.rule();
}

function drawSummary(out: StatementWriter, statement: EarningsStatement): void {
  if (!out.room(SUMMARY_HEIGHT)) {
    out.newPage();
  }
  const money = (cents: number) => formatMoney(cents, statement.currency);
  const row = (label: string, value: string) => {
    out.advance(TEXT_SIZE + ROW_GAP);
    out.text(label, PAGE_MARGIN, TEXT_SIZE);
    out.text(value, RIGHT, TEXT_SIZE, { right: true });
  };
  out.gap(8);
  row('Gross earnings this period', money(statement.grossCents));
  out.gap(6);
  out.advance(TEXT_SIZE + ROW_GAP);
  out.text('Deductions', PAGE_MARGIN, TEXT_SIZE, { muted: true });
  row('Income tax / CPP / EI', money(0));
  for (const note of out.wrap(
    NO_DEDUCTIONS_NOTE,
    NOTE_SIZE,
    RIGHT - PAGE_MARGIN,
  )) {
    out.advance(NOTE_SIZE + 3);
    out.text(note, PAGE_MARGIN, NOTE_SIZE, { muted: true });
  }
  out.gap(8);
  row('Net paid this period', money(statement.grossCents));
  out.gap(6);
  out.rule();
  out.gap(6);
  row(
    `Gross earnings year to date (${statement.ytdYear})`,
    money(statement.ytdCents),
  );
}

export async function renderEarningsStatements(
  statements: EarningsStatement[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle('Statement of Earnings');
  doc.setAuthor(ISSUER.legalName);
  doc.setProducer(ISSUER.legalName);
  const font = await doc.embedFont((await loadStampFonts()).text, {
    subset: true,
  });
  const logo = await doc.embedPng(await loadLetterheadLogo());
  for (const statement of statements) {
    const out = new StatementWriter(doc, font, logo);
    out.advance(TITLE_SIZE);
    out.text(STATEMENT_TITLE, PAGE_MARGIN, TITLE_SIZE);
    out.gap(10);
    drawDetails(out, statement);
    out.gap(16);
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
