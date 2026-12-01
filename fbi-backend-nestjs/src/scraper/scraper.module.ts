import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WantedPerson } from '../database/entities';
import { FbiScraperService } from './fbi-scraper.service';

@Module({
  imports: [TypeOrmModule.forFeature([WantedPerson])],
  providers: [FbiScraperService],
  exports: [FbiScraperService],
})
export class ScraperModule {}
