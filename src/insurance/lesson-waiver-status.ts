import { torontoToday } from '../documents/certification-validity';
import {
  WAIVER_YEAR_START_DAY,
  WAIVER_YEAR_START_MONTH,
} from '../documents/waiver-year';

export type LessonWaiverStatus =
  | 'signed'
  | 'signed_after_lesson'
  | 'needs_resign'
  | 'waiting'
  | 'confirmed_by_instructor';

export interface LessonWaiver {
  status: LessonWaiverStatus;
  signedAt: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function waiverYearFirstDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const started =
    month > WAIVER_YEAR_START_MONTH ||
    (month === WAIVER_YEAR_START_MONTH && day >= WAIVER_YEAR_START_DAY);
  const start = started ? year : year - 1;
  return `${start}-${pad(WAIVER_YEAR_START_MONTH)}-${pad(WAIVER_YEAR_START_DAY)}`;
}

export function lessonWaiver(
  signatures: readonly string[],
  lessonDate: string,
): LessonWaiver {
  const yearStart = waiverYearFirstDay(lessonDate);
  const signed = signatures
    .map((at) => ({ at, day: torontoToday(new Date(at)) }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const valid = signed.filter(
    (s) => s.day >= yearStart && s.day <= lessonDate,
  );
  if (valid.length > 0) {
    return { status: 'signed', signedAt: valid[valid.length - 1].at };
  }
  const after = signed.find((s) => s.day > lessonDate);
  if (after) {
    return { status: 'signed_after_lesson', signedAt: after.at };
  }
  if (signed.length > 0) {
    return { status: 'needs_resign', signedAt: signed[signed.length - 1].at };
  }
  return { status: 'waiting', signedAt: null };
}

export function coversLesson(status: LessonWaiverStatus): boolean {
  return status === 'signed' || status === 'confirmed_by_instructor';
}
