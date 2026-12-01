import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiResponse } from '../common/dto/api-response.dto';
import {
  normalizePaginatedQuery,
  PaginatedQueryDto,
} from '../common/dto/paginated-query.dto';
import { PaginatedResponse } from '../common/dto/paginated-response.dto';
import { Role } from '../common/enums/role.enum';
import {
  DashboardStatsDto,
  GetAliasesDto,
  LocationReportDto,
  OperationStatusDto,
  ReportDto,
  ReportLocationRequestDto,
  WantedPersonDetailDto,
  WantedPersonSummaryDto,
} from './dto/wanted-persons.dto';
import { WantedPersonsService } from './wanted-persons.service';

@ApiTags('FbiWanted')
@ApiBearerAuth('Bearer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('api/FbiWanted')
export class WantedPersonsController {
  constructor(private readonly service: WantedPersonsService) {}

  @Get()
  @Roles(Role.USER, Role.ADMIN)
  async getAll(
    @Query() query: PaginatedQueryDto,
  ): Promise<ApiResponse<PaginatedResponse<WantedPersonSummaryDto>>> {
    const parsed = normalizePaginatedQuery(query as Record<string, any>);
    const data = await this.service.getAll(parsed);
    return ApiResponse.success(data);
  }

  @Get('saved')
  @Roles(Role.USER, Role.ADMIN)
  async getSavedWantedPersons(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginatedQueryDto,
  ): Promise<ApiResponse<PaginatedResponse<WantedPersonSummaryDto>>> {
    if (!user?.sub) {
      throw new UnauthorizedException('Utilizatorul nu a putut fi identificat.');
    }
    const parsed = normalizePaginatedQuery(query as Record<string, any>);
    const data = await this.service.getAllSaved(parsed, user.sub);
    return ApiResponse.success(data);
  }

  @Post('report-location')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.USER, Role.ADMIN)
  async reportLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ReportLocationRequestDto,
  ): Promise<ApiResponse<OperationStatusDto>> {
    if (!user?.sub) {
      throw new UnauthorizedException('Utilizatorul nu a putut fi identificat.');
    }
    const result = await this.service.reportLocation(
      dto,
      user.sub,
      user.preferredUsername || 'unknown',
    );
    return ApiResponse.success(result);
  }

  @Get('stats')
  @Roles(Role.ADMIN)
  async generateStats(): Promise<ApiResponse<DashboardStatsDto>> {
    const stats = await this.service.generateStats();
    return ApiResponse.success(stats);
  }

  @Get('reports')
  @Roles(Role.ADMIN)
  async getAllReports(
    @Query() query: PaginatedQueryDto,
  ): Promise<ApiResponse<PaginatedResponse<ReportDto>>> {
    const parsed = normalizePaginatedQuery(query as Record<string, any>);
    const reports = await this.service.getAllReports(parsed);
    return ApiResponse.success(reports);
  }

  @Get('aliases')
  @Roles(Role.ADMIN)
  async getAllAliases(): Promise<ApiResponse<GetAliasesDto[]>> {
    const aliases = await this.service.getAllAliases();
    return ApiResponse.success(aliases);
  }

  @Get(':id/sightings')
  @Roles(Role.USER, Role.ADMIN)
  async getSightings(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ApiResponse<LocationReportDto[]>> {
    const sightings = await this.service.getSightings(id);
    return ApiResponse.success(sightings);
  }

  @Get(':id/dossier')
  @Roles(Role.USER, Role.ADMIN)
  async downloadDossier(
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ): Promise<void> {
    const dossier = await this.service.downloadDossier(id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${dossier.fileName}"`,
      'Content-Length': dossier.bytes.length,
    });
    res.send(dossier.bytes);
  }

  @Get(':id')
  @Roles(Role.USER, Role.ADMIN)
  async getById(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ApiResponse<WantedPersonDetailDto>> {
    const person = await this.service.getById(id);
    return ApiResponse.success(person);
  }

  @Post(':personId/:save')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.USER, Role.ADMIN)
  async saveFavourite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('personId', ParseIntPipe) personId: number,
    @Param('save') saveRaw: string,
  ): Promise<ApiResponse<OperationStatusDto>> {
    if (!user?.sub) {
      throw new UnauthorizedException('Utilizatorul nu a putut fi identificat.');
    }

    const normalized = saveRaw.trim().toLowerCase();
    if (normalized !== 'true' && normalized !== 'false') {
      throw new BadRequestException(
        'Parametrul "save" trebuie să fie true sau false.',
      );
    }

    const result = await this.service.savePersonToFavourite(
      personId,
      user.preferredUsername || 'unknown',
      user.sub,
      normalized === 'true',
    );
    return ApiResponse.success(result);
  }
}
