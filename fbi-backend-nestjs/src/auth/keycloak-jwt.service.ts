import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import jwksRsa, { JwksClient } from 'jwks-rsa';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { KeycloakConfig } from '../config/configuration';

interface KeycloakTokenPayload extends jwt.JwtPayload {
  sub?: string;
  preferred_username?: string;
  email?: string;
  realm_access?: {
    roles?: string[];
  };
}

@Injectable()
export class KeycloakJwtService {
  private readonly logger = new Logger(KeycloakJwtService.name);
  private readonly jwksClient: JwksClient;

  constructor(private readonly configService: ConfigService) {
    const kc = this.configService.get<KeycloakConfig>('keycloak')!;
    const jwksUri = `${kc.authority}/protocol/openid-connect/certs`;
    this.logger.log(`Keycloak JWKS URI: ${jwksUri}`);

    this.jwksClient = jwksRsa({
      jwksUri,
      cache: true,
      cacheMaxEntries: 5,
      cacheMaxAge: 10 * 60 * 1000, // 10 min
      rateLimit: true,
      jwksRequestsPerMinute: 10,
    });
  }

  async verifyToken(token: string): Promise<AuthenticatedUser> {
    if (!token) {
      throw new UnauthorizedException('Token lipsă.');
    }

    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded === 'string' || !decoded.header?.kid) {
      throw new UnauthorizedException('Token invalid.');
    }

    let signingKey: string;
    try {
      const key = await this.jwksClient.getSigningKey(decoded.header.kid);
      signingKey = key.getPublicKey();
    } catch (err) {
      this.logger.warn(
        `Nu am putut obține cheia JWKS pentru kid=${decoded.header.kid}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new UnauthorizedException('Token invalid sau cheie necunoscută.');
    }

    try {
      // La fel ca in .NET: validam semnatura si expirarea (clockTolerance: 0),
      // dar sarim peste issuer/audience (Docker vs localhost hostnames).
      const payload = jwt.verify(token, signingKey, {
        algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512'],
        clockTolerance: 0,
      }) as KeycloakTokenPayload;

      if (!payload.sub) {
        throw new UnauthorizedException(
          'Utilizatorul nu a putut fi identificat.',
        );
      }

      const roles = Array.isArray(payload.realm_access?.roles)
        ? payload.realm_access.roles.filter(
            (r): r is string => typeof r === 'string',
          )
        : [];

      return {
        sub: payload.sub,
        preferredUsername: payload.preferred_username ?? '',
        email: payload.email,
        roles,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Token expirat sau invalid.');
    }
  }
}
