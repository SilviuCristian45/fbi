import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ReportStatus } from '../../common/enums/report-status.enum';

export class ReportLocationRequestDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  wantedId: number;

  @ApiProperty({ example: 44.4268 })
  @IsNumber()
  @Min(-90, { message: 'Latitudinea trebuie să fie între -90 și 90' })
  @Max(90, { message: 'Latitudinea trebuie să fie între -90 și 90' })
  lat: number;

  @ApiProperty({ example: 26.1025 })
  @IsNumber()
  @Min(-180, { message: 'Longitudinea trebuie să fie între -180 și 180' })
  @Max(180, { message: 'Longitudinea trebuie să fie între -180 și 180' })
  lng: number;

  @ApiPropertyOptional({ example: 'Văzut lângă stația de metrou' })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Detaliile nu pot depăși 500 de caractere' })
  details?: string | null;

  @ApiPropertyOptional({ example: 'http://localhost:8088/files/photo.jpg' })
  @IsOptional()
  @IsString()
  fileUrl?: string | null;
}

export interface OperationStatusDto {
  isSuccess: boolean;
}

export interface WantedPersonSummaryDto {
  id: number;
  title: string;
  description: string | null;
  rewardText: string | null;
  mainImageUrl: string;
  publicationDate: Date | null;
}

export interface WantedPersonDetailDto {
  id: number;
  title: string;
  description: string | null;
  details: string | null;
  caution: string | null;
  rewardText: string | null;
  sex: string | null;
  race: string | null;
  hair: string | null;
  eyes: string | null;
  images: string[];
  aliases: string[];
  subjects: string[];
}

export interface LocationReportDto {
  id: number;
  lat: number;
  lng: number;
  details: string;
  reportedBy: string;
  timestamp: Date;
  wantedPersonId: number;
  fileUrl: string | null;
}

export interface MatchItemDto {
  url: string;
  confidence: number;
}

export interface ReportDto {
  id: number;
  name: string;
  url: string;
  description: string;
  latitude: number;
  longitude: number;
  wantedId: number;
  matches: MatchItemDto[];
  status: ReportStatus;
}

export interface ChartDataPointDto {
  date: string;
  count: number;
}

export interface TopSuspectDto {
  name: string;
  sightingsCount: number;
}

export interface DashboardStatsDto {
  totalSuspects: number;
  totalSightings: number;
  activityLast7Days: ChartDataPointDto[];
  topSuspects: TopSuspectDto[];
}

export interface GetAliasesDto {
  alias: string;
}

export interface DownloadDossierDto {
  bytes: Buffer;
  fileName: string;
}
