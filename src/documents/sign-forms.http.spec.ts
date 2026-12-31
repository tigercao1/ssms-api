import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  InMemoryDocumentSubjectsRepository,
  InMemoryPrivateStorage,
  startDocumentsApp,
} from '../../test/helpers/documents-fakes';
import {
  formVersion,
  InMemoryFormSigningRepository,
} from '../../test/helpers/form-signing-fakes';
import { RecordingMailer } from '../../test/helpers/mailer-fakes';
import { pdftotext } from '../../test/helpers/pdf-render';
import {
  assemblePng,
  blankPng,
  pngChunk,
  pngChunks,
  pngHeader,
  signaturePng,
} from '../../test/helpers/png-fixtures';
import { MailerService } from '../mailer/mailer.service';
import { DocumentNotificationsService } from './document-notifications.service';
import { DocumentSubjectsRepository } from './document-subjects.repository';
import * as formPdf from './form-pdf';
import { FormSigningRepository } from './form-signing.repository';
import { CLUB_WAIVER_SLUG, FormSigningService } from './form-signing.service';
import type { FormField, PublicForm } from './form-templates.types';
import { PdfWorkQueue } from './pdf-work-queue';
import { PrivateStorageClient } from './private-storage.client';
import { SignFormsController } from './sign-forms.controller';
import { SignFormsThrottlerGuard } from './sign-forms-throttler.guard';
import { signingBodyParser } from './signing-body-parser';
import { storageKeys } from './storage-keys';
import { sha256Hex } from './template-pdf';

jest.setTimeout(30_000);

const SLUG = 'lesson-waiver';
const TEMPLATE_ID = randomUUID();
const png = (buffer = signaturePng()) =>
  `data:image/png;base64,${buffer.toString('base64')}`;
const fixture = (name: string) => () =>
  readFileSync(join(__dirname, `../../test/fixtures/${name}`));
const chromiumSignature = fixture('chromium-signature.png');
const [IHDR, IDAT, IEND] = pngChunks(signaturePng());
const textBomb = (megabytes: number) =>
  deflateSync(Buffer.alloc(megabytes * 1024 * 1024), { level: 9 });
const METADATA_CHUNKS: [string, () => Buffer][] = [
  ['sRGB', () => pngChunk('sRGB', Buffer.from([0]))],
  ['gAMA', () => pngChunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f]))],
  ['pHYs', () => pngChunk('pHYs', Buffer.from('00000b1300000b1301', 'hex'))],
  ['iCCP', () => pngChunk('iCCP', Buffer.from('ICC Profile\0\0x'))],
  ['eXIf', () => pngChunk('eXIf', Buffer.from('MM\0*\0\0\0\x08\0\0'))],
  ['tEXt', () => pngChunk('tEXt', Buffer.from('Comment\0signed on an iPad'))],
  [
    'zTXt',
    () =>
      pngChunk(
        'zTXt',
        Buffer.concat([Buffer.from('Comment\0\0'), textBomb(64)]),
      ),
  ],
  [
    'iTXt',
    () =>
      pngChunk(
        'iTXt',
        Buffer.concat([Buffer.from('Comment\0\x01\0\0\0'), textBomb(64)]),
      ),
  ],
];
const repeatedHeader = () =>
  assemblePng([pngHeader(1, 1), ...pngChunks(blankPng(10_000, 10_000))]);
const withBadCrc = () => {
  const bytes = signaturePng();
  bytes[bytes.length - 20] ^= 0xff;
  return bytes;
};
const withIdatLength = (length: number) => {
  const idat = Buffer.from(IDAT);
  idat.writeUInt32BE(length, 0);
  return assemblePng([IHDR, idat, IEND]);
};

