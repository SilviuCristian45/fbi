import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiResponse } from '../common/dto/api-response.dto';
import { Role } from '../common/enums/role.enum';
import { GetUserLocationDto, SetUserLocationRequestDto } from './dto/users.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth('Bearer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('api/Users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @Roles(Role.USER, Role.ADMIN)
  async getUserLocation(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<GetUserLocationDto | null>> {
    if (!user?.sub) {
      throw new UnauthorizedException('Utilizatorul nu a putut fi identificat.');
    }
    const location = await this.usersService.getUserLocation(user.sub);
    return ApiResponse.success(location);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Roles(Role.USER, Role.ADMIN)
  async setUserLocation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetUserLocationRequestDto,
  ): Promise<ApiResponse<string>> {
    if (!user?.sub) {
      throw new UnauthorizedException('Utilizatorul nu a putut fi identificat.');
    }
    await this.usersService.setUserLocation(user.sub, dto);
    return ApiResponse.success('locatie trimisa cu succes');
  }
}
