import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  LocationWantedPerson,
  PersonMatchResult,
  SaveWantedPerson,
  User,
  WantedAlias,
  WantedFile,
  WantedImage,
  WantedPerson,
  WantedSubject,
} from '../database/entities';
import { FaceRecognitionModule } from '../face-recognition/face-recognition.module';
import { WantedPersonsController } from './wanted-persons.controller';
import { WantedPersonsService } from './wanted-persons.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      WantedPerson,
      WantedImage,
      WantedFile,
      WantedAlias,
      WantedSubject,
      SaveWantedPerson,
      LocationWantedPerson,
      PersonMatchResult,
      User,
    ]),
    FaceRecognitionModule,
  ],
  controllers: [WantedPersonsController],
  providers: [WantedPersonsService],
  exports: [WantedPersonsService],
})
export class WantedPersonsModule {}
