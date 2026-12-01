import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiResponse } from '../common/dto/api-response.dto';
import {
  normalizePaginatedQuery,
  PaginatedQueryDto,
} from '../common/dto/paginated-query.dto';
import { PaginatedResponse } from '../common/dto/paginated-response.dto';
import { Role } from '../common/enums/role.enum';
import { AuthService } from './auth.service';
import {
  LoginRequestDto,
  LoginResponseDto,
  RegisterRequestDto,
  UserResponseDto,
} from './dto/auth.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';

@ApiTags('Auth')
@Controller('api/Auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() request: LoginRequestDto,
  ): Promise<ApiResponse<LoginResponseDto>> {
    return this.authService.login(request);
  }

  @Post('register')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('Bearer')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  async register(
    @Body() request: RegisterRequestDto,
  ): Promise<ApiResponse<string>> {
    const message = await this.authService.register(request);
    return ApiResponse.success(message);
  }

  @Get('users')
  @ApiBearerAuth('Bearer')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  async getAllUsers(
    @Query() query: PaginatedQueryDto,
  ): Promise<ApiResponse<PaginatedResponse<UserResponseDto>>> {
    const parsed = normalizePaginatedQuery(query as Record<string, any>);
    const users = await this.authService.getAllUsers(parsed);
    return ApiResponse.success(users);
  }
}
