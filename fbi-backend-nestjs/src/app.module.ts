import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AuthModule } from './auth/auth.module';
import { DbConfig, loadAppConfig } from './config/configuration';
import { ALL_ENTITIES } from './database/entities';
import { InitialFbiSchema1700000000000 } from './database/migrations/1700000000000-InitialFbiSchema';
import { FaceRecognitionModule } from './face-recognition/face-recognition.module';
import { MessagingModule } from './messaging/messaging.module';
import { ScraperModule } from './scraper/scraper.module';
import { SurveillanceModule } from './surveillance/surveillance.module';
import { UsersModule } from './users/users.module';
import { WantedPersonsModule } from './wanted-persons/wanted-persons.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [loadAppConfig],
    }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const db = configService.get<DbConfig>('db')!;
        return {
          type: 'postgres',
          host: db.host,
          port: db.port,
          username: db.username,
          password: db.password,
          database: db.database,
          entities: ALL_ENTITIES,
          migrations: [InitialFbiSchema1700000000000],
          migrationsRun: true,
          synchronize: false,
        };
      },
    }),
    AuthModule,
    SurveillanceModule,
    MessagingModule,
    FaceRecognitionModule,
    UsersModule,
    WantedPersonsModule,
    ScraperModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
