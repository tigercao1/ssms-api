import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  ADMIN_AUTH as admin,
  ADMIN_ID,
  INSTRUCTOR_AUTH,
  startAdminApp,
} from '../../test/helpers/admin-http';
import {
  ADA_ID,
  BO_ID,
  GROUP_60,
  InMemoryPayrollRepository,
  PRIVATE_90,
} from '../../test/helpers/payroll-fakes';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import { AuditService } from '../audit/audit.service';
import { PayrollController } from './payroll.controller';
import { PayrollRepository } from './payroll.repository';
import {
  ADJUSTMENT_NOT_FOUND,
  ANCHOR_HAS_ADJUSTMENTS,
  INSTRUCTOR_NOT_FOUND,
  PAYROLL_CLOCK,
  PERIOD_FINALIZED,
  PERIOD_NEEDS_RATE,
  PERIOD_NOT_FINALIZED,
  PERIOD_NOT_FOUND,
  PAID_BEFORE_PERIOD_END,
  PayrollService,
  SETTINGS_LOCKED,
  type PayrollAdjustment,
  type PayrollPeriod,
  type PayrollPeriodDetail,
} from './payroll.service';

const UNKNOWN_ID = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

async function build(now = '2026-01-07T17:00:00Z') {
  const repo = new InMemoryPayrollRepository();
  const audit = recordingAudit();
  const app = await startAdminApp(
    Test.createTestingModule({
      controllers: [PayrollController],
      providers: [
        PayrollService,
        { provide: PayrollRepository, useValue: repo },
        { provide: AuditService, useValue: audit },
        { provide: PAYROLL_CLOCK, useValue: () => new Date(now) },
      ],
    }),
  );
  return { app, repo, audit };
}

