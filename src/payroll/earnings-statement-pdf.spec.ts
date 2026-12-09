import { PDFDocument } from '@cantoo/pdf-lib';
import { pdftotext } from '../../test/helpers/pdf-render';
import {
  formatMoney,
  NO_DEDUCTIONS_NOTE,
  renderEarningsStatements,
  STATEMENT_TITLE,
} from './earnings-statement-pdf';
import type { EarningsStatement, StatementLine } from './earnings-statements';

jest.setTimeout(30_000);

const lesson = (date: string, amountCents: number): StatementLine => ({
  date,
  description: 'Private 90',
  minutes: 90,
  rate: 40,
  rateUnit: 'hour',
  amountCents,
});

function statement(overrides: Partial<EarningsStatement>): EarningsStatement {
  return {
    id: 'period-1',
    startsOn: '2026-11-16',
    endsOn: '2026-11-29',
    paidOn: '2026-12-04',
    currency: 'CAD',
    grossCents: 0,
    lines: [],
    number: 'SSE-20261116-ABC123',
    issueDate: '2026-12-09',
    payeeName: 'Alice Wang',
    payeeEmail: 'alice@example.com',
    ytdYear: '2026',
    ytdCents: 0,
    ...overrides,
  };
}

const flat = (text: string) => text.replace(/\s+/g, ' ');

describe('formatMoney', () => {
  it('formats Canadian dollars with grouping and a leading minus', () => {
    expect(formatMoney(123456, 'CAD')).toBe('$1,234.56');
    expect(formatMoney(-1250, 'CAD')).toBe('-$12.50');
    expect(formatMoney(0, 'CAD')).toBe('$0.00');
  });
});

describe('renderEarningsStatements', () => {
  it('renders one statement per period, each on its own page, without stating employment', async () => {
    const bytes = await renderEarningsStatements([
      statement({
        lines: [
          lesson('2026-11-21', 6000),
          {
            date: '2026-11-22',
            description: 'Group day',
            minutes: 360,
            rate: 250,
            rateUnit: 'day',
            amountCents: 25000,
          },
          {
            date: null,
            description: 'Clinic bonus',
            minutes: null,
            rate: null,
            rateUnit: null,
            amountCents: 123400,
          },
        ],
        grossCents: 154400,
        ytdCents: 154400,
      }),
      statement({
        id: 'period-2',
        startsOn: '2026-11-30',
        endsOn: '2026-12-13',
        paidOn: '2026-12-18',
        number: 'SSE-20261130-DEF456',
        lines: [lesson('2026-12-05', 6000)],
        grossCents: 6000,
        ytdCents: 160400,
      }),
    ]);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    const [first, second] = (await pdftotext(bytes))
      .split('\f')
      .filter((page) => page.trim() !== '')
      .map(flat);

    expect(first).toContain('Serendipity Snow Inc.');
    expect(first).toContain(
      '3251 Ridgeleigh Heights, Mississauga, Ontario L5M 6S7',
    );
    expect(first).toContain(STATEMENT_TITLE);
    expect(first).toContain(
      'Payee Email Statement number Issue date Pay period Payment date Currency ' +
        'Alice Wang alice@example.com SSE-20261116-ABC123 December 9, 2026 ' +
        'November 16, 2026 to November 29, 2026 December 4, 2026 CAD',
    );
    expect(first).toMatch(/Date Description Hours Rate Amount/);
    expect(first).toMatch(/2026-11-21 Private 90 1\.50 \$40\.00\/h \$60\.00/);
    expect(first).toMatch(
      /2026-11-22 Group day 6\.00 \$250\.00\/day \$250\.00/,
    );
    expect(first).toContain('Clinic bonus $1,234.00');
    expect(first).toContain('Gross earnings this period $1,544.00');
    expect(first).toContain('Income tax / CPP / EI $0.00');
    expect(first).toContain(NO_DEDUCTIONS_NOTE);
    expect(first).toContain('Net paid this period $1,544.00');
    expect(first).toContain('Gross earnings year to date (2026) $1,544.00');
    expect(first).toContain(
      'Issued electronically by Serendipity Snow Inc. Statement SSE-20261116-ABC123.',
    );
    expect(first).toContain('Page 1 of 1');

    expect(second).toContain(
      'SSE-20261130-DEF456 December 9, 2026 November 30, 2026 to December 13, 2026 December 18, 2026',
    );
    expect(second).toContain('Gross earnings year to date (2026) $1,604.00');

    for (const page of [first, second]) {
      expect(page).not.toMatch(/employ|full-time/i);
    }
  });

  it('continues a long statement on numbered pages with the table header repeated', async () => {
    const lines = Array.from({ length: 60 }, (_, i) =>
      lesson(`2026-11-${String((i % 14) + 16).padStart(2, '0')}`, 6000),
    );
    const bytes = await renderEarningsStatements([
      statement({ lines, grossCents: 360000, ytdCents: 360000 }),
    ]);
    const pages = (await pdftotext(bytes))
      .split('\f')
      .filter((page) => page.trim() !== '')
      .map(flat);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('Page 1 of 2');
    expect(pages[1]).toContain('Page 2 of 2');
    expect(pages[1]).toMatch(/Date Description Hours Rate Amount/);
    expect(pages[1]).toContain(
      'Issued electronically by Serendipity Snow Inc. Statement SSE-20261116-ABC123.',
    );
    expect(pages[1]).toContain('Net paid this period $3,600.00');
  });
});
