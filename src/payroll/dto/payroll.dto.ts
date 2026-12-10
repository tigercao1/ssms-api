import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  NotEquals,
} from 'class-validator';

export const MAX_ADJUSTMENT = 1_000_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = '$property must be a date in YYYY-MM-DD format';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class ListPayrollPeriodsQueryDto {
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  @IsISO8601({ strict: true })
  around?: string;
}

export class UpdatePayrollSettingsDto {
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  @IsISO8601({ strict: true })
  anchorDate!: string;
}

export class CreatePayrollAdjustmentDto {
  @IsUUID()
  instructorId!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description!: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @NotEquals(0)
  @Min(-MAX_ADJUSTMENT)
  @Max(MAX_ADJUSTMENT)
  amount!: number;

  @IsOptional()
  @Transform(upper)
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3-letter code' })
  currency?: string;
}

export class FinalizePayrollPeriodDto {
  @IsOptional()
  @IsBoolean()
  acceptZeroRate?: boolean;

  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  @IsISO8601({ strict: true })
  paidOn?: string;
}

export class UpdatePayrollPeriodDto {
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  @IsISO8601({ strict: true })
  paidOn!: string;
}

export class ExportPayrollQueryDto {
  @IsOptional()
  @IsIn(['0', '1'])
  detail?: '0' | '1';
}

export const STATEMENT_PERIODS_MAX = 26;

const toIdList = ({ value }: { value: unknown }) => [
  ...new Set(
    (Array.isArray(value) ? value : [value])
      .flatMap((v): unknown[] => (typeof v === 'string' ? v.split(',') : [v]))
      .map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v))
      .filter((v) => v !== '' && v !== undefined),
  ),
];

export class EarningsStatementQueryDto {
  @Transform(toIdList)
  @ArrayMinSize(1)
  @ArrayMaxSize(STATEMENT_PERIODS_MAX)
  @IsUUID('all', { each: true })
  periods!: string[];
}
