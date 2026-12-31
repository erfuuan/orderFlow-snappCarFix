import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsIn, IsOptional } from 'class-validator';

export const DASHBOARD_PERIODS = ['7d', '30d', '90d'] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

export class DashboardOverviewQueryDto {
  @ApiPropertyOptional({
    enum: DASHBOARD_PERIODS,
    default: '7d',
    description: 'Predefined Asia/Tehran calendar-day window. Ignored only when omitted. Cannot be combined with from/to.',
    example: '7d',
  })
  @IsOptional()
  @IsIn(DASHBOARD_PERIODS)
  period?: DashboardPeriod;

  @ApiPropertyOptional({
    description:
      'Inclusive start of a custom range. Date-only values are interpreted as 00:00 Asia/Tehran. Must be sent together with to.',
    example: '2026-12-24',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Exclusive end of a custom range. Date-only values are interpreted as 00:00 Asia/Tehran. Must be sent together with from.',
    example: '2026-12-31',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
