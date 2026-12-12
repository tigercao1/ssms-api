import { PDFDocument } from '@cantoo/pdf-lib';
import { pdftotext } from '../../test/helpers/pdf-render';
import {
  formatMoney,
  NO_DEDUCTIONS_NOTE,
  renderEarningsStatements,
  STATEMENT_SUBTITLE,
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
    hasOtherCurrency: false,
    grossCents: 0,
    lines: [],
    number: 'SSE-20261116-ABC123',
    issueDate: '2026-12-09',
    payeeName: 'Alice Wang',
    payeeEmail: 'alice@example.com',
    payeeRole: 'Snowboard instructor, CASI Level 2',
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

    for (const fragment of [
      'Serendipity Snow Inc.',
      '24 Mount St. Louis Road West, Coldwater, Ontario L0K 1E0',
      'Business Number 749052213',
      `${STATEMENT_TITLE} ${STATEMENT_SUBTITLE}`,
      'PAYEE STATEMENT DETAILS',
      'Alice Wang',
      'alice@example.com',
      'Role: Snowboard instructor, CASI Level 2',
      'SSE-20261116-ABC123',
      'Issue date December 9, 2026',
      'Pay period Nov 16, 2026 to Nov 29, 2026',
      'Payment date December 4, 2026',
      'Currency CAD',
      'DATE DESCRIPTION HOURS RATE AMOUNT',
      'Nov 21, 2026 Private 90 1.50 $40.00 $60.00',
      'Nov 22, 2026 Group day 6.00 $250.00/day $250.00',
      'Clinic bonus $1,234.00',
      NO_DEDUCTIONS_NOTE,
      'SUMMARY Gross earnings $1,544.00 Income tax withheld $0.00 CPP contributions $0.00 EI premiums $0.00 Net paid $1,544.00 Year-to-date gross (2026) $1,544.00',
      'Issued electronically by Serendipity Snow Inc. Statement SSE-20261116-ABC123. Page 1 of 1',
    ]) {
      expect(first).toContain(fragment);
    }
    expect(first).toMatch(/Total hours .*\b7\.50 SUMMARY/);

    for (const fragment of [
      'SSE-20261130-DEF456',
      'Pay period Nov 30, 2026 to Dec 13, 2026',
      'Payment date December 18, 2026',
      'Statement SSE-20261130-DEF456.',
      'Page 1 of 1',
    ]) {
      expect(second).toContain(fragment);
    }
    expect(second).toMatch(/Year-to-date gross \(2026\) .*\$1,604\.00/);

    for (const page of [first, second]) {
      expect(page).not.toMatch(/employ|full-time/i);
    }
  });

  it('wraps a role with several certifications one certification per line', async () => {
    const bytes = await renderEarningsStatements([
      statement({
        payeeRole:
          'Ski instructor, CSIA Level 3 Partial; Snowboard instructor, CASI Level 2; Ski instructor, CSIA Park Level 1',
      }),
    ]);
    const text = await pdftotext(bytes);
    expect(text).toContain('Role: Ski instructor, CSIA Level 3 Partial;');
    expect(text).toContain('Snowboard instructor, CASI Level 2;');
    expect(text).toContain('Ski instructor, CSIA Park Level 1');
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
    expect(pages).toHaveLength(3);
    pages.forEach((page, index) => {
      expect(page).toContain('DATE DESCRIPTION HOURS RATE AMOUNT');
      expect(page).toContain(
        `Issued electronically by Serendipity Snow Inc. Statement SSE-20261116-ABC123. Page ${index + 1} of 3`,
      );
    });
    expect(pages[2]).toContain('Total hours 90.00');
    expect(pages[2]).toContain('Net paid $3,600.00');
  });
});