describe('public form signing (/sign/forms)', () => {
  let app: INestApplication<App>;
  let forms: InMemoryFormSigningRepository;
  let storage: InMemoryPrivateStorage;
  let mailer: RecordingMailer;
  let ipCounter = 0;

  beforeEach(async () => {
    forms = new InMemoryFormSigningRepository();
    storage = new InMemoryPrivateStorage();
    mailer = new RecordingMailer();
    forms.seedForm(SLUG, [
      formVersion(TEMPLATE_ID, 'en', 1),
      formVersion(TEMPLATE_ID, 'en', 2),
      formVersion(TEMPLATE_ID, 'en', 3, { published_at: null }),
      formVersion(TEMPLATE_ID, 'zh', 1, {
        body_markdown: '# 免责声明\n\n我了解滑雪的风险。',
      }),
    ]);
    forms.seedForm('draft-only', [
      formVersion(randomUUID(), 'en', 1, { published_at: null }),
    ]);
    app = await startDocumentsApp(
      Test.createTestingModule({
        controllers: [SignFormsController],
        providers: [
          FormSigningService,
          PdfWorkQueue,
          SignFormsThrottlerGuard,
          DocumentNotificationsService,
          { provide: FormSigningRepository, useValue: forms },
          { provide: PrivateStorageClient, useValue: storage },
          { provide: MailerService, useValue: mailer.asService() },
          {
            provide: DocumentSubjectsRepository,
            useValue: new InMemoryDocumentSubjectsRepository(),
          },
        ],
      }),
      (a) => a.use(signingBodyParser),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    return app.close();
  });

  const nextIp = () => `203.0.113.${++ipCounter % 250}`;
  const get = (path: string, ip = nextIp()) =>
    request(app.getHttpServer()).get(path).set('fly-client-ip', ip);
  const complete = (body: Record<string, unknown>, ip = nextIp()) =>
    request(app.getHttpServer())
      .post(`/sign/forms/${SLUG}/complete`)
      .set('fly-client-ip', ip)
      .set('user-agent', 'Mobile Safari 18')
      .send(body);

  const validBody = (overrides: Record<string, unknown> = {}) => ({
    lang: 'en',
    version: 2,
    consent: true,
    answers: {
      participant_name: 'Mia Chen',
      email: 'Mia.Chen@Example.com',
      date: '2026-12-20',
    },
    signatures: { participant_signature: png() },
    ...overrides,
  });

  describe('GET /sign/forms/:slug', () => {
    it('returns the newest published version in the asked language', async () => {
      const res = await get(`/sign/forms/${SLUG}?lang=en`).expect(200);

      const body = res.body as PublicForm;
      expect(body).toMatchObject({
        slug: SLUG,
        lang: 'en',
        version: 2,
        title: 'Lesson waiver',
      });
      expect(body.bodyMarkdown).toContain('Release of liability v2');
      expect(body.fields).toEqual(
        expect.arrayContaining([
          {
            key: 'participant_name',
            type: 'full_name',
            label: 'Participant name',
            required: true,
          },
          {
            key: 'guardian_signature',
            type: 'signature',
            label: 'Guardian signature',
            required: false,
          },
        ]),
      );
      expect(body.fields).toHaveLength(10);
    });

    it('serves the Chinese version with Chinese labels', async () => {
      const res = await get(`/sign/forms/${SLUG}?lang=zh`).expect(200);

      expect(res.body).toMatchObject({ lang: 'zh', version: 1 });
      expect((res.body as PublicForm).fields[0].label).toBe('参与者姓名');
    });

    it('falls back to the other language when the asked one is not published', async () => {
      forms.forms[0].versions = forms.forms[0].versions.filter(
        (v) => v.language === 'en',
      );

      const res = await get(`/sign/forms/${SLUG}?lang=zh`).expect(200);

      expect(res.body).toMatchObject({ lang: 'en', version: 2 });
    });

    it('404s for an unknown slug and for a form with no published version', async () => {
      await get('/sign/forms/no-such-form').expect(404);
      await get('/sign/forms/draft-only').expect(404);
      await get('/sign/forms/Bad%20Slug').expect(404);
    });

    it('rejects an unsupported language', async () => {
      await get(`/sign/forms/${SLUG}?lang=fr`).expect(400);
    });
  });

  describe('POST /sign/forms/:slug/complete', () => {
    it('stores a signed PDF of the exact text, records the signature and emails the copy', async () => {
      const res = await complete(validBody()).expect(201);

      expect(res.body).toEqual({ status: 'signed', emailed: true });
      const [signed] = forms.signed;
      const [customer] = forms.customers;
      expect(customer).toMatchObject({
        email: 'mia.chen@example.com',
        first_name: 'Mia',
        last_name: 'Chen',
        shopify_customer_id: null,
      });
      const version = forms.forms[0].versions[1];
      expect(signed).toMatchObject({
        template_id: TEMPLATE_ID,
        subject_type: 'customer',
        subject_id: customer.id,
        status: 'completed',
        form_version: 2,
        language: 'en',
        signer_name: 'Mia Chen',
        signer_email: 'mia.chen@example.com',
        signer_user_agent: 'Mobile Safari 18',
        template_sha256: version.body_sha256,
        signed_key: storageKeys.customerDocument(customer.id, signed.id),
        field_values: {
          participant_name: 'Mia Chen',
          email: 'mia.chen@example.com',
          date: '2026-12-20',
        },
      });
      expect(signed.signer_ip).toMatch(/^203\.0\.113\./);
      const stored = storage.objects.get(signed.signed_key!)!;
      expect(stored.contentType).toBe('application/pdf');
      expect(sha256Hex(stored.body)).toBe(signed.signed_sha256);

      const text = (await pdftotext(stored.body)).replace(/\s+/g, ' ');
      expect(text).toContain('Release of liability v2');
      expect(text).toContain('I accept the risks of skiing.');
      expect(text).toContain('Wear a helmet');
      expect(text).toContain('Mia Chen');
      expect(text).toContain('2026-12-20');
      expect(text).toContain(version.body_sha256);
      expect(text).toContain('Mobile Safari 18');
      expect(text).toContain(signed.id);
      expect(text).toContain(`${SLUG}, version 2`);

      const [email] = mailer.sentOf('documents.completed');
      expect(email).toMatchObject({
        to: 'mia.chen@example.com',
        metadata: { assignmentId: signed.id, subjectType: 'customer' },
      });
      expect(email.attachments![0].content.equals(stored.body)).toBe(true);
    });

    it('reports emailed: false when the copy could not be sent, and keeps the signature', async () => {
      mailer.outcome = 'failed';

      const res = await complete(validBody()).expect(201);

      expect(res.body).toEqual({ status: 'signed', emailed: false });
      expect(forms.signed).toHaveLength(1);
    });

    it('stops emailing copies to one address after 5 an hour, from any IP, and still keeps every signature', async () => {
      const results: boolean[] = [];
      for (let i = 0; i < 7; i += 1) {
        const res = await complete(
          validBody(),
          `198.51.100.${20 + (i % 2)}`,
        ).expect(201);
        results.push((res.body as { emailed: boolean }).emailed);
      }

      expect(results).toEqual([true, true, true, true, true, false, false]);
      expect(forms.signed).toHaveLength(7);
      expect(mailer.sentOf('documents.completed')).toHaveLength(5);

      const other = await complete(
        validBody({
          answers: {
            participant_name: 'Leo Chen',
            email: 'leo@example.com',
            date: '2026-12-20',
          },
        }),
      ).expect(201);
      expect(other.body).toEqual({ status: 'signed', emailed: true });
    });

    it('stops emailing copies once 30 have gone out across all addresses in a minute', async () => {
      const pdf = Buffer.from('%PDF-1.7\n%%EOF\n');
      jest
        .spyOn(formPdf, 'renderFormPdf')
        .mockResolvedValue({ bytes: pdf, sha256: sha256Hex(pdf) });
      const send = (i: number) =>
        complete(
          validBody({
            answers: {
              participant_name: 'Mia Chen',
              email: `mia${i}@example.com`,
              date: '2026-12-20',
            },
          }),
        ).expect(201);
      for (let i = 0; i < 30; i += 1) {
        await send(i);
      }

      const res = await send(30);

      expect(res.body).toEqual({ status: 'signed', emailed: false });
      expect(forms.signed).toHaveLength(31);
      expect(mailer.sentOf('documents.completed')).toHaveLength(30);
    });

    it('does not email the copy when the send limit cannot be checked, and keeps the signature', async () => {
      forms.failCopyEmailClaim = true;

      const res = await complete(validBody()).expect(201);

      expect(res.body).toEqual({ status: 'signed', emailed: false });
      expect(forms.signed).toHaveLength(1);
      expect(mailer.sent).toHaveLength(0);
    });

    it('renders Chinese text on the Chinese version', async () => {
      await complete(validBody({ lang: 'zh', version: 1 })).expect(201);

      const stored = storage.objects.get(forms.signed[0].signed_key!)!;
      const text = await pdftotext(stored.body);
      expect(text).toContain('我了解滑雪的风险。');
      expect(text).toContain('参与者签名');
    });

    it('accepts the optional guardian, witness, ID and initials boxes, filled or blank', async () => {
      await complete(validBody()).expect(201);
      await complete(
        validBody({
          answers: {
            participant_name: 'Leo Chen',
            email: 'mia.chen@example.com',
            date: '2026-12-20',
            id_number: 'A1234567',
            initials: 'LC',
            guardian_name: 'Mia Chen',
            witness_name: 'Sam Lee',
          },
          signatures: {
            participant_signature: png(),
            guardian_signature: png(),
            witness_signature: png(),
          },
        }),
      ).expect(201);

      expect(forms.signed[1].field_values).toMatchObject({
        id_number: 'A1234567',
        guardian_name: 'Mia Chen',
      });
    });

    it('files signatures under the customer with the same email, in any case, and never matches by name', async () => {
      const shopify = forms.seedCustomer({
        email: 'mia.chen@example.com',
        first_name: 'Mia',
        last_name: 'Chen',
        shopify_customer_id: 7001,
      });

      await complete(validBody()).expect(201);
      await complete(
        validBody({
          answers: {
            participant_name: 'Leo Chen',
            email: 'MIA.CHEN@example.com',
            date: '2026-12-20',
          },
        }),
      ).expect(201);
      await complete(
        validBody({
          answers: {
            participant_name: 'Mia Chen',
            email: 'other@example.com',
            date: '2026-12-20',
          },
        }),
      ).expect(201);

      expect(forms.signed.map((s) => s.subject_id)).toEqual([
        shopify.id,
        shopify.id,
        expect.not.stringMatching(shopify.id),
      ]);
      expect(forms.customers).toHaveLength(2);
      expect(forms.customers[0]).toMatchObject({ first_name: 'Mia' });
    });

    it('409s on a version that is no longer the newest published one', async () => {
      const res = await complete(validBody({ version: 1 })).expect(409);

      expect((res.body as { message: string }).message).toMatch(/reload/);
      expect(forms.signed).toHaveLength(0);
    });

    it('404s for an unknown or unpublished form', async () => {
      await request(app.getHttpServer())
        .post('/sign/forms/draft-only/complete')
        .send(validBody({ version: 1 }))
        .expect(404);
    });

    it.each([
      [
        'a missing required answer',
        { answers: { participant_name: 'Mia Chen', email: 'mia@example.com' } },
        /Date \(date\) is required/,
      ],
      [
        'a malformed email',
        {
          answers: {
            participant_name: 'Mia',
            email: 'not-an-email',
            date: '2026-12-20',
          },
        },
        /must be an email/,
      ],
      [
        'a malformed date',
        {
          answers: {
            participant_name: 'Mia',
            email: 'mia@example.com',
            date: '20/12/2026',
          },
        },
        /must be a date/,
      ],
      ['a missing participant signature', { signatures: {} }, /is required/],
      [
        'an answer for a field the form does not have',
        {
          answers: {
            participant_name: 'Mia',
            email: 'mia@example.com',
            date: '2026-12-20',
            age: '9',
          },
        },
        /Unknown answer age/,
      ],
      [
        'a signature that is not a PNG',
        { signatures: { participant_signature: 'data:image/png;base64,AAAA' } },
        /not a PNG/,
      ],
      [
        'a signature over 200 KB',
        {
          signatures: {
            participant_signature: png(signaturePng(400, 160, { noise: true })),
          },
        },
        /larger than 200 KB/,
      ],
      [
        'a 10,000 × 10,000 signature that compresses to 97 KB',
        {
          signatures: { participant_signature: png(blankPng(10_000, 10_000)) },
        },
        /is too large: at most 1200 pixels wide, 600 high/,
      ],
      [
        'a signature wider than 1200 pixels',
        { signatures: { participant_signature: png(blankPng(1201, 100)) } },
        /is too large: at most 1200 pixels wide, 600 high/,
      ],
      [
        'a signature taller than 600 pixels',
        { signatures: { participant_signature: png(blankPng(300, 601)) } },
        /is too large: at most 1200 pixels wide, 600 high/,
      ],
      [
        'a 1200 × 600 signature, over the total pixel budget',
        { signatures: { participant_signature: png(blankPng(1200, 600)) } },
        /is too large: at most 1200 pixels wide, 600 high/,
      ],
      [
        'an interlaced signature',
        {
          signatures: {
            participant_signature: png(blankPng(300, 100, { interlace: 1 })),
          },
        },
        /could not be used because it is interlaced/,
      ],
      [
        'a 16-bit signature',
        {
          signatures: {
            participant_signature: png(
              blankPng(300, 100, { bitDepth: 16, colorType: 6 }),
            ),
          },
        },
        /could not be used because it uses 16-bit colour, not 8-bit/,
      ],
      [
        'an animated signature',
        {
          signatures: {
            participant_signature: png(blankPng(300, 100, { animated: true })),
          },
        },
        /could not be used because it is animated/,
      ],
      [
        'a signature with an unknown critical chunk',
        {
          signatures: {
            participant_signature: png(
              assemblePng([
                IHDR,
                pngChunk('ABCD', Buffer.alloc(4)),
                IDAT,
                IEND,
              ]),
            ),
          },
        },
        /could not be used because it uses an image format we cannot read/,
      ],
      [
        'a signature with a truncated header',
        {
          signatures: {
            participant_signature: png(blankPng(300, 100).subarray(0, 20)),
          },
        },
        /not a PNG/,
      ],
      ['no consent', { consent: false }, /Agree to sign/],
    ])('400s for %s and stores nothing', async (_case, overrides, message) => {
      const res = await complete(validBody(overrides)).expect(400);

      expect((res.body as { message: string }).message).toMatch(message);
      expect(forms.signed).toHaveLength(0);
      expect(storage.objects.size).toBe(0);
      expect(mailer.sent).toHaveLength(0);
    });

    it('accepts the largest signature the signing site exports, 1000 × 600', async () => {
      const big = signaturePng(1000, 600);
      expect(big.length).toBeLessThan(150 * 1024);

      await complete(
        validBody({ signatures: { participant_signature: png(big) } }),
      ).expect(201);

      expect(forms.signed).toHaveLength(1);
    });

    it.each<[string, () => Buffer]>([
      ['a 10,000 × 10,000 signature', () => blankPng(10_000, 10_000)],
      ['a 1 × 1 header in front of a 10,000 × 10,000 image', repeatedHeader],
    ])('rejects %s without decoding it', async (label, build) => {
      const bomb = png(build());
      global.gc?.();
      const before = process.memoryUsage().rss;
      let peak = before;
      const sampler = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
      }, 5);

      await complete(
        validBody({ signatures: { participant_signature: bomb } }),
      ).expect(400);

      clearInterval(sampler);
      peak = Math.max(peak, process.memoryUsage().rss);
      console.log(
        `${label}: RSS +${((peak - before) / 1024 / 1024).toFixed(1)} MB`,
      );
      expect(peak - before).toBeLessThan(50 * 1024 * 1024);
      expect(storage.objects.size).toBe(0);
    });

    it.each<[string, () => Buffer]>([
      ['a 1 × 1 header in front of a 10,000 × 10,000 image', repeatedHeader],
      [
        'a second header after the image data',
        () => assemblePng([IHDR, IDAT, IHDR, IEND]),
      ],
      ['image data before the header', () => assemblePng([IDAT, IHDR, IEND])],
      [
        'trailing bytes after the end chunk',
        () => Buffer.concat([signaturePng(), Buffer.from('trailing')]),
      ],
      [
        'image data after the end chunk',
        () => assemblePng([IHDR, IDAT, IEND, IDAT]),
      ],
      ['no end chunk', () => assemblePng([IHDR, IDAT])],
      ['a truncated image data chunk', () => signaturePng().subarray(0, -20)],
      ['a chunk longer than the file', () => withIdatLength(0x7fffffff)],
      ['a chunk with a bad checksum', withBadCrc],
      [
        'a header smaller than its image data',
        () => assemblePng([pngHeader(300, 50), IDAT, IEND]),
      ],
      [
        'a header larger than its image data',
        () => assemblePng([pngHeader(300, 200), IDAT, IEND]),
      ],
      [
        'a 1 × 1 header over 10,000 × 10,000 image data',
        () =>
          assemblePng([
            pngHeader(1, 1, { colorType: 0 }),
            pngChunks(blankPng(10_000, 10_000))[1],
            IEND,
          ]),
      ],
    ])('400s for a signature with %s', async (_case, build) => {
      const res = await complete(
        validBody({ signatures: { participant_signature: png(build()) } }),
      ).expect(400);

      expect((res.body as { message: string }).message).toMatch(/not a PNG/);
      expect(forms.signed).toHaveLength(0);
      expect(storage.objects.size).toBe(0);
    });

    it.each(METADATA_CHUNKS)(
      'accepts a signature carrying %s and stamps it without that chunk',
      async (_type, chunk) => {
        const render = jest.spyOn(formPdf, 'renderFormPdf');

        await complete(
          validBody({
            signatures: {
              participant_signature: png(
                assemblePng([IHDR, chunk(), IDAT, IEND]),
              ),
            },
          }),
        ).expect(201);

        const stamped =
          render.mock.calls[0][0].signatures.participant_signature;
        expect(Buffer.from(stamped)).toEqual(signaturePng());
        expect(forms.signed).toHaveLength(1);
      },
    );

    it('accepts a signature carrying a compressed text bomb without decoding it', async () => {
      const bomb = png(
        assemblePng([IHDR, METADATA_CHUNKS[6][1](), IDAT, IEND]),
      );
      global.gc?.();
      const before = process.memoryUsage().rss;
      let peak = before;
      const sampler = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
      }, 5);

      await complete(
        validBody({ signatures: { participant_signature: bomb } }),
      ).expect(201);

      clearInterval(sampler);
      peak = Math.max(peak, process.memoryUsage().rss);
      expect(peak - before).toBeLessThan(50 * 1024 * 1024);
      expect(forms.signed).toHaveLength(1);
    });

    it.each([
      ['Safari on an iPhone', 'webkit-signature.png'],
      ['Safari on a Display P3 canvas', 'webkit-display-p3-signature.png'],
    ])(
      'accepts a signature exported by %s and stamps only its image data',
      async (_browser, name) => {
        const render = jest.spyOn(formPdf, 'renderFormPdf');
        const safari = fixture(name)();
        expect(pngChunks(safari).length).toBeGreaterThan(3);

        await complete(
          validBody({ signatures: { participant_signature: png(safari) } }),
        ).expect(201);

        const stamped = Buffer.from(
          render.mock.calls[0][0].signatures.participant_signature,
        );
        expect(
          pngChunks(stamped).map((c) => c.toString('latin1', 4, 8)),
        ).toEqual(['IHDR', 'IDAT', 'IEND']);
        expect(storage.objects.size).toBe(1);
      },
    );

    it('accepts a signature exported by Chromium on the signing site', async () => {
      await complete(
        validBody({
          signatures: { participant_signature: png(chromiumSignature()) },
        }),
      ).expect(201);

      expect(forms.signed).toHaveLength(1);
      expect(storage.objects.size).toBe(1);
    });

    it('removes the stored PDF when the signature cannot be recorded', async () => {
      forms.failInsert = true;

      await complete(validBody()).expect(500);

      expect(storage.objects.size).toBe(0);
      expect(storage.deleted).toHaveLength(1);
      expect(mailer.sent).toHaveLength(0);
    });
  });

  describe('personal waiver links', () => {
    const INSTRUCTOR_ID = randomUUID();
    const CODE = 'abcdefghjk23';
    let errors: jest.SpyInstance;
    const completeWaiver = (body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`/sign/forms/${CLUB_WAIVER_SLUG}/complete`)
        .set('fly-client-ip', nextIp())
        .send(body);

    beforeEach(() => {
      forms.seedForm(CLUB_WAIVER_SLUG, [
        formVersion(randomUUID(), 'en', 1),
        formVersion(randomUUID(), 'en', 2),
      ]);
      forms.instructorCodes.set(CODE, INSTRUCTOR_ID);
      errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });

    it("links the signature to the instructor with the participant's typed name", async () => {
      const res = await completeWaiver(
        validBody({
          instructorCode: ` ${CODE.toUpperCase()} `,
          answers: {
            participant_name: 'Leo Chen',
            email: 'parent@example.com',
            date: '2026-12-20',
            guardian_name: 'Mia Chen',
          },
          signatures: {
            participant_signature: png(),
            guardian_signature: png(),
          },
        }),
      ).expect(201);

      expect(res.body).toEqual({ status: 'signed', emailed: true });
      expect(forms.links).toEqual([
        {
          assignmentId: forms.signed[0].id,
          instructorId: INSTRUCTOR_ID,
          studentName: 'Leo Chen',
        },
      ]);
    });

    it.each<[string, unknown]>([
      ['an unknown code', 'zzzzzzzzzzzz'],
      ['a malformed code', 'not a code'],
      ['an instructor id', INSTRUCTOR_ID],
      ['a number', 12],
      ['an object', { code: CODE }],
      ['null', null],
    ])(
      'signs with %s exactly as without one',
      async (_case, instructorCode) => {
        const res = await completeWaiver(validBody({ instructorCode })).expect(
          201,
        );

        expect(res.body).toEqual({ status: 'signed', emailed: true });
        expect(forms.signed).toHaveLength(1);
        expect(forms.links).toEqual([]);
        expect(errors).not.toHaveBeenCalled();
      },
    );

    it('does not look up a code that cannot be one', async () => {
      await completeWaiver(validBody({ instructorCode: 'not a code' })).expect(
        201,
      );
      await completeWaiver(validBody()).expect(201);

      expect(forms.linkCalls).toEqual([]);
    });

    it('keeps the signature and logs when the link cannot be saved', async () => {
      forms.failLink = true;

      const res = await completeWaiver(
        validBody({ instructorCode: CODE }),
      ).expect(201);

      expect(res.body).toEqual({ status: 'signed', emailed: true });
      expect(forms.signed).toHaveLength(1);
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining(
          `Linking form assignment ${forms.signed[0].id} to an instructor failed`,
        ),
      );
    });

    it.each([
      ['another form', SLUG],
      ['the club waiver under another name', 'club-waiver'],
    ])('signs %s with a valid code without linking it', async (_case, slug) => {
      if (slug !== SLUG) {
        forms.seedForm(slug, [formVersion(randomUUID(), 'en', 2)]);
      }
      const res = await request(app.getHttpServer())
        .post(`/sign/forms/${slug}/complete`)
        .set('fly-client-ip', nextIp())
        .send(validBody({ instructorCode: CODE }))
        .expect(201);

      expect(res.body).toEqual({ status: 'signed', emailed: true });
      expect(forms.signed).toHaveLength(1);
      expect(forms.linkCalls).toEqual([]);
    });

    it('does not link a signature that failed', async () => {
      await completeWaiver(
        validBody({ instructorCode: CODE, consent: false }),
      ).expect(400);

      expect(forms.linkCalls).toEqual([]);
    });
  });

  describe('throttling', () => {
    it('429s the 11th signature a minute from one IP, other IPs unaffected', async () => {
      const ip = '198.51.100.7';
      for (let i = 0; i < 10; i += 1) {
        await complete(validBody({ version: 1 }), ip).expect(409);
      }
      await complete(validBody({ version: 1 }), ip).expect(429);
      await complete(validBody({ version: 1 }), '198.51.100.8').expect(409);
    });

    it('429s the 31st form read a minute from one IP', async () => {
      const ip = '198.51.100.9';
      for (let i = 0; i < 30; i += 1) {
        await get(`/sign/forms/${SLUG}`, ip).expect(200);
      }
      await get(`/sign/forms/${SLUG}`, ip).expect(429);
    });

    it('429s the 31st original PDF link a minute from one IP, as JSON too', async () => {
      const ip = '198.51.100.10';
      for (let i = 0; i < 30; i += 1) {
        await get(`/sign/forms/${SLUG}/original?format=json`, ip).expect(404);
      }
      await get(`/sign/forms/${SLUG}/original?format=json`, ip).expect(429);
    });
  });

  describe('a form with its own fields', () => {
    const RENTAL = 'equipment-rental';
    const fields: FormField[] = [
      { key: 'renter', type: 'full_name', label: 'Renter', required: true },
      { key: 'backup_email', type: 'email', label: 'Backup', required: false },
      { key: 'contact_email', type: 'email', label: 'Email', required: true },
      {
        key: 'helmet_ok',
        type: 'checkbox',
        label: 'Helmet OK',
        required: true,
      },
      {
        key: 'photos_ok',
        type: 'checkbox',
        label: 'Photos OK',
        required: false,
      },
      {
        key: 'renter_initials',
        type: 'initials',
        label: 'Initials',
        required: true,
      },
      { key: 'board_size', type: 'text', label: 'Board size', required: false },
      { key: 'return_on', type: 'date', label: 'Return date', required: true },
      {
        key: 'renter_sig',
        type: 'signature',
        label: 'Signature',
        required: true,
      },
    ];
    const body = (overrides: Record<string, unknown> = {}) => ({
      lang: 'en',
      version: 1,
      consent: true,
      answers: {
        renter: 'Ana Lima',
        backup_email: 'Other@Example.com',
        contact_email: 'Ana@Example.com',
        helmet_ok: true,
        board_size: '154',
        return_on: '2027-01-03',
      },
      signatures: { renter_initials: png(), renter_sig: png() },
      ...overrides,
    });
    const sign = (payload: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(`/sign/forms/${RENTAL}/complete`)
        .set('fly-client-ip', nextIp())
        .send(payload);

    beforeEach(() => {
      forms.seedForm(RENTAL, [
        formVersion(randomUUID(), 'en', 1, {
          title: 'Equipment rental',
          body_markdown: 'Return the board in good shape.',
          body_sha256: sha256Hex(
            Buffer.from('Return the board in good shape.', 'utf8'),
          ),
          fields,
        }),
      ]);
    });

    it('stores answers under the form keys and takes the signer from the first required name and email', async () => {
      await sign(body()).expect(201);

      const [signed] = forms.signed;
      expect(signed).toMatchObject({
        signer_name: 'Ana Lima',
        signer_email: 'ana@example.com',
        field_values: {
          renter: 'Ana Lima',
          backup_email: 'other@example.com',
          contact_email: 'ana@example.com',
          helmet_ok: true,
          board_size: '154',
          return_on: '2027-01-03',
        },
      });
      expect(forms.customers[0]).toMatchObject({
        email: 'ana@example.com',
        first_name: 'Ana',
        last_name: 'Lima',
      });
      const text = (
        await pdftotext(storage.objects.get(signed.signed_key!)!.body)
      ).replace(/\s+/g, ' ');
      expect(text).toContain('Helmet OK Yes');
      expect(text).toContain('Photos OK —');
      expect(text).toContain('Return date 2027-01-03');
    });

    it('links a club waiver without a participant name under the signer name', async () => {
      forms.instructorCodes.set('abcdefghjk23', 'instructor-1');
      forms.seedForm(CLUB_WAIVER_SLUG, [
        formVersion(randomUUID(), 'en', 1, { fields }),
      ]);

      await request(app.getHttpServer())
        .post(`/sign/forms/${CLUB_WAIVER_SLUG}/complete`)
        .set('fly-client-ip', nextIp())
        .send(body({ instructorCode: 'abcdefghjk23' }))
        .expect(201);

      expect(forms.links).toEqual([
        expect.objectContaining({ studentName: 'Ana Lima' }),
      ]);
    });

    it.each([
      [
        'a required box left unchecked',
        { answers: { ...body().answers, helmet_ok: false } },
        'Field Helmet OK (helmet_ok) must be checked',
      ],
      [
        'a box sent as text',
        { answers: { ...body().answers, helmet_ok: 'yes' } },
        'Field Helmet OK (helmet_ok) must be true or false',
      ],
      [
        'initials sent as an answer',
        { answers: { ...body().answers, renter_initials: 'AL' } },
        'Unknown answer renter_initials',
      ],
      [
        'missing initials',
        { signatures: { renter_sig: png() } },
        'Signature Initials (renter_initials) is required',
      ],
      [
        'a box sent as a signature',
        { signatures: { ...body().signatures, helmet_ok: png() } },
        'Unknown signature helmet_ok',
      ],
    ])('400s %s', async (_case, overrides, message) => {
      const res = await sign(body(overrides)).expect(400);

      expect((res.body as { message: string }).message).toBe(message);
      expect(forms.signed).toHaveLength(0);
    });
  });
});
