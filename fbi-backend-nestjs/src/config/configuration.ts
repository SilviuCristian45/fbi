export interface DbConfig {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
}

export interface KeycloakConfig {
  url: string;
  realm: string;
  authority: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
}

export interface RabbitMqConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  analysisQueue: string;
  finishedQueue: string;
}

export interface FaceRecognitionConfig {
  url: string;
  apiKey: string;
}

export interface ScraperConfig {
  runAtStartup: 'auto' | 'always' | 'never';
}

export interface AppConfig {
  port: number;
  isDevelopment: boolean;
  db: DbConfig;
  keycloak: KeycloakConfig;
  rabbitMq: RabbitMqConfig;
  faceRecognition: FaceRecognitionConfig;
  scraper: ScraperConfig;
}

/**
 * Parseaza un connection string in format Npgsql / .NET:
 * "Host=db;Port=5432;Database=fbi;Username=fbi;Password=..."
 */
export function parseNpgsqlConnectionString(
  connStr?: string,
): Partial<DbConfig> {
  if (!connStr) return {};
  const result: Partial<DbConfig> = {};
  for (const segment of connStr.split(';')) {
    const idx = segment.indexOf('=');
    if (idx === -1) continue;
    const key = segment.slice(0, idx).trim().toLowerCase();
    const val = segment.slice(idx + 1).trim();
    if (!val) continue;
    switch (key) {
      case 'host':
      case 'server':
        result.host = val;
        break;
      case 'port':
        result.port = parseInt(val, 10);
        break;
      case 'database':
        result.database = val;
        break;
      case 'username':
      case 'user id':
      case 'uid':
        result.username = val;
        break;
      case 'password':
      case 'pwd':
        result.password = val;
        break;
    }
  }
  return result;
}

/**
 * Scoate prefixul MassTransit "queue:" daca a fost pastrat din appsettings.json.
 */
export function stripQueuePrefix(name: string): string {
  return name.startsWith('queue:') ? name.slice('queue:'.length) : name;
}

function parsePortFromAspNetUrls(urls?: string): number | undefined {
  if (!urls) return undefined;
  const match = urls.match(/:(\d+)/);
  return match ? parseInt(match[1], 10) : undefined;
}

export function loadAppConfig(): AppConfig {
  const env = process.env;

  const npgsql = parseNpgsqlConnectionString(
    env.ConnectionStrings__DefaultConnection,
  );

  const port =
    (env.PORT ? parseInt(env.PORT, 10) : undefined) ??
    parsePortFromAspNetUrls(env.ASPNETCORE_URLS) ??
    7002;

  const isDevelopment =
    env.NODE_ENV === 'development' ||
    env.ASPNETCORE_ENVIRONMENT?.toLowerCase() === 'development' ||
    (!env.NODE_ENV && !env.ASPNETCORE_ENVIRONMENT);

  const keycloakUrl = (
    env.KEYCLOAK_URL ||
    env.Keycloak__Url ||
    'http://localhost:18080'
  ).replace(/\/+$/, '');
  const keycloakRealm = env.KEYCLOAK_REALM || env.Keycloak__Realm || 'dotnet';
  const keycloakAuthority = (
    env.KEYCLOAK_AUTHORITY ||
    env.Keycloak__Authority ||
    `${keycloakUrl}/realms/${keycloakRealm}`
  ).replace(/\/+$/, '');
  const keycloakTokenUrl =
    env.KEYCLOAK_TOKEN_URL ||
    env.Keycloak__TokenUrl ||
    `${keycloakAuthority}/protocol/openid-connect/token`;

  const rawRunAtStartup = (
    env.SCRAPER_RUN_AT_STARTUP ||
    env.Scraper__RunAtStartup ||
    'auto'
  )
    .trim()
    .toLowerCase();
  const runAtStartup: 'auto' | 'always' | 'never' =
    rawRunAtStartup === 'always' || rawRunAtStartup === 'never'
      ? rawRunAtStartup
      : 'auto';

  return {
    port,
    isDevelopment,
    db: {
      host: env.DB_HOST || npgsql.host || 'localhost',
      port: env.DB_PORT
        ? parseInt(env.DB_PORT, 10)
        : (npgsql.port ?? 15433),
      database: env.DB_NAME || npgsql.database || 'fbi',
      username: env.DB_USER || npgsql.username || 'fbi',
      password: env.DB_PASSWORD || npgsql.password || 'dev_db_password',
    },
    keycloak: {
      url: keycloakUrl,
      realm: keycloakRealm,
      authority: keycloakAuthority,
      tokenUrl: keycloakTokenUrl,
      clientId: env.KEYCLOAK_CLIENT_ID || env.Keycloak__ClientId || 'dotnet',
      clientSecret:
        env.KEYCLOAK_CLIENT_SECRET ||
        env.Keycloak__ClientSecret ||
        'dev_client_secret_change_me',
    },
    rabbitMq: {
      host:
        env.RABBITMQ_HOST ||
        env.RabbitMq__Host ||
        env.RabbitMq__Url ||
        'localhost',
      port: parseInt(env.RABBITMQ_PORT || env.RabbitMq__Port || '5672', 10),
      username: env.RABBITMQ_USERNAME || env.RabbitMq__Username || 'fbi',
      password:
        env.RABBITMQ_PASSWORD || env.RabbitMq__Password || 'dev_rabbit_password',
      analysisQueue: stripQueuePrefix(
        env.RABBITMQ_QUEUE_ANALYSIS ||
          env.RabbitMq__Queue ||
          'face-analysis-queue',
      ),
      finishedQueue: stripQueuePrefix(
        env.RABBITMQ_QUEUE_FINISHED ||
          env.RabbitMq__ReceiveQueue ||
          'analysis-finished-queue',
      ),
    },
    faceRecognition: {
      url: (
        env.FACE_RECOGNITION_URL ||
        env.FaceRecognition__Url ||
        'http://localhost:8006'
      ).replace(/\/+$/, ''),
      apiKey:
        env.FACE_RECOGNITION_API_KEY ||
        env.FaceRecognition__ApiKey ||
        'dev_face_recog_key',
    },
    scraper: {
      runAtStartup,
    },
  };
}
