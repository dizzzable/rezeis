import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { AdminAddOnCreateDto, AdminAddOnUpdateDto } from '../dto/admin-add-on.dto';
import { ReorderAddOnsDto } from '../dto/reorder-add-ons.dto';
import { AddOnsService, AddOnInterface } from '../services/add-ons.service';

@Controller('admin/add-ons')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('add_ons', 'view')
export class AdminAddOnsController {
  public constructor(private readonly addOnsService: AddOnsService) {}

  @Get()
  public list(): Promise<readonly AddOnInterface[]> {
    return this.addOnsService.listAll();
  }

  @Post()
  @RequirePermission('add_ons', 'create')
  public create(@Body() body: AdminAddOnCreateDto): Promise<AddOnInterface> {
    return this.addOnsService.create(body);
  }

  // Declared BEFORE the `:id` routes so the literal `reorder` path is matched
  // ahead of the `:id` param (otherwise Nest would treat "reorder" as an id).
  @Patch('reorder')
  @RequirePermission('add_ons', 'edit')
  public reorder(@Body() body: ReorderAddOnsDto): Promise<readonly AddOnInterface[]> {
    return this.addOnsService.reorder(body.orderedIds);
  }

  @Patch(':id')
  @RequirePermission('add_ons', 'edit')
  public update(@Param('id') id: string, @Body() body: AdminAddOnUpdateDto): Promise<AddOnInterface> {
    return this.addOnsService.update(id, body);
  }

  @Post(':id/archive')
  @RequirePermission('add_ons', 'edit')
  public archive(@Param('id') id: string): Promise<AddOnInterface> {
    return this.addOnsService.archive(id);
  }

  @Delete(':id')
  @RequirePermission('add_ons', 'delete')
  public async delete(@Param('id') id: string): Promise<{ deleted: true }> {
    await this.addOnsService.delete(id);
    return { deleted: true };
  }
}
