import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiResponse } from '../common/dto/api-response.dto';
import { ParsedPaginatedQuery } from '../common/dto/paginated-query.dto';
import { PaginatedResponse } from '../common/dto/paginated-response.dto';
import { Role } from '../common/enums/role.enum';
import { KeycloakConfig } from '../config/configuration';
import {
  LoginRequestDto,
  LoginResponseDto,
  RegisterRequestDto,
  UserResponseDto,
} from './dto/auth.dto';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface KeycloakRoleRep {
  id: string;
  name: string;
  composite?: boolean;
  clientRole?: boolean;
  containerId?: string;
}

interface KeycloakUserRep {
  id: string;
  username?: string;
  email?: string;
}

const LOGIN_UNAVAILABLE_MESSAGE =
  'Autentificarea nu este disponibilă momentan. Încearcă din nou mai târziu.';
const USERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minute
const VALID_ROLES = new Set<string>(Object.values(Role));

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly kc: KeycloakConfig;
  private readonly usersCache = new Map<
    string,
    CacheEntry<PaginatedResponse<UserResponseDto>>
  >();

  constructor(private readonly configService: ConfigService) {
    this.kc = this.configService.get<KeycloakConfig>('keycloak')!;
  }

  async login(
    request: LoginRequestDto,
  ): Promise<ApiResponse<LoginResponseDto>> {
    const params = new URLSearchParams({
      grant_type: 'password',
      client_id: this.kc.clientId,
      client_secret: this.kc.clientSecret,
      username: request.username,
      password: request.password,
    });

    let response: Response;
    try {
      response = await fetch(this.kc.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });
    } catch (err) {
      this.logger.error(
        `Login: identity provider indisponibil (${this.kc.tokenUrl}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new BadRequestException(
        ApiResponse.error(LOGIN_UNAVAILABLE_MESSAGE),
      );
    }

    if (!response.ok) {
      const errorContent = await response.text();
      this.logger.warn(
        `Login eșuat pentru ${request.username}: ${response.status} ${errorContent}`,
      );
      throw new BadRequestException(
        ApiResponse.error(this.mapLoginError(errorContent)),
      );
    }

    const tokenData = (await response.json()) as Partial<LoginResponseDto> | null;
    if (!tokenData?.access_token) {
      throw new BadRequestException(
        ApiResponse.error('Răspuns invalid de la server.'),
      );
    }

    return ApiResponse.success({
      access_token: tokenData.access_token,
      expires_in: tokenData.expires_in ?? 0,
      refresh_token: tokenData.refresh_token ?? '',
      token_type: tokenData.token_type ?? 'Bearer',
    });
  }

  async register(request: RegisterRequestDto): Promise<string> {
    const adminToken = await this.getServiceAccountToken();
    const adminBase = `${this.kc.url}/admin/realms/${encodeURIComponent(
      this.kc.realm,
    )}`;

    // 1. Verificam rolul cerut in realm
    const rolesRes = await fetch(`${adminBase}/roles`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (!rolesRes.ok) {
      throw new BadRequestException(
        `Nu s-au putut citi rolurile din Keycloak (${rolesRes.status})`,
      );
    }
    const allRoles = (await rolesRes.json()) as KeycloakRoleRep[];
    const targetRole = allRoles.find((r) => r.name === request.role);
    if (!targetRole) {
      throw new BadRequestException(`Rolul ${request.role} nu este setat`);
    }

    // 2. Cream utilizatorul in Keycloak
    const createRes = await fetch(`${adminBase}/users`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: request.username,
        email: request.email,
        firstName: 'Ion',
        lastName: 'Popescu',
        enabled: true,
        emailVerified: false,
        credentials: [
          {
            type: 'password',
            value: request.password,
            temporary: false,
          },
        ],
      }),
    });

    if (createRes.status !== 201) {
      const errorBody = await createRes.text();
      throw new BadRequestException(
        `Eroare Keycloak (${createRes.status}): ${errorBody}`,
      );
    }

    const locationHeader = createRes.headers.get('location');
    if (!locationHeader) {
      throw new BadRequestException(
        'Location header lipsă în răspunsul Keycloak',
      );
    }

    const userId = locationHeader.split('/').pop();
    if (!userId) {
      throw new BadRequestException(
        'Nu s-a putut extrage User ID din Location header',
      );
    }

    // 3. Asignam rolul de realm utilizatorului nou creat
    const assignRoleRes = await fetch(
      `${adminBase}/users/${encodeURIComponent(userId)}/role-mappings/realm`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([
          {
            id: targetRole.id,
            name: targetRole.name,
            composite: targetRole.composite,
            clientRole: targetRole.clientRole,
            containerId: targetRole.containerId,
          },
        ]),
      },
    );

    if (!assignRoleRes.ok) {
      const errText = await assignRoleRes.text();
      throw new BadRequestException(
        `Eroare la asignarea rolului '${targetRole.name}': ${errText}`,
      );
    }

    // Invalidam cache-ul de utilizatori ca sa apara imediat noul cont
    this.usersCache.clear();
    this.logger.log(
      `Rol '${targetRole.name}' asignat cu succes utilizatorului ${userId}`,
    );

    return 'Utilizator creat cu success';
  }

  async getAllUsers(
    query: ParsedPaginatedQuery,
  ): Promise<PaginatedResponse<UserResponseDto>> {
    const cacheKey = `${query.pageNumber}_${query.pageSize}_${query.search}`;
    const cached = this.usersCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const adminToken = await this.getServiceAccountToken();
    const adminBase = `${this.kc.url}/admin/realms/${encodeURIComponent(
      this.kc.realm,
    )}`;

    const first = (query.pageNumber - 1) * query.pageSize;
    const listParams = new URLSearchParams({
      first: String(first),
      max: String(query.pageSize),
    });
    const countParams = new URLSearchParams();
    if (query.search) {
      listParams.set('search', query.search);
      countParams.set('search', query.search);
    }

    const [usersRes, countRes] = await Promise.all([
      fetch(`${adminBase}/users?${listParams.toString()}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      fetch(
        `${adminBase}/users/count${
          countParams.toString() ? `?${countParams.toString()}` : ''
        }`,
        {
          headers: { Authorization: `Bearer ${adminToken}` },
        },
      ),
    ]);

    if (!usersRes.ok || !countRes.ok) {
      throw new BadRequestException(
        `Eroare citire utilizatori din Keycloak (${usersRes.status}/${countRes.status})`,
      );
    }

    const rawUsers = (await usersRes.json()) as KeycloakUserRep[];
    const total = Number(await countRes.json());

    const items: UserResponseDto[] = await Promise.all(
      rawUsers.map(async (u) => {
        let roles: string[] = [];
        try {
          const mapRes = await fetch(
            `${adminBase}/users/${encodeURIComponent(u.id)}/role-mappings`,
            {
              headers: { Authorization: `Bearer ${adminToken}` },
            },
          );
          if (mapRes.ok) {
            const mappings = (await mapRes.json()) as {
              realmMappings?: Array<{ name?: string }>;
            };
            roles = (mappings.realmMappings ?? [])
              .map((r) => r.name)
              .filter((name): name is string => Boolean(name && VALID_ROLES.has(name)));
          }
        } catch {
          roles = [];
        }

        return {
          id: u.id,
          email: u.email ?? '',
          username: u.username ?? '',
          roles,
        };
      }),
    );

    const result = new PaginatedResponse<UserResponseDto>(total, items);
    this.usersCache.set(cacheKey, {
      value: result,
      expiresAt: Date.now() + USERS_CACHE_TTL_MS,
    });
    return result;
  }

  private async getServiceAccountToken(): Promise<string> {
    const params = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.kc.clientId,
      client_secret: this.kc.clientSecret,
    });

    const response = await fetch(this.kc.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new BadRequestException(
        `Nu s-a putut obține token-ul de service account Keycloak (${response.status}): ${text}`,
      );
    }

    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) {
      throw new BadRequestException(
        'Răspuns invalid de la Keycloak (lipsește access_token).',
      );
    }
    return data.access_token;
  }

  mapLoginError(errorContent: string): string {
    let error: string | undefined;
    let description: string | undefined;
    try {
      const doc = JSON.parse(errorContent) as {
        error?: string;
        error_description?: string;
      };
      error = doc.error;
      description = doc.error_description;
    } catch {
      return LOGIN_UNAVAILABLE_MESSAGE;
    }

    if (error !== 'invalid_grant') {
      return LOGIN_UNAVAILABLE_MESSAGE;
    }

    switch (description) {
      case 'Account disabled':
        return 'Contul este dezactivat.';
      case 'Account is not fully set up':
        return 'Contul nu este complet configurat. Contactează un administrator.';
      default:
        return 'Credențiale invalide.';
    }
  }
}
