import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { Roles } from './common/decorators/roles.decorator';
import { Role } from './common/enums/role.enum';

@ApiTags('System')
@Controller()
export class AppController {
  @Get()
  getRoot(): string {
    return 'api nestjs by silviu';
  }

  @Get('health')
  health(): string {
    return 'ok';
  }

  @Get('public-data')
  publicData(): string {
    return 'Endpoint public OK';
  }

  @Get('secure-data')
  @ApiBearerAuth('Bearer')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  secureData(): string {
    return 'Ai acces la endpoint securizat';
  }
}
