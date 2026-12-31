export const INSTRUCTOR_TYPES = ['affiliated', 'non_affiliated'] as const;
export type InstructorType = (typeof INSTRUCTOR_TYPES)[number];

export const NON_AFFILIATED_REASON = 'non_affiliated';

export function isNonAffiliated(row: { instructor_type: string }): boolean {
  return row.instructor_type === 'non_affiliated';
}

export function instructorTypeFromMetadata(
  metadata: Record<string, unknown> | undefined,
): InstructorType {
  return metadata?.instructor_type === 'non_affiliated'
    ? 'non_affiliated'
    : 'affiliated';
}
