import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  SetLogLevelDto,
  SystemLogFileTailQueryDto,
  SystemLogsQueryDto,
} from '../dto/system-logs.dto';
import { SystemLogsService } from '../services/system-logs.service';

@ApiTags('admin/system-logs')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@Controller('admin/system-logs')
export class AdminSystemLogsController {
  public constructor(private readonly systemLogsService: SystemLogsService) {}

  @Get()
  @RequirePermission('system_logs', 'view')
  @ApiOperation({ summary: 'Returns recent log lines, supports cursor (`afterId`) for live tailing' })
  public list(@Query() query: SystemLogsQueryDto) {
    return this.systemLogsService.getLogs({
      limit: query.limit,
      afterId: query.afterId,
      level: query.level,
      context: query.context,
      search: query.search,
    });
  }

  @Get('level')
  @RequirePermission('system_logs', 'view')
  @ApiOperation({ summary: 'Returns the current log level' })
  public getLevel() {
    return { level: this.systemLogsService.getLogLevel() };
  }

  /**
   * Download the currently filtered lines as a `.log` file.
   *
   * The audit page has had an export since it was built (`audit:export`); the
   * log page had only "Clear", so the operator diagnosing something could not
   * take the lines away with them. `system_logs:view` — the same read the page
   * already does, only written to a file.
   */
  @Get('export')
  @RequirePermission('system_logs', 'view')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="rezeis-system-logs.log"')
  @ApiOperation({ summary: 'Downloads the filtered log lines as a text file' })
  public export(@Query() query: SystemLogsQueryDto): string {
    return this.systemLogsService.exportText({
      afterId: query.afterId,
      level: query.level,
      context: query.context,
      search: query.search,
    });
  }

  /**
   * The shared on-disk log, which also carries the WORKER's lines.
   *
   * The page's ring buffer only ever holds this process's lines: the worker is
   * a separate container with its own buffer, unreachable from the API. Both
   * write this file on the `rezeis-data` volume, so this is the one place the
   * worker's log can be read without `docker logs`.
   */
  @Get('file')
  @RequirePermission('system_logs', 'view')
  @ApiOperation({ summary: 'Tail of the shared log file (API + worker)' })
  public async fileTail(@Query() query: SystemLogFileTailQueryDto) {
    return this.systemLogsService.getLogFileTail(query.lines ?? 200);
  }

  @Patch('level')
  @RequirePermission('system_logs', 'edit')
  @ApiOperation({ summary: 'Changes the active log level at runtime' })
  public setLevel(@Body() dto: SetLogLevelDto) {
    this.systemLogsService.setLogLevel(dto.level);
    return { level: this.systemLogsService.getLogLevel() };
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('system_logs', 'delete')
  @ApiOperation({ summary: 'Clears the in-memory log buffer' })
  public clear() {
    this.systemLogsService.clearLogs();
  }
}
