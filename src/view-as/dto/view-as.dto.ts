import { IsIn, IsOptional, IsUUID } from 'class-validator';

export class StartViewAsDto {
  @IsUUID()
  instructorId!: string;
}

export class ViewAsAllowedQueryDto {
  @IsOptional()
  @IsUUID()
  instructorId?: string;
}

export class EndViewAsQueryDto {
  @IsOptional()
  @IsIn(['exit', 'signed_out', 'expired'])
  reason?: 'exit' | 'signed_out' | 'expired';
}