describe('payroll admin HTTP', () => {
  let ctx: Awaited<ReturnType<typeof build>>;
  const http = () => request(ctx.app.getHttpServer());
  const get = (path: string) => http().get(path).set('Authorization', admin);
  const post = (path: string, body: object = {}) =>
    http().post(path).set('Authorization', admin).send(body);

  const periodsAround = async (around?: string) =>
    (
      await get(
        `/admin/payroll/periods${around ? `?around=${around}` : ''}`,
      ).expect(200)
    ).body as PayrollPeriod[];

  const periodFor = async (date: string) => {
    const periods = await periodsAround(date);
    const period = periods.find((p) => p.startsOn <= date && date <= p.endsOn);
    if (!period) throw new Error(`no period for ${date}`);
    return period;
  };

  const detailFor = async (date: string) => {
    const period = await periodFor(date);
    return (await get(`/admin/payroll/periods/${period.id}`).expect(200))
      .body as PayrollPeriodDetail;
  };

  afterEach(async () => {
    await ctx.app.close();
  });

  describe('auth', () => {
    beforeEach(async () => {
      ctx = await build();
    });

    const id = UNKNOWN_ID;
    const routes: [string, (r: ReturnType<typeof http>) => request.Test][] = [
      ['GET settings', (r) => r.get('/admin/payroll/settings')],
      [
        'PUT settings',
        (r) =>
          r.put('/admin/payroll/settings').send({ anchorDate: '2025-12-15' }),
      ],
      ['GET periods', (r) => r.get('/admin/payroll/periods')],
      ['GET period', (r) => r.get(`/admin/payroll/periods/${id}`)],
      [
        'PATCH period',
        (r) =>
          r
            .patch(`/admin/payroll/periods/${id}`)
            .send({ paidOn: '2026-01-16' }),
      ],
      ['GET export', (r) => r.get(`/admin/payroll/periods/${id}/export.csv`)],
      [
        'POST adjustment',
        (r) => r.post(`/admin/payroll/periods/${id}/adjustments`).send({}),
      ],
      [
        'DELETE adjustment',
        (r) => r.delete(`/admin/payroll/periods/${id}/adjustments/${id}`),
      ],
      ['POST finalize', (r) => r.post(`/admin/payroll/periods/${id}/finalize`)],
      ['POST reopen', (r) => r.post(`/admin/payroll/periods/${id}/reopen`)],
    ];

    it.each(routes)('%s → 401 without a token', async (_name, send) => {
      await send(http()).expect(401);
    });

    it.each(routes)('%s → 403 for a non-admin', async (_name, send) => {
      await send(http()).set('Authorization', INSTRUCTOR_AUTH).expect(403);
    });
  });

  describe('periods', () => {
    beforeEach(async () => {
      ctx = await build();
    });

    it('lists 14-day periods from the anchor and marks today’s period current', async () => {
      const periods = await periodsAround();
      expect(
        periods.map((p) => [p.startsOn, p.endsOn, p.status, p.isCurrent]),
      ).toEqual([
        ['2025-12-01', '2025-12-14', 'open', false],
        ['2025-12-15', '2025-12-28', 'open', false],
        ['2025-12-29', '2026-01-11', 'open', true],
        ['2026-01-12', '2026-01-25', 'open', false],
        ['2026-01-26', '2026-02-08', 'open', false],
      ]);
    });

    it('creates the period rows once and reuses them', async () => {
      const first = await periodsAround('2026-03-01');
      const again = await periodsAround('2026-03-01');
      expect(again.map((p) => p.id)).toEqual(first.map((p) => p.id));
      expect(ctx.repo.periods).toHaveLength(5);
      expect(first[2]).toMatchObject({
        startsOn: '2026-02-23',
        endsOn: '2026-03-08',
      });
    });

    it('rejects a malformed date and an unknown period', async () => {
      await get('/admin/payroll/periods?around=2026-02-30').expect(400);
      await get('/admin/payroll/periods/not-a-uuid').expect(400);
      const res = await get(`/admin/payroll/periods/${UNKNOWN_ID}`).expect(404);
      expect(res.body).toMatchObject({ message: PERIOD_NOT_FOUND });
    });
  });

  describe('settings', () => {
    beforeEach(async () => {
      ctx = await build();
    });

    it('defaults the anchor to 2025-12-15 and moves it with an audit row', async () => {
      await expect(
        get('/admin/payroll/settings').then((r) => r.body as object),
      ).resolves.toEqual({
        anchorDate: '2025-12-15',
        periodDays: 14,
        locked: false,
      });
      const res = await http()
        .put('/admin/payroll/settings')
        .set('Authorization', admin)
        .send({ anchorDate: '2025-12-22' })
        .expect(200);
      expect(res.body).toMatchObject({ anchorDate: '2025-12-22' });
      expect((await periodsAround('2026-01-07'))[2]).toMatchObject({
        startsOn: '2026-01-05',
        endsOn: '2026-01-18',
      });
      expect(ctx.audit.entries).toEqual([
        expect.objectContaining({
          action: 'payroll.settings_update',
          targetType: 'payroll_settings',
          metadata: {
            before: { anchorDate: '2025-12-15' },
            after: { anchorDate: '2025-12-22' },
          },
        }),
      ]);
    });

    it('is refused once a period is finalized', async () => {
      const period = await periodFor('2026-01-07');
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      expect(
        (await get('/admin/payroll/settings').expect(200)).body,
      ).toMatchObject({ locked: true });
      const res = await http()
        .put('/admin/payroll/settings')
        .set('Authorization', admin)
        .send({ anchorDate: '2025-12-22' })
        .expect(409);
      expect(res.body).toMatchObject({ message: SETTINGS_LOCKED });
    });

    it('is refused while an adjustment sits in a period the new anchor would drop', async () => {
      const period = await periodFor('2026-01-07');
      await post(`/admin/payroll/periods/${period.id}/adjustments`, {
        instructorId: ADA_ID,
        description: 'Bonus',
        amount: 10,
      }).expect(201);
      const res = await http()
        .put('/admin/payroll/settings')
        .set('Authorization', admin)
        .send({ anchorDate: '2025-12-22' })
        .expect(409);
      expect(res.body).toMatchObject({ message: ANCHOR_HAS_ADJUSTMENTS });
      await http()
        .put('/admin/payroll/settings')
        .set('Authorization', admin)
        .send({ anchorDate: '2025-11-17' })
        .expect(200);
    });

    it('validates the anchor date', async () => {
      await http()
        .put('/admin/payroll/settings')
        .set('Authorization', admin)
        .send({ anchorDate: '15/12/2025' })
        .expect(400);
    });
  });

  describe('pay rule and money', () => {
    beforeEach(async () => {
      ctx = await build();
      ctx.repo.addRate({ hourlyRate: 37.33, from: '2025-01-01' });
    });

    it('pays completed, no-show and scheduled lessons and skips cancelled ones', async () => {
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      ctx.repo.addClass({
        startsAt: '2026-01-03T15:00:00Z',
        status: 'no_show',
      });
      ctx.repo.addClass({
        startsAt: '2026-01-10T15:00:00Z',
        status: 'scheduled',
      });
      ctx.repo.addClass({
        startsAt: '2026-01-04T15:00:00Z',
        status: 'cancelled',
      });
      const detail = await detailFor('2026-01-07');
      expect(detail.lines.map((l) => [l.classStatus, l.amount])).toEqual([
        ['completed', 56],
        ['no_show', 56],
        ['scheduled', 56],
      ]);
      expect(detail.instructors).toEqual([
        expect.objectContaining({
          instructorId: ADA_ID,
          instructorName: 'Ada Lin',
          instructorNameZh: '林艾达',
          email: 'ada@example.com',
          lessons: 3,
          minutes: 270,
          lessonAmount: 168,
          total: 168,
          needsRate: 0,
        }),
      ]);
      expect(detail.lines.every((l) => !l.flags.includes('unconfirmed'))).toBe(
        true,
      );
    });

    it('pays a daily rate once per lesson whatever its length', async () => {
      ctx.repo.addRate({
        lessonTypeId: GROUP_60,
        hourlyRate: 400,
        rateUnit: 'day',
        from: '2025-01-01',
      });
      for (const [day, minutes] of [
        ['02', 30],
        ['03', 90],
        ['04', 480],
      ] as const) {
        ctx.repo.addClass({
          startsAt: `2026-01-${day}T15:00:00Z`,
          lessonTypeId: GROUP_60,
          minutes,
        });
      }
      const detail = await detailFor('2026-01-07');
      expect(
        detail.lines.map((l) => [
          l.minutes,
          l.hourlyRate,
          l.rateUnit,
          l.amount,
        ]),
      ).toEqual([
        [30, 400, 'day', 400],
        [90, 400, 'day', 400],
        [480, 400, 'day', 400],
      ]);
      expect(detail.instructors[0]).toMatchObject({
        lessons: 3,
        minutes: 600,
        total: 1200,
      });
    });

    it('prices a 90-minute lesson as rate × 1.5 rounded to cents', async () => {
      ctx.repo.addClass({
        startsAt: '2026-01-02T15:00:00Z',
        customers: [
          ['Kai', 'Wong'],
          ['米', null],
        ],
      });
      const [line] = (await detailFor('2026-01-07')).lines;
      expect(line).toMatchObject({
        minutes: 90,
        hourlyRate: 37.33,
        rateUnit: 'hour',
        amount: 56,
        currency: 'CAD',
        flags: [],
        date: '2026-01-02',
        time: '10:00',
        description: 'Private 90',
        lessonTypeNameZh: '私教90分钟',
        customerNames: ['Kai Wong', '米'],
      });
    });

    it('applies a rate change on its effective date inside the period', async () => {
      ctx.repo.rates = [];
      ctx.repo.addRate({
        hourlyRate: 40,
        from: '2025-01-01',
        to: '2026-01-04',
      });
      ctx.repo.addRate({ hourlyRate: 45.5, from: '2026-01-05' });
      ctx.repo.addClass({ startsAt: '2026-01-05T04:30:00Z', minutes: 60 });
      ctx.repo.addClass({ startsAt: '2026-01-05T05:30:00Z', minutes: 60 });
      const detail = await detailFor('2026-01-07');
      expect(detail.lines.map((l) => [l.date, l.hourlyRate, l.amount])).toEqual(
        [
          ['2026-01-04', 40, 40],
          ['2026-01-05', 45.5, 45.5],
        ],
      );
      expect(detail.totals).toEqual([
        { currency: 'CAD', lessons: 2, minutes: 120, amount: 85.5 },
      ]);
    });

    it('prefers the instructor override over the default rate', async () => {
      ctx.repo.addRate({
        instructorId: BO_ID,
        hourlyRate: 50,
        from: '2025-06-01',
      });
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      ctx.repo.addClass({
        instructorId: BO_ID,
        startsAt: '2026-01-02T18:00:00Z',
      });
      const detail = await detailFor('2026-01-07');
      expect(
        detail.instructors.map((t) => [t.instructorName, t.total]),
      ).toEqual([
        ['Ada Lin', 56],
        ['Bo Chen', 75],
      ]);
    });

    it('flags lessons without a lesson type or rate as needs rate with amount 0', async () => {
      ctx.repo.addClass({
        startsAt: '2026-01-02T15:00:00Z',
        lessonTypeId: null,
      });
      ctx.repo.addClass({
        startsAt: '2026-01-03T15:00:00Z',
        lessonTypeId: GROUP_60,
        minutes: 60,
      });
      ctx.repo.addClass({ startsAt: '2026-01-04T15:00:00Z' });
      const detail = await detailFor('2026-01-07');
      expect(detail.lines.map((l) => [l.amount, l.flags])).toEqual([
        [0, ['needs_rate']],
        [0, ['needs_rate']],
        [56, []],
      ]);
      expect(detail.needsRateCount).toBe(2);
      expect(detail.instructors[0]).toMatchObject({ total: 56, needsRate: 2 });
    });

    it('sums many odd-cent lessons without drifting', async () => {
      ctx.repo.rates = [];
      ctx.repo.addRate({ hourlyRate: 33.33, from: '2025-01-01' });
      for (let day = 0; day < 10; day++) {
        ctx.repo.addClass({
          startsAt: `2026-01-0${(day % 9) + 1}T1${day}:00:00Z`,
          minutes: 50,
        });
      }
      const detail = await detailFor('2026-01-07');
      expect(detail.lines).toHaveLength(10);
      expect(detail.lines.every((l) => l.amount === 27.78)).toBe(true);
      expect(detail.instructors[0].total).toBe(277.8);
    });

    it('uses Toronto dates for period edges across both DST changes', async () => {
      ctx.repo.addClass({ startsAt: '2026-03-09T03:00:00Z', minutes: 60 });
      ctx.repo.addClass({ startsAt: '2026-03-09T04:00:00Z', minutes: 60 });
      ctx.repo.addClass({ startsAt: '2026-11-02T04:30:00Z', minutes: 60 });
      ctx.repo.addClass({ startsAt: '2026-11-02T05:00:00Z', minutes: 60 });
      ctx.repo.addClass({ startsAt: '2026-11-01T05:30:00Z', minutes: 60 });
      const spring = await detailFor('2026-03-08');
      expect(spring.period).toMatchObject({
        startsOn: '2026-02-23',
        endsOn: '2026-03-08',
      });
      expect(spring.lines.map((l) => [l.date, l.time])).toEqual([
        ['2026-03-08', '23:00'],
      ]);
      const fall = await detailFor('2026-11-01');
      expect(fall.period).toMatchObject({
        startsOn: '2026-10-19',
        endsOn: '2026-11-01',
      });
      expect(fall.lines.map((l) => [l.date, l.time, l.minutes])).toEqual([
        ['2026-11-01', '01:30', 60],
        ['2026-11-01', '23:30', 60],
      ]);
      const next = await detailFor('2026-11-02');
      expect(next.lines.map((l) => [l.date, l.time])).toEqual([
        ['2026-11-02', '00:00'],
      ]);
    });
  });

  describe('adjustments', () => {
    let period: PayrollPeriod;
    beforeEach(async () => {
      ctx = await build();
      ctx.repo.addRate({ hourlyRate: 40, from: '2025-01-01' });
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      period = await periodFor('2026-01-07');
    });

    const add = (body: object) =>
      post(`/admin/payroll/periods/${period.id}/adjustments`, body);

    it('adds negative and positive adjustments into the totals and audits them', async () => {
      const bonus = (
        await add({
          instructorId: BO_ID,
          description: ' Training day ',
          amount: 80,
        }).expect(201)
      ).body as PayrollAdjustment;
      expect(bonus).toMatchObject({
        instructorId: BO_ID,
        description: 'Training day',
        amount: 80,
        currency: 'CAD',
      });
      await add({
        instructorId: ADA_ID,
        description: 'Advance',
        amount: -12.5,
      }).expect(201);
      const detail = (
        await get(`/admin/payroll/periods/${period.id}`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(
        detail.instructors.map((t) => [
          t.instructorName,
          t.lessonAmount,
          t.adjustmentAmount,
          t.total,
        ]),
      ).toEqual([
        ['Ada Lin', 60, -12.5, 47.5],
        ['Bo Chen', 0, 80, 80],
      ]);
      expect(detail.adjustments).toHaveLength(2);
      expect(ctx.audit.entries.map((e) => [e.action, e.targetId])).toEqual([
        ['payroll.adjustment_create', period.id],
        ['payroll.adjustment_create', period.id],
      ]);
    });

    it('deletes an adjustment and audits it', async () => {
      const created = (
        await add({ instructorId: ADA_ID, description: 'x', amount: 5 }).expect(
          201,
        )
      ).body as PayrollAdjustment;
      await http()
        .delete(`/admin/payroll/periods/${period.id}/adjustments/${created.id}`)
        .set('Authorization', admin)
        .expect(204);
      const missing = await http()
        .delete(`/admin/payroll/periods/${period.id}/adjustments/${created.id}`)
        .set('Authorization', admin)
        .expect(404);
      expect(missing.body).toMatchObject({ message: ADJUSTMENT_NOT_FOUND });
      expect(ctx.audit.entries.map((e) => e.action)).toEqual([
        'payroll.adjustment_create',
        'payroll.adjustment_delete',
      ]);
    });

    it('validates the body and the instructor', async () => {
      await add({ instructorId: ADA_ID, description: 'x', amount: 0 }).expect(
        400,
      );
      await add({ instructorId: ADA_ID, description: '  ', amount: 1 }).expect(
        400,
      );
      await add({
        instructorId: ADA_ID,
        description: 'x',
        amount: 1.005,
      }).expect(400);
      const res = await add({
        instructorId: UNKNOWN_ID,
        description: 'x',
        amount: 1,
      }).expect(400);
      expect(res.body).toMatchObject({ message: INSTRUCTOR_NOT_FOUND });
    });

    it('is refused on a finalized period', async () => {
      const created = (
        await add({ instructorId: ADA_ID, description: 'x', amount: 5 }).expect(
          201,
        )
      ).body as PayrollAdjustment;
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      const res = await add({
        instructorId: ADA_ID,
        description: 'late',
        amount: 5,
      }).expect(409);
      expect(res.body).toMatchObject({ message: PERIOD_FINALIZED });
      await http()
        .delete(`/admin/payroll/periods/${period.id}/adjustments/${created.id}`)
        .set('Authorization', admin)
        .expect(409);
    });
  });

  describe('finalize and reopen', () => {
    let period: PayrollPeriod;
    beforeEach(async () => {
      ctx = await build();
      ctx.repo.addRate({ hourlyRate: 40, from: '2025-01-01' });
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      period = await periodFor('2026-01-07');
    });

    it('freezes the lines so later rate and class edits do not move a finalized period', async () => {
      const res = await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      const frozen = res.body as PayrollPeriodDetail;
      expect(frozen.period).toMatchObject({ status: 'finalized' });
      expect(frozen.lines).toEqual([
        expect.objectContaining({ amount: 60, hourlyRate: 40, minutes: 90 }),
      ]);
      ctx.repo.rates[0].hourly_rate = 99;
      ctx.repo.classes[0].status = 'cancelled';
      ctx.repo.addClass({ startsAt: '2026-01-03T15:00:00Z' });
      const after = (
        await get(`/admin/payroll/periods/${period.id}`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(after.lines.map((l) => [l.amount, l.date, l.time])).toEqual([
        [60, '2026-01-02', '10:00'],
      ]);
      expect(after.instructors[0]).toMatchObject({
        instructorName: 'Ada Lin',
        total: 60,
      });
      expect(after.lines[0].lessonTypeNameZh).toBe('私教90分钟');
      expect(ctx.audit.entries).toEqual([
        expect.objectContaining({
          action: 'payroll.finalize',
          targetType: 'payroll_period',
          targetId: period.id,
          actor: expect.objectContaining({ userId: ADMIN_ID }) as unknown,
          metadata: expect.objectContaining({
            lines: 1,
            needsRateCount: 0,
          }) as unknown,
        }),
      ]);
    });

    it('stores the rate unit with each line and keeps it after the rate changes', async () => {
      ctx.repo.addRate({
        lessonTypeId: GROUP_60,
        hourlyRate: 400,
        rateUnit: 'day',
        from: '2025-01-01',
      });
      ctx.repo.addClass({
        startsAt: '2026-01-03T15:00:00Z',
        lessonTypeId: GROUP_60,
        minutes: 300,
      });
      const frozen = (
        await post(`/admin/payroll/periods/${period.id}/finalize`, {
          paidOn: period.endsOn,
        }).expect(200)
      ).body as PayrollPeriodDetail;
      expect(
        frozen.lines.map((l) => [
          l.hourlyRate,
          l.rateUnit,
          l.minutes,
          l.amount,
        ]),
      ).toEqual([
        [40, 'hour', 90, 60],
        [400, 'day', 300, 400],
      ]);
      expect(
        ctx.repo.lineRows
          .filter((l) => l.kind === 'class')
          .map((l) => [l.rate_unit, l.amount]),
      ).toEqual([
        ['hour', '60.00'],
        ['day', '400.00'],
      ]);
      ctx.repo.rates[1].rate_unit = 'hour';
      const after = (
        await get(`/admin/payroll/periods/${period.id}`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(after.lines[1]).toMatchObject({ rateUnit: 'day', amount: 400 });
      expect(after.instructors[0]).toMatchObject({ total: 460 });
    });

    it('does not pay a class again after it moves out of a finalized period', async () => {
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      ctx.repo.classes[0].starts_at = '2026-01-13T15:00:00.000Z';
      ctx.repo.classes[0].ends_at = '2026-01-13T16:30:00.000Z';
      ctx.repo.addClass({ startsAt: '2026-01-14T15:00:00Z' });
      const next = await detailFor('2026-01-13');
      expect(next.lines.map((l) => [l.date, l.amount, l.flags])).toEqual([
        ['2026-01-13', 0, ['already_paid']],
        ['2026-01-14', 60, []],
      ]);
      expect(next.instructors[0]).toMatchObject({
        lessons: 1,
        minutes: 90,
        total: 60,
      });
      expect(next.needsRateCount).toBe(0);
    });

    it('recomputes live again after reopen and audits the reopen', async () => {
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      ctx.repo.rates[0].hourly_rate = 50;
      const reopened = (
        await post(`/admin/payroll/periods/${period.id}/reopen`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(reopened.period.status).toBe('open');
      expect(reopened.lines[0].amount).toBe(75);
      expect(ctx.audit.entries.map((e) => e.action)).toEqual([
        'payroll.finalize',
        'payroll.reopen',
      ]);
    });

    it('refuses while lines need a rate unless zero rates are accepted', async () => {
      ctx.repo.addClass({
        startsAt: '2026-01-03T15:00:00Z',
        lessonTypeId: null,
      });
      const refused = await post(
        `/admin/payroll/periods/${period.id}/finalize`,
        {
          paidOn: period.endsOn,
        },
      ).expect(409);
      expect(refused.body).toMatchObject({
        message: PERIOD_NEEDS_RATE,
        needsRateCount: 1,
      });
      expect(ctx.audit.entries).toEqual([]);
      const accepted = (
        await post(`/admin/payroll/periods/${period.id}/finalize`, {
          paidOn: period.endsOn,
          acceptZeroRate: true,
        }).expect(200)
      ).body as PayrollPeriodDetail;
      expect(accepted.lines.map((l) => [l.amount, l.flags])).toEqual([
        [60, []],
        [0, ['needs_rate']],
      ]);
      expect(ctx.audit.entries[0].metadata).toMatchObject({
        acceptZeroRate: true,
        needsRateCount: 1,
      });
    });

    it('refuses to default the payment date to today before the period ends', async () => {
      const early = await post(
        `/admin/payroll/periods/${period.id}/finalize`,
      ).expect(400);
      expect(early.body).toMatchObject({ message: PAID_BEFORE_PERIOD_END });
      expect(ctx.repo.periods.find((p) => p.id === period.id)?.status).toBe(
        'open',
      );
      expect(ctx.audit.entries).toEqual([]);
    });

    it('defaults the payment date to today in Toronto once the period has ended and clears it on reopen', async () => {
      await ctx.app.close();
      ctx = await build('2026-01-12T04:30:00Z');
      ctx.repo.addRate({ hourlyRate: 40, from: '2025-01-01' });
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      period = await periodFor('2026-01-07');
      const frozen = (
        await post(`/admin/payroll/periods/${period.id}/finalize`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(frozen.period.paidOn).toBe('2026-01-11');
      expect(ctx.audit.entries[0].metadata).toMatchObject({
        paidOn: '2026-01-11',
      });
      const reopened = (
        await post(`/admin/payroll/periods/${period.id}/reopen`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(reopened.period.paidOn).toBeNull();
      expect(ctx.audit.entries[1].metadata).toMatchObject({
        paidOn: '2026-01-11',
      });
    });

    it('takes a payment date on finalize, not before the period ends', async () => {
      const early = await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: '2026-01-10',
      }).expect(400);
      expect(early.body).toMatchObject({ message: PAID_BEFORE_PERIOD_END });
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: '2026-02-30',
      }).expect(400);
      expect(ctx.repo.periods.find((p) => p.id === period.id)?.status).toBe(
        'open',
      );
      const frozen = (
        await post(`/admin/payroll/periods/${period.id}/finalize`, {
          paidOn: '2026-01-11',
        }).expect(200)
      ).body as PayrollPeriodDetail;
      expect(frozen.period.paidOn).toBe('2026-01-11');
    });

    it('edits the payment date of a finalized period and audits it', async () => {
      const patch = (body: object) =>
        http()
          .patch(`/admin/payroll/periods/${period.id}`)
          .set('Authorization', admin)
          .send(body);
      const refused = await patch({ paidOn: '2026-01-16' }).expect(409);
      expect(refused.body).toMatchObject({ message: PERIOD_NOT_FINALIZED });
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      await patch({ paidOn: '2026-01-10' }).expect(400);
      await patch({ paidOn: '16/01/2026' }).expect(400);
      await patch({}).expect(400);
      const updated = (await patch({ paidOn: '2026-01-16' }).expect(200))
        .body as PayrollPeriodDetail;
      expect(updated.period).toMatchObject({
        status: 'finalized',
        paidOn: '2026-01-16',
      });
      expect(updated.lines).toEqual([expect.objectContaining({ amount: 60 })]);
      expect(ctx.audit.entries.at(-1)).toMatchObject({
        action: 'payroll.paid_on_update',
        targetType: 'payroll_period',
        targetId: period.id,
        metadata: {
          before: { paidOn: '2026-01-11' },
          after: { paidOn: '2026-01-16' },
        },
      });
      await http()
        .patch(`/admin/payroll/periods/${UNKNOWN_ID}`)
        .set('Authorization', admin)
        .send({ paidOn: '2026-01-16' })
        .expect(404);
    });

    it('refuses to finalize twice, reopen an open period or touch an unknown one', async () => {
      await post(`/admin/payroll/periods/${period.id}/reopen`).expect(409, {
        statusCode: 409,
        message: PERIOD_NOT_FINALIZED,
        error: 'Conflict',
      });
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(200);
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
      }).expect(409);
      await post(`/admin/payroll/periods/${UNKNOWN_ID}/finalize`).expect(404);
      await post(`/admin/payroll/periods/${UNKNOWN_ID}/reopen`).expect(404);
      await post(`/admin/payroll/periods/${period.id}/finalize`, {
        acceptZeroRate: 'yes',
      }).expect(400);
    });
  });

  describe('late lessons and late cancels', () => {
    let previous: PayrollPeriod;
    let current: PayrollPeriod;
    let next: PayrollPeriod;
    let later: PayrollPeriod;
    const detailOf = async (period: PayrollPeriod) =>
      (await get(`/admin/payroll/periods/${period.id}`).expect(200))
        .body as PayrollPeriodDetail;
    const finalize = (period: PayrollPeriod, body: object = {}) =>
      post(`/admin/payroll/periods/${period.id}/finalize`, {
        paidOn: period.endsOn,
        ...body,
      }).expect(200);
    const netPaid = (classId: string) =>
      ctx.repo.lineRows
        .filter((l) => l.class_id === classId)
        .reduce((sum, l) => sum + Math.round(Number(l.amount) * 100), 0) / 100;
    const summary = (detail: PayrollPeriodDetail) =>
      detail.lines.map((l) => [l.date, l.amount, l.classStatus, l.flags]);

    beforeEach(async () => {
      ctx = await build();
      ctx.repo.addRate({ hourlyRate: 40, from: '2025-01-01' });
      [, previous, current, next, later] = await periodsAround();
    });

    it('pays a lesson booked after its period was finalized in the current period with its real date', async () => {
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      await finalize(previous);
      const booked = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      const live = await detailOf(current);
      expect(
        live.lines.map((l) => [l.classId, l.date, l.amount, l.flags]),
      ).toEqual([
        [booked.id, '2025-12-20', 60, ['late']],
        [ctx.repo.classes[0].id, '2026-01-02', 60, []],
      ]);
      expect(live.instructors).toEqual([
        expect.objectContaining({
          instructorName: 'Ada Lin',
          lessons: 2,
          minutes: 180,
          total: 120,
        }),
      ]);
      expect(live.totals).toEqual([
        { currency: 'CAD', lessons: 2, minutes: 180, amount: 120 },
      ]);
      expect((await detailOf(previous)).lines).toEqual([]);
      expect((await detailOf(next)).lines).toEqual([]);
    });

    it('reverses what was paid for a lesson cancelled after its period was finalized', async () => {
      const cancelled = ctx.repo.addClass({
        startsAt: '2025-12-20T15:00:00Z',
      });
      await finalize(previous);
      ctx.repo.rates[0].hourly_rate = 50;
      cancelled.status = 'cancelled';
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      const live = await detailOf(current);
      expect(live.lines).toEqual([
        expect.objectContaining({
          classId: cancelled.id,
          date: '2025-12-20',
          classStatus: 'cancelled',
          hourlyRate: 40,
          minutes: 90,
          amount: -60,
          flags: ['late_cancel'],
          instructorName: 'Ada Lin',
          lessonTypeNameZh: '私教90分钟',
        }),
        expect.objectContaining({ date: '2026-01-02', amount: 75, flags: [] }),
      ]);
      expect(live.instructors[0]).toMatchObject({
        lessons: 0,
        minutes: 0,
        lessonAmount: 15,
        total: 15,
      });
      expect(live.totals).toEqual([
        { currency: 'CAD', lessons: 0, minutes: 0, amount: 15 },
      ]);
      expect((await detailOf(previous)).lines.map((l) => l.amount)).toEqual([
        60,
      ]);
    });

    it('takes a late cancel back from the instructor who was paid', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.instructor_id = BO_ID;
      cls.instructor = ctx.repo.instructorNames.get(BO_ID) ?? null;
      cls.status = 'cancelled';
      const live = await detailOf(current);
      expect(
        live.lines.map((l) => [l.instructorId, l.instructorName, l.amount]),
      ).toEqual([[ADA_ID, 'Ada Lin', -60]]);
      expect(live.instructors.map((i) => [i.instructorName, i.total])).toEqual([
        ['Ada Lin', -60],
      ]);
    });

    it('drops the reversal when the lesson is restored before the current period is finalized', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.status = 'cancelled';
      expect((await detailOf(current)).lines).toHaveLength(1);
      cls.status = 'completed';
      expect((await detailOf(current)).lines).toEqual([]);
    });

    it('does not repeat a finalized late line in the next period', async () => {
      const cancelled = ctx.repo.addClass({
        instructorId: BO_ID,
        startsAt: '2025-12-21T15:00:00Z',
      });
      await finalize(previous);
      const booked = ctx.repo.addClass({ startsAt: '2025-12-22T15:00:00Z' });
      cancelled.status = 'cancelled';
      const frozen = (await finalize(current)).body as PayrollPeriodDetail;
      expect(summary(frozen)).toEqual([
        ['2025-12-21', -60, 'cancelled', ['late_cancel']],
        ['2025-12-22', 60, 'completed', ['late']],
      ]);
      expect(
        frozen.instructors.map((i) => [i.instructorName, i.total]),
      ).toEqual([
        ['Ada Lin', 60],
        ['Bo Chen', -60],
      ]);
      const nextDetail = await detailOf(next);
      expect(nextDetail.lines).toEqual([]);
      expect(nextDetail.totals).toEqual([]);
      expect(netPaid(booked.id)).toBe(60);
      expect(netPaid(cancelled.id)).toBe(0);
    });

    it('keeps the net right when a lesson is cancelled, restored and cancelled again across finalizes', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      expect(netPaid(cls.id)).toBe(60);

      cls.status = 'cancelled';
      await finalize(current);
      expect(netPaid(cls.id)).toBe(0);
      expect((await detailOf(next)).lines).toEqual([]);

      cls.status = 'completed';
      ctx.repo.rates[0].hourly_rate = 50;
      expect(summary(await detailOf(next))).toEqual([
        ['2025-12-20', 60, 'completed', ['late']],
      ]);
      await finalize(next);
      expect(netPaid(cls.id)).toBe(60);
      expect((await detailOf(later)).lines).toEqual([]);

      cls.status = 'cancelled';
      expect(summary(await detailOf(later))).toEqual([
        ['2025-12-20', -60, 'cancelled', ['late_cancel']],
      ]);
      await finalize(later);
      expect(netPaid(cls.id)).toBe(0);

      const reopened = (
        await post(`/admin/payroll/periods/${later.id}/reopen`).expect(200)
      ).body as PayrollPeriodDetail;
      expect(summary(reopened)).toEqual([
        ['2025-12-20', -60, 'cancelled', ['late_cancel']],
      ]);
      cls.status = 'no_show';
      expect((await detailOf(later)).lines).toEqual([]);
    });

    it('does not pay a rate change on a lesson already paid', async () => {
      ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      ctx.repo.rates[0].hourly_rate = 50;
      expect((await detailOf(current)).lines).toEqual([]);
    });

    it('shows late lines only in the current period, or the next open one once it is finalized', async () => {
      await finalize(previous);
      ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      expect((await detailOf(next)).lines).toEqual([]);
      await post(`/admin/payroll/periods/${current.id}/finalize`, {
        paidOn: current.endsOn,
      }).expect(200);
      ctx.repo.addClass({ startsAt: '2025-12-21T15:00:00Z' });
      expect(summary(await detailOf(next))).toEqual([
        ['2025-12-21', 60, 'completed', ['late']],
      ]);
      expect((await detailOf(later)).lines).toEqual([]);
    });

    it('needs a rate for a late lesson before finalizing unless zero rates are accepted', async () => {
      await finalize(previous);
      const booked = ctx.repo.addClass({
        startsAt: '2025-12-20T15:00:00Z',
        lessonTypeId: GROUP_60,
      });
      const live = await detailOf(current);
      expect(summary(live)).toEqual([
        ['2025-12-20', 0, 'completed', ['late', 'needs_rate']],
      ]);
      expect(live.needsRateCount).toBe(1);
      await post(`/admin/payroll/periods/${current.id}/finalize`, {
        paidOn: current.endsOn,
      }).expect(409);
      await finalize(current, { acceptZeroRate: true });
      expect(netPaid(booked.id)).toBe(0);
      ctx.repo.addRate({
        lessonTypeId: GROUP_60,
        hourlyRate: 40,
        from: '2025-01-01',
      });
      expect((await detailOf(next)).lines).toEqual([]);
    });

    const netByInstructor = (classId: string) => {
      const net: Record<string, number> = {};
      for (const l of ctx.repo.lineRows.filter((r) => r.class_id === classId)) {
        net[l.instructor_id] =
          ((net[l.instructor_id] ?? 0) * 100 +
            Math.round(Number(l.amount) * 100)) /
          100;
      }
      return net;
    };
    const reassign = (cls: { instructor_id: string }, instructorId: string) =>
      Object.assign(cls, {
        instructor_id: instructorId,
        instructor: ctx.repo.instructorNames.get(instructorId) ?? null,
      });
    const reopen = (period: PayrollPeriod) =>
      post(`/admin/payroll/periods/${period.id}/reopen`).expect(200);
    const byInstructor = (detail: PayrollPeriodDetail) =>
      detail.lines.map((l) => [l.instructorName, l.amount, l.flags]);

    it('labels a refund on a cancelled lesson as a late cancel correction that adds no lesson (S3a)', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.status = 'cancelled';
      await finalize(current);
      await reopen(previous);
      await finalize(previous);
      const live = await detailOf(next);
      expect(summary(live)).toEqual([
        ['2025-12-20', 60, 'cancelled', ['late_cancel', 'correction']],
      ]);
      expect(live.instructors[0]).toMatchObject({
        lessons: 0,
        minutes: 0,
        total: 60,
      });
      const csv = await get(
        `/admin/payroll/periods/${next.id}/export.csv?detail=1`,
      ).expect(200);
      expect(csv.text.split('\r\n')[1].split(',')[3]).toBe(
        'late cancel correction',
      );
      await finalize(next);
      expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 0 });
      expect((await detailOf(later)).lines).toEqual([]);
    });

    it('labels a take-back on a lesson that still stands as a late correction that removes no lesson (S9)', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.status = 'cancelled';
      await finalize(current);
      cls.status = 'completed';
      await finalize(next);
      expect(netPaid(cls.id)).toBe(60);
      await reopen(current);
      const live = await detailOf(current);
      expect(summary(live)).toEqual([
        ['2025-12-20', -60, 'completed', ['late', 'correction']],
      ]);
      expect(live.instructors[0]).toMatchObject({
        lessons: 0,
        minutes: 0,
        total: -60,
      });
      await finalize(current);
      expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 60 });
      expect((await detailOf(later)).lines).toEqual([]);
    });

    it('keeps a restored lesson paid after the period that first paid it is reopened and finalized again', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.status = 'cancelled';
      await finalize(current);
      cls.status = 'completed';
      await finalize(next);
      await reopen(previous);
      expect(summary(await detailOf(previous))).toEqual([
        ['2025-12-20', 0, 'completed', ['already_paid']],
      ]);
      await finalize(previous);
      expect(summary(await detailOf(later))).toEqual([
        ['2025-12-20', 60, 'completed', ['late']],
      ]);
      await finalize(later);
      expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 60 });
    });

    describe('when a paid lesson changes instructor', () => {
      beforeEach(() => {
        ctx.repo.addRate({
          instructorId: BO_ID,
          hourlyRate: 80,
          from: '2025-01-01',
        });
      });

      it('takes the pay back from the old instructor and pays the new one at their own rate', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        reassign(cls, BO_ID);
        const live = await detailOf(current);
        expect(byInstructor(live)).toEqual([
          ['Bo Chen', 120, ['late', 'reassigned']],
          ['Ada Lin', -60, ['late_cancel', 'reassigned']],
        ]);
        expect(
          live.instructors.map((i) => [
            i.instructorName,
            i.lessons,
            i.minutes,
            i.total,
          ]),
        ).toEqual([
          ['Ada Lin', -1, -90, -60],
          ['Bo Chen', 1, 90, 120],
        ]);
        const csv = await get(
          `/admin/payroll/periods/${current.id}/export.csv?detail=1`,
        ).expect(200);
        expect(
          csv.text
            .split('\r\n')
            .slice(1, 3)
            .map((row) => row.split(',').slice(0, 4)),
        ).toEqual([
          ['Bo Chen', '2025-12-20', '10:00', 'late lesson (reassigned)'],
          ['Ada Lin', '2025-12-20', '10:00', 'late cancel (reassigned)'],
        ]);
        await finalize(current);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 0, [BO_ID]: 120 });
        expect((await detailOf(next)).lines).toEqual([]);
      });

      it('reverses only what each instructor still holds when the lesson is then cancelled', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        reassign(cls, BO_ID);
        cls.status = 'cancelled';
        expect(byInstructor(await detailOf(current))).toEqual([
          ['Ada Lin', -60, ['late_cancel', 'reassigned']],
        ]);
        cls.status = 'completed';
        await finalize(current);
        cls.status = 'cancelled';
        expect(byInstructor(await detailOf(next))).toEqual([
          ['Bo Chen', -120, ['late_cancel']],
        ]);
        await finalize(next);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 0, [BO_ID]: 0 });
        expect((await detailOf(later)).lines).toEqual([]);
      });

      it('pays the new instructor at their own rate after a cancel and restore', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        cls.status = 'cancelled';
        await finalize(current);
        cls.status = 'completed';
        reassign(cls, BO_ID);
        expect(byInstructor(await detailOf(next))).toEqual([
          ['Bo Chen', 120, ['late', 'reassigned']],
        ]);
        await finalize(next);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 0, [BO_ID]: 120 });
        expect((await detailOf(later)).lines).toEqual([]);
      });

      it('keeps a lesson paid after it moves away and back and the period that first paid it is reopened (P10)', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        reassign(cls, BO_ID);
        await finalize(current);
        reassign(cls, ADA_ID);
        await finalize(next);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 60, [BO_ID]: 0 });
        await reopen(previous);
        await finalize(previous);
        expect(byInstructor(await detailOf(later))).toEqual([
          ['Ada Lin', 60, ['late', 'reassigned']],
        ]);
        await finalize(later);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 60, [BO_ID]: 0 });
      });

      it('settles both instructors in the current period when a paid lesson moves into it on another instructor', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        reassign(cls, BO_ID);
        cls.starts_at = '2026-01-05T15:00:00.000Z';
        cls.ends_at = '2026-01-05T16:30:00.000Z';
        expect(byInstructor(await detailOf(current))).toEqual([
          ['Bo Chen', 120, ['late', 'reassigned']],
          ['Ada Lin', -60, ['late_cancel', 'reassigned']],
        ]);
        await finalize(current);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 0, [BO_ID]: 120 });
        expect((await detailOf(next)).lines).toEqual([]);
      });

      it('settles both instructors in the current period when a paid lesson moves into a later open period on another instructor', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        reassign(cls, BO_ID);
        cls.starts_at = '2026-01-13T15:00:00.000Z';
        cls.ends_at = '2026-01-13T16:30:00.000Z';
        expect(byInstructor(await detailOf(current))).toEqual([
          ['Bo Chen', 120, ['late', 'reassigned']],
          ['Ada Lin', -60, ['late_cancel', 'reassigned']],
        ]);
        expect(byInstructor(await detailOf(next))).toEqual([
          ['Bo Chen', 0, ['already_paid']],
        ]);
        await finalize(current);
        await finalize(next);
        expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 0, [BO_ID]: 120 });
      });

      it('pays only the new instructor for a lesson reassigned in an open period that was never paid', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
        reassign(cls, BO_ID);
        expect(byInstructor(await detailOf(current))).toEqual([
          ['Bo Chen', 120, []],
        ]);
        await finalize(current);
        expect(netByInstructor(cls.id)).toEqual({ [BO_ID]: 120 });
        expect((await detailOf(next)).lines).toEqual([]);
      });
    });

    it('repays a restored lesson moved into an open period as a late line at what it was first paid (S12)', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.status = 'cancelled';
      await finalize(current);
      cls.status = 'completed';
      cls.starts_at = '2026-01-13T15:00:00.000Z';
      cls.ends_at = '2026-01-13T16:30:00.000Z';
      ctx.repo.rates[0].hourly_rate = 50;
      const live = await detailOf(next);
      expect(summary(live)).toEqual([
        ['2026-01-13', 60, 'completed', ['late']],
      ]);
      expect(live.lines[0]).toMatchObject({ hourlyRate: 40, minutes: 90 });
      await finalize(next);
      expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 60 });
      expect((await detailOf(later)).lines).toEqual([]);
    });

    it('repays a restored lesson moved into a later open period in the current period and marks it paid there', async () => {
      const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
      await finalize(previous);
      cls.status = 'cancelled';
      await finalize(current);
      cls.status = 'completed';
      cls.starts_at = '2026-01-27T15:00:00.000Z';
      cls.ends_at = '2026-01-27T16:30:00.000Z';
      expect(summary(await detailOf(next))).toEqual([
        ['2026-01-27', 60, 'completed', ['late']],
      ]);
      expect(summary(await detailOf(later))).toEqual([
        ['2026-01-27', 0, 'completed', ['already_paid']],
      ]);
      await finalize(next);
      await finalize(later);
      expect(netByInstructor(cls.id)).toEqual({ [ADA_ID]: 60 });
    });

    it('labels late lessons and late cancels in both exports', async () => {
      const cancelled = ctx.repo.addClass({
        startsAt: '2025-12-20T15:00:00Z',
      });
      await finalize(previous);
      cancelled.status = 'cancelled';
      ctx.repo.addClass({ startsAt: '2025-12-21T15:00:00Z', minutes: 60 });
      ctx.repo.addClass({ startsAt: '2026-01-02T15:00:00Z' });
      const detail = await get(
        `/admin/payroll/periods/${current.id}/export.csv?detail=1`,
      ).expect(200);
      expect(detail.text.slice(1).split('\r\n')).toEqual([
        'Instructor,Date,Time,Type,Lesson type / description,Customers,Status,Minutes,Rate,Rate unit,Amount,Currency,Flags',
        'Ada Lin,2025-12-20,10:00,late cancel,Private 90,,cancelled,90,40.00,hour,-60.00,CAD,late_cancel',
        'Ada Lin,2025-12-21,10:00,late lesson,Private 90,,completed,60,40.00,hour,40.00,CAD,late',
        'Ada Lin,2026-01-02,10:00,lesson,Private 90,,completed,90,40.00,hour,60.00,CAD,',
        '',
      ]);
      const sheet = await get(
        `/admin/payroll/periods/${current.id}/export.csv`,
      ).expect(200);
      expect(sheet.text.slice(1).split('\r\n')).toEqual([
        'Instructor,Instructor (中文),Email,Lessons,Hours,Rate unit,Amount,Currency',
        'Ada Lin,林艾达,ada@example.com,1,1.00,hour,40.00,CAD',
        '',
      ]);
    });

    describe('when a paid lesson changes', () => {
      const resize = (
        cls: { starts_at: string; ends_at: string },
        minutes: number,
      ) => {
        cls.ends_at = new Date(
          Date.parse(cls.starts_at) + minutes * 60_000,
        ).toISOString();
      };
      const retype = (
        cls: Parameters<typeof resize>[0] & {
          lesson_type_id: string | null;
          lesson_type: { name_en: string; name_zh: string | null } | null;
        },
        lessonTypeId: string,
        minutes: number,
      ) => {
        cls.lesson_type_id = lessonTypeId;
        cls.lesson_type = ctx.repo.lessonTypes.get(lessonTypeId) ?? null;
        resize(cls, minutes);
      };
      const adjusted = (detail: PayrollPeriodDetail) =>
        detail.lines.map((l) => [
          l.date,
          l.amount,
          l.minutes,
          l.hourlyRate,
          l.flags,
        ]);
      const counts = (detail: PayrollPeriodDetail) =>
        detail.instructors.map((i) => [i.lessons, i.minutes, i.total]);

      beforeEach(() => {
        ctx.repo.addRate({
          lessonTypeId: GROUP_60,
          hourlyRate: 30,
          from: '2025-01-01',
        });
      });

      it('pays a past lesson made longer by the extra minutes in the current period', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        resize(cls, 120);
        const live = await detailOf(current);
        expect(adjusted(live)).toEqual([
          ['2025-12-20', 20, 30, 40, ['adjusted', 'changed_length']],
        ]);
        expect(counts(live)).toEqual([[0, 30, 20]]);
        const csv = await get(
          `/admin/payroll/periods/${current.id}/export.csv?detail=1`,
        ).expect(200);
        expect(csv.text.slice(1).split('\r\n')[1]).toBe(
          'Ada Lin,2025-12-20,10:00,adjusted lesson (length),Private 90,,completed,30,40.00,hour,20.00,CAD,adjusted; changed_length',
        );
        await finalize(current);
        expect(netPaid(cls.id)).toBe(80);
        expect((await detailOf(next)).lines).toEqual([]);
      });

      it('takes back the missing minutes of a past lesson made shorter', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        resize(cls, 60);
        const live = await detailOf(current);
        expect(adjusted(live)).toEqual([
          ['2025-12-20', -20, -30, 40, ['adjusted', 'changed_length']],
        ]);
        expect(counts(live)).toEqual([[0, -30, -20]]);
        await finalize(current);
        expect(netPaid(cls.id)).toBe(40);
        resize(cls, 90);
        expect(adjusted(await detailOf(next))).toEqual([
          ['2025-12-20', 20, 30, 40, ['adjusted', 'changed_length']],
        ]);
      });

      it('settles a future lesson changed after its period was finalized early, both ways', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2026-01-09T15:00:00Z' });
        await finalize(current);
        resize(cls, 120);
        expect(adjusted(await detailOf(next))).toEqual([
          ['2026-01-09', 20, 30, 40, ['adjusted', 'changed_length']],
        ]);
        await finalize(next);
        resize(cls, 45);
        expect(adjusted(await detailOf(later))).toEqual([
          ['2026-01-09', -50, -75, 40, ['adjusted', 'changed_length']],
        ]);
        await finalize(later);
        expect(netPaid(cls.id)).toBe(30);
      });

      it('settles a future lesson in a finalized later period in the current period', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2026-01-13T15:00:00Z' });
        await finalize(next);
        resize(cls, 60);
        expect(adjusted(await detailOf(current))).toEqual([
          ['2026-01-13', -20, -30, 40, ['adjusted', 'changed_length']],
        ]);
        expect((await detailOf(later)).lines).toEqual([]);
        await finalize(current);
        expect(netPaid(cls.id)).toBe(40);
      });

      it('settles a lesson type change at the new type’s rate and length, both ways', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        retype(cls, GROUP_60, 60);
        const live = await detailOf(current);
        expect(
          live.lines.map((l) => [
            l.description,
            l.amount,
            l.minutes,
            l.hourlyRate,
            l.flags,
          ]),
        ).toEqual([
          [
            'Group 60',
            -30,
            -30,
            30,
            ['adjusted', 'changed_length', 'changed_lesson_type'],
          ],
        ]);
        await finalize(current);
        expect(netPaid(cls.id)).toBe(30);
        retype(cls, PRIVATE_90, 90);
        expect(adjusted(await detailOf(next))).toEqual([
          [
            '2025-12-20',
            30,
            30,
            40,
            ['adjusted', 'changed_length', 'changed_lesson_type'],
          ],
        ]);
      });

      it('leaves paid lessons alone when the rate table changes and prices unpaid ones with it', async () => {
        const past = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        const future = ctx.repo.addClass({ startsAt: '2026-01-13T15:00:00Z' });
        await finalize(previous);
        await finalize(next);
        const unpaid = ctx.repo.addClass({ startsAt: '2026-01-05T15:00:00Z' });
        ctx.repo.rates[0].hourly_rate = 50;
        ctx.repo.rates[0].rate_unit = 'day';
        ctx.repo.rates[0].currency = 'USD';
        ctx.repo.addRate({
          instructorId: ADA_ID,
          hourlyRate: 70,
          from: '2025-12-01',
          to: '2025-12-31',
        });
        expect(
          (await detailOf(current)).lines.map((l) => [
            l.classId,
            l.amount,
            l.currency,
            l.flags,
          ]),
        ).toEqual([[unpaid.id, 50, 'USD', []]]);
        ctx.repo.rates[0].effective_from = '2026-02-01';
        ctx.repo.rates.splice(2, 1);
        expect(
          (await detailOf(current)).lines.map((l) => [l.classId, l.flags]),
        ).toEqual([[unpaid.id, ['needs_rate']]]);
        await finalize(current, { acceptZeroRate: true });
        expect([netPaid(past.id), netPaid(future.id)]).toEqual([60, 60]);
        expect((await detailOf(later)).lines).toEqual([]);
      });

      it('keeps the first paid rate when a paid lesson moves to a date with another rate', async () => {
        ctx.repo.rates[0].effective_to = '2025-12-31';
        ctx.repo.addRate({ hourlyRate: 50, from: '2026-01-01' });
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        cls.starts_at = '2026-01-05T15:00:00.000Z';
        resize(cls, 120);
        expect(adjusted(await detailOf(current))).toEqual([
          ['2026-01-05', 20, 30, 40, ['adjusted', 'changed_length']],
        ]);
      });

      it('pays a new lesson type at its rate on the lesson date, then ignores edits to that rate', async () => {
        ctx.repo.rates[1].effective_to = '2025-12-31';
        ctx.repo.addRate({
          lessonTypeId: GROUP_60,
          hourlyRate: 60,
          from: '2026-01-01',
        });
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        retype(cls, GROUP_60, 90);
        expect(adjusted(await detailOf(current))).toEqual([
          ['2025-12-20', -15, 0, 30, ['adjusted', 'changed_lesson_type']],
        ]);
        await finalize(current);
        ctx.repo.rates[1].hourly_rate = 99;
        expect((await detailOf(next)).lines).toEqual([]);
        retype(cls, PRIVATE_90, 90);
        ctx.repo.rates[0].hourly_rate = 99;
        expect(adjusted(await detailOf(next))).toEqual([
          ['2025-12-20', 15, 0, 40, ['adjusted', 'changed_lesson_type']],
        ]);
      });

      it('takes the pay back as needs rate when a paid lesson moves to a lesson type without a rate, and refuses to finalize without acceptZeroRate', async () => {
        ctx.repo.rates.splice(1, 1);
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        retype(cls, GROUP_60, 60);
        const live = await detailOf(current);
        expect(adjusted(live)).toEqual([
          [
            '2025-12-20',
            -60,
            -30,
            null,
            ['adjusted', 'changed_length', 'changed_lesson_type', 'needs_rate'],
          ],
        ]);
        expect(live.needsRateCount).toBe(1);
        await post(`/admin/payroll/periods/${current.id}/finalize`, {
          paidOn: current.endsOn,
        }).expect(409);
        await finalize(current, { acceptZeroRate: true });
        expect(netPaid(cls.id)).toBe(0);
        ctx.repo.addRate({
          lessonTypeId: GROUP_60,
          hourlyRate: 30,
          from: '2025-01-01',
        });
        expect((await detailOf(next)).lines).toEqual([]);
      });

      it('flags a paid lesson that was cancelled and comes back on a lesson type without a rate as needs rate, and pays it once the rate is set', async () => {
        ctx.repo.rates.splice(1, 1);
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        cls.status = 'cancelled';
        await finalize(current);
        retype(cls, GROUP_60, 60);
        cls.status = 'completed';
        const live = await detailOf(next);
        expect(adjusted(live)).toEqual([
          ['2025-12-20', 0, 60, null, ['late', 'needs_rate']],
        ]);
        expect(live.needsRateCount).toBe(1);
        await post(`/admin/payroll/periods/${next.id}/finalize`, {
          paidOn: next.endsOn,
        }).expect(409);
        ctx.repo.addRate({
          lessonTypeId: GROUP_60,
          hourlyRate: 30,
          from: '2025-01-01',
        });
        const priced = await detailOf(next);
        expect(adjusted(priced)).toEqual([
          ['2025-12-20', 30, 60, 30, ['late']],
        ]);
        expect(priced.needsRateCount).toBe(0);
        await finalize(next);
        expect(netPaid(cls.id)).toBe(30);
        expect((await detailOf(later)).lines).toEqual([]);
      });

      it('flags a paid lesson that was reassigned away and comes back on a lesson type without a rate as needs rate', async () => {
        ctx.repo.rates.splice(1, 1);
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        reassign(cls, BO_ID);
        await finalize(current);
        reassign(cls, ADA_ID);
        retype(cls, GROUP_60, 60);
        const live = await detailOf(next);
        expect(byInstructor(live)).toEqual([
          ['Ada Lin', 0, ['late', 'reassigned', 'needs_rate']],
          ['Bo Chen', -60, ['late_cancel', 'reassigned']],
        ]);
        expect(live.needsRateCount).toBe(1);
        await finalize(next, { acceptZeroRate: true });
        expect((await detailOf(later)).lines).toEqual([]);
      });

      it('moves the pay into the new currency when the new lesson type is paid in another currency', async () => {
        ctx.repo.rates[1].currency = 'USD';
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        retype(cls, GROUP_60, 60);
        const live = await detailOf(current);
        expect(
          live.lines.map((l) => [
            l.currency,
            l.description,
            l.amount,
            l.minutes,
            l.flags,
          ]),
        ).toEqual([
          [
            'USD',
            'Group 60',
            30,
            60,
            ['adjusted', 'changed_length', 'changed_lesson_type'],
          ],
          [
            'CAD',
            'Private 90',
            -60,
            -90,
            ['adjusted', 'changed_length', 'changed_lesson_type'],
          ],
        ]);
        expect(
          live.totals.map((t) => [t.currency, t.lessons, t.minutes, t.amount]),
        ).toEqual([
          ['CAD', 0, -90, -60],
          ['USD', 0, 60, 30],
        ]);
        await finalize(current);
        expect((await detailOf(next)).lines).toEqual([]);
        cls.status = 'cancelled';
        expect(
          (await detailOf(next)).lines.map((l) => [
            l.currency,
            l.amount,
            l.flags,
          ]),
        ).toEqual([['USD', -30, ['late_cancel']]]);
      });

      it('reverses the changed amount when a lesson is cancelled after an adjustment', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z' });
        await finalize(previous);
        resize(cls, 120);
        await finalize(current);
        cls.status = 'cancelled';
        const live = await detailOf(next);
        expect(adjusted(live)).toEqual([
          ['2025-12-20', -80, 120, 40, ['late_cancel']],
        ]);
        expect(counts(live)).toEqual([[-1, -120, -80]]);
      });

      it('gives a lesson changed while its own period is open its normal line and no adjustment', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2026-01-05T15:00:00Z' });
        resize(cls, 120);
        retype(cls, GROUP_60, 60);
        expect(adjusted(await detailOf(current))).toEqual([
          ['2026-01-05', 30, 60, 30, []],
        ]);
        await finalize(current);
        expect(netPaid(cls.id)).toBe(30);
      });

      it('repays a changed lesson in full on its own period when that period is reopened', async () => {
        const cls = ctx.repo.addClass({ startsAt: '2026-01-05T15:00:00Z' });
        await finalize(current);
        resize(cls, 120);
        expect(adjusted(await detailOf(next))).toHaveLength(1);
        await reopen(current);
        expect(adjusted(await detailOf(current))).toEqual([
          ['2026-01-05', 80, 120, 40, []],
        ]);
        expect((await detailOf(next)).lines).toEqual([]);
      });
    });
  });

  describe('export', () => {
    let period: PayrollPeriod;
    beforeEach(async () => {
      ctx = await build();
      ctx.repo.addRate({ hourlyRate: 40, from: '2025-01-01' });
      ctx.repo.addClass({
        startsAt: '2026-01-02T15:00:00Z',
        customers: [['=Kai', 'Wong, Jr']],
      });
      ctx.repo.addClass({
        instructorId: BO_ID,
        startsAt: '2026-01-03T15:00:00Z',
        lessonTypeId: null,
      });
      period = await periodFor('2026-01-07');
      await post(`/admin/payroll/periods/${period.id}/adjustments`, {
        instructorId: ADA_ID,
        description: 'Advance',
        amount: -12.5,
      }).expect(201);
    });

    it('downloads a payroll sheet with a BOM and Chinese names', async () => {
      const res = await get(
        `/admin/payroll/periods/${period.id}/export.csv`,
      ).expect(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="payroll-2025-12-29-to-2026-01-11.csv"',
      );
      expect(res.text.startsWith('\uFEFF')).toBe(true);
      expect(res.text.slice(1).split('\r\n')).toEqual([
        'Instructor,Instructor (中文),Email,Lessons,Hours,Rate unit,Amount,Currency',
        'Ada Lin,林艾达,ada@example.com,1,1.50,hour,47.50,CAD',
        'Bo Chen,,bo@example.com,1,1.50,,0.00,CAD',
        '',
      ]);
    });

    it('downloads detailed lines including adjustments', async () => {
      const res = await get(
        `/admin/payroll/periods/${period.id}/export.csv?detail=1`,
      ).expect(200);
      expect(res.headers['content-disposition']).toContain(
        'payroll-detail-2025-12-29-to-2026-01-11.csv',
      );
      expect(res.text.slice(1).split('\r\n')).toEqual([
        'Instructor,Date,Time,Type,Lesson type / description,Customers,Status,Minutes,Rate,Rate unit,Amount,Currency,Flags',
        `Ada Lin,2026-01-02,10:00,lesson,Private 90,"'=Kai Wong, Jr",completed,90,40.00,hour,60.00,CAD,`,
        'Bo Chen,2026-01-03,10:00,lesson,,,completed,90,,,0.00,CAD,needs_rate',
        'Ada Lin,,,adjustment,Advance,,,,,,-12.50,CAD,',
        '',
      ]);
      await get(
        `/admin/payroll/periods/${period.id}/export.csv?detail=yes`,
      ).expect(400);
    });

    it('labels daily and mixed rate units in both sheets', async () => {
      ctx.repo.addRate({
        lessonTypeId: GROUP_60,
        hourlyRate: 400,
        rateUnit: 'day',
        from: '2025-01-01',
      });
      ctx.repo.addClass({
        startsAt: '2026-01-05T15:00:00Z',
        lessonTypeId: GROUP_60,
        minutes: 240,
      });
      ctx.repo.addClass({
        instructorId: BO_ID,
        startsAt: '2026-01-06T15:00:00Z',
        lessonTypeId: GROUP_60,
        minutes: 60,
      });
      const sheet = await get(
        `/admin/payroll/periods/${period.id}/export.csv`,
      ).expect(200);
      expect(sheet.text.slice(1).split('\r\n')).toEqual([
        'Instructor,Instructor (中文),Email,Lessons,Hours,Rate unit,Amount,Currency',
        'Ada Lin,林艾达,ada@example.com,2,5.50,day; hour,447.50,CAD',
        'Bo Chen,,bo@example.com,2,2.50,day,400.00,CAD',
        '',
      ]);
      const detail = await get(
        `/admin/payroll/periods/${period.id}/export.csv?detail=1`,
      ).expect(200);
      expect(detail.text.slice(1).split('\r\n')).toEqual(
        expect.arrayContaining([
          'Ada Lin,2026-01-05,10:00,lesson,Group 60,,completed,240,400.00,day,400.00,CAD,',
          'Bo Chen,2026-01-06,10:00,lesson,Group 60,,completed,60,400.00,day,400.00,CAD,',
        ]),
      );
    });
  });
});
