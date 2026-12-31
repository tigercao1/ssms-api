import type { FormAnswers } from './form-answers';

export const WAIVER_CODE = /^[a-km-np-z2-9]{12}$/;
export const PARTICIPANT_NAME_KEY = 'participant_name';

export function waiverCodeOf(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const code = raw.trim().toLowerCase();
  return WAIVER_CODE.test(code) ? code : null;
}

export function studentNameOf(answers: FormAnswers): string {
  const participant = answers.values[PARTICIPANT_NAME_KEY];
  return typeof participant === 'string' && participant !== ''
    ? participant
    : answers.signerName;
}
