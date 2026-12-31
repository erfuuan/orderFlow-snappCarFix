import { Controller, Get, Query } from '@nestjs/common';
import { DashboardService } from './dashboard.service.js';
import { ApiDashboard, ApiDashboardOverview } from './dashboard.swagger.js';
import { DashboardOverviewQueryDto } from './dto/dashboard-overview-query.dto.js';

@ApiDashboard()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('overview')
  @ApiDashboardOverview()
  getOverview(@Query() query: DashboardOverviewQueryDto) {
    return this.dashboardService.getOverview(query);
  }
}
