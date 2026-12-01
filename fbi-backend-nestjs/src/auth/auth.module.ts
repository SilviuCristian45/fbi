import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { KeycloakJwtService } from './keycloak-jwt.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, KeycloakJwtService, JwtAuthGuard, RolesGuard],
  exports: [AuthService, KeycloakJwtService, JwtAuthGuard, RolesGuard],
})
export class AuthModule {}
