import { BadRequestException, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { WsAdapter } from '@nestjs/platform-ws';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as express from 'express';
import { AppModule } from './app.module';
import { ApiResponse } from './common/dto/api-response.dto';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  const configService = app.get(ConfigService);
  const port = configService.get<number>('port') ?? 7002;
  const isDevelopment = configService.get<boolean>('isDevelopment') ?? false;

  // Echivalent UseForwardedHeaders din ASP.NET Core (in spatele Nginx)
  app.set('trust proxy', true);

  // Limita mare pentru payload (echivalent Kestrel MaxRequestBodySize)
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // CORS (AllowAll cu credentials pentru SignalR/frontend)
  app.enableCors({
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // WebSockets native (`ws`) pentru protocolul SignalR pe /hubs/surveillance
  app.useWebSocketAdapter(new WsAdapter(app));

  // Standardizare erori de validare in format ApiResponse (echivalent InvalidModelStateResponseFactory)
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: false,
      exceptionFactory: (errors) => {
        const messages = errors.flatMap((err) =>
          err.constraints ? Object.values(err.constraints) : ['Valoare invalidă'],
        );
        return new BadRequestException(ApiResponse.error(messages));
      },
    }),
  );

  app.useGlobalFilters(new GlobalExceptionFilter());

  // Swagger doar in Development (la fel ca fbi-backend)
  if (isDevelopment) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('FBI Surveillance API (NestJS)')
      .setDescription('NestJS refactor al serviciului fbi-backend')
      .setVersion('1.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'JWT Authorization header using the Bearer scheme.',
        },
        'Bearer',
      )
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('swagger', app, document);
    logger.log(`Swagger activat la http://localhost:${port}/swagger`);
  }

  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');
  logger.log(`fbi-backend-nestjs ascultă pe portul ${port}`);
}

bootstrap();
