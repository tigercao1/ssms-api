import { IsOptional, IsUUID } from 'class-validator';

export class StartViewAsDto {
  @IsUUID()
  instructorId!: string;
}

export class ViewAsAllowedQueryDto {
  @IsOptional()
  @IsUUID()
  instructorId?: string;
}
