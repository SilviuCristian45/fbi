import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ParsedPaginatedQuery } from '../common/dto/paginated-query.dto';
import { PaginatedResponse } from '../common/dto/paginated-response.dto';
import { ReportStatus } from '../common/enums/report-status.enum';
import {
  LocationWantedPerson,
  SaveWantedPerson,
  User,
  WantedAlias,
  WantedPerson,
} from '../database/entities';
import { RabbitMqService } from '../messaging/rabbitmq.service';
import { SurveillanceGateway } from '../surveillance/surveillance.gateway';
import {
  ChartDataPointDto,
  DashboardStatsDto,
  DownloadDossierDto,
  GetAliasesDto,
  LocationReportDto,
  OperationStatusDto,
  ReportDto,
  ReportLocationRequestDto,
  TopSuspectDto,
  WantedPersonDetailDto,
  WantedPersonSummaryDto,
} from './dto/wanted-persons.dto';
import { generateDossierPdf } from './pdf-dossier.generator';
import {
  toLocationReportDto,
  toReportDto,
  toWantedPersonDetailDto,
  toWantedPersonSummaryDto,
} from './wanted-persons.mapper';

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatDayMonth(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = MONTHS_SHORT[date.getUTCMonth()];
  return `${day} ${month}`;
}

export function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371;
  const toRad = (deg: number) => deg * (Math.PI / 180);
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

@Injectable()
export class WantedPersonsService {
  private readonly logger = new Logger(WantedPersonsService.name);

  constructor(
    @InjectRepository(WantedPerson)
    private readonly wantedPersonRepo: Repository<WantedPerson>,
    @InjectRepository(WantedAlias)
    private readonly wantedAliasRepo: Repository<WantedAlias>,
    @InjectRepository(SaveWantedPerson)
    private readonly saveWantedPersonRepo: Repository<SaveWantedPerson>,
    @InjectRepository(LocationWantedPerson)
    private readonly locationRepo: Repository<LocationWantedPerson>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly surveillanceGateway: SurveillanceGateway,
    private readonly rabbitMqService: RabbitMqService,
  ) {}

  async getAllAliases(): Promise<GetAliasesDto[]> {
    const rows = await this.wantedAliasRepo
      .createQueryBuilder('a')
      .select('DISTINCT a.name', 'name')
      .where("a.name IS NOT NULL AND a.name <> ''")
      .getRawMany<{ name: string }>();

    return rows.map((r) => ({ alias: r.name }));
  }

  async savePersonToFavourite(
    personId: number,
    username: string,
    keycloakId: string,
    save: boolean,
  ): Promise<OperationStatusDto> {
    if (save) {
      const existing = await this.saveWantedPersonRepo.findOne({
        where: { userId: keycloakId, wantedPersonId: personId },
      });
      if (!existing) {
        await this.saveWantedPersonRepo.save(
          this.saveWantedPersonRepo.create({
            userId: keycloakId,
            wantedPersonId: personId,
          }),
        );
      }
      this.surveillanceGateway.sendToGroup(
        'Admins',
        'ReceiveActivity',
        `Agentul ${username} a adăugat un suspect la favoriți!`,
      );
    } else {
      await this.saveWantedPersonRepo.delete({
        userId: keycloakId,
        wantedPersonId: personId,
      });
    }

    return { isSuccess: true };
  }

  async getAllSaved(
    query: ParsedPaginatedQuery,
    keycloakId: string,
  ): Promise<PaginatedResponse<WantedPersonSummaryDto>> {
    const qb = this.wantedPersonRepo
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.images', 'img')
      .innerJoin('p.saveWantedPersons', 'swp', 'swp.userId = :keycloakId', {
        keycloakId,
      });

    if (query.search) {
      const pattern = `%${query.search.toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(p.title) LIKE :pattern OR LOWER(p.description) LIKE :pattern)',
        { pattern },
      );
    }

    const totalCount = await qb.getCount();
    const items = await qb
      .orderBy('p.publicationDate', 'DESC', 'NULLS LAST')
      .skip((query.pageNumber - 1) * query.pageSize)
      .take(query.pageSize)
      .getMany();

    return new PaginatedResponse(
      totalCount,
      items.map(toWantedPersonSummaryDto),
    );
  }

  async getAll(
    query: ParsedPaginatedQuery,
  ): Promise<PaginatedResponse<WantedPersonSummaryDto>> {
    const qb = this.wantedPersonRepo
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.images', 'img');

    if (query.search) {
      const pattern = `%${query.search.toLowerCase()}%`;
      qb.where(
        '(LOWER(p.title) LIKE :pattern OR LOWER(p.description) LIKE :pattern)',
        { pattern },
      );
    }

    const totalCount = await qb.getCount();
    const items = await qb
      .orderBy('p.publicationDate', 'DESC', 'NULLS LAST')
      .skip((query.pageNumber - 1) * query.pageSize)
      .take(query.pageSize)
      .getMany();

    return new PaginatedResponse(
      totalCount,
      items.map(toWantedPersonSummaryDto),
    );
  }

  async getById(id: number): Promise<WantedPersonDetailDto> {
    const person = await this.wantedPersonRepo.findOne({
      where: { id },
      relations: ['images', 'aliases', 'files', 'subjects'],
    });

    if (!person) {
      throw new NotFoundException('Not found person');
    }

    return toWantedPersonDetailDto(person);
  }

  async reportLocation(
    dto: ReportLocationRequestDto,
    userId: string,
    username: string,
  ): Promise<OperationStatusDto> {
    // Fără poză nu avem ce analiza: salvăm FileUrl gol și nu trimitem la AI.
    // "no image" e placeholder-ul trimis de frontend-urile vechi.
    const trimmedUrl = dto.fileUrl?.trim() ?? '';
    const hasPhoto =
      trimmedUrl.length > 0 && trimmedUrl.toLowerCase() !== 'no image';

    const savedLocation = await this.locationRepo.save(
      this.locationRepo.create({
        latitude: dto.lat,
        longitude: dto.lng,
        description: dto.details ?? '',
        wantedPersonId: dto.wantedId,
        userId,
        username,
        reportedAt: new Date(),
        fileUrl: hasPhoto ? trimmedUrl : '',
        status: ReportStatus.Pending,
      }),
    );

    const sightingDto = {
      id: savedLocation.id,
      lat: savedLocation.latitude,
      lng: savedLocation.longitude,
      details: savedLocation.description,
      reportedBy: savedLocation.username,
      timestamp: savedLocation.reportedAt,
      wantedPersonId: savedLocation.wantedPersonId,
      fileUrl: savedLocation.fileUrl,
    };

    this.surveillanceGateway.sendToAll('ReceiveLocation', sightingDto);

    // Notificam fiecare utilizator cu locatie salvata in raza de 10 km
    const users = await this.userRepo.find();
    for (const user of users) {
      const distance = calculateDistanceKm(
        savedLocation.latitude,
        savedLocation.longitude,
        user.latitude,
        user.longitude,
      );
      if (distance < 10) {
        const sent = this.surveillanceGateway.sendToUser(
          user.userId,
          'ReceiveActivity',
          `Agentul ${username} a raportat o nouă locație la mai putin de 10 km de tine pentru suspectul cu ID-ul ${dto.wantedId}!`,
        );
        this.logger.debug(
          `Sighting în raza de ${distance.toFixed(2)} km pentru userId=${user.userId} (notificări trimise: ${sent})`,
        );
      }
    }

    if (hasPhoto) {
      await this.rabbitMqService.publishAnalyzeFace({
        reportId: savedLocation.id,
        imageUrl: trimmedUrl,
      });
    }

    return { isSuccess: true };
  }

  async getSightings(wantedPersonId: number): Promise<LocationReportDto[]> {
    const reports = await this.locationRepo.find({
      where: { wantedPersonId },
      order: { reportedAt: 'DESC' },
    });

    return reports.map(toLocationReportDto);
  }

  async downloadDossier(id: number): Promise<DownloadDossierDto> {
    const wanted = await this.wantedPersonRepo.findOne({
      where: { id },
      relations: ['images'],
    });
    if (!wanted) {
      throw new NotFoundException('not found wanted person');
    }

    const sightings = await this.locationRepo.find({
      where: { wantedPersonId: id },
      order: { reportedAt: 'DESC' },
      take: 20,
    });

    const title = wanted.title ?? 'UNKNOWN';
    const bytes = await generateDossierPdf({
      name: title,
      description: wanted.description ?? '',
      imageUrl: wanted.images?.[0]?.largeUrl ?? null,
      sightings: sightings.map((s) => ({
        reportedBy: s.username,
        time: s.reportedAt,
        details: s.description,
        lat: s.latitude,
        lng: s.longitude,
      })),
    });

    const fileName = `CASE_FILE_${title.replace(/\s+/g, '_').toUpperCase()}.pdf`;
    return { bytes, fileName };
  }

  async generateStats(): Promise<DashboardStatsDto> {
    const [totalSuspects, totalSightings] = await Promise.all([
      this.wantedPersonRepo.count(),
      this.locationRepo.count(),
    ]);

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const activityRows = await this.locationRepo
      .createQueryBuilder('l')
      .select(`DATE(l."ReportedAt")`, 'day')
      .addSelect('COUNT(*)', 'cnt')
      .where('l."ReportedAt" >= :sevenDaysAgo', { sevenDaysAgo })
      .groupBy(`DATE(l."ReportedAt")`)
      .orderBy(`DATE(l."ReportedAt")`, 'ASC')
      .getRawMany<{ day: Date | string; cnt: string }>();

    const activityLast7Days: ChartDataPointDto[] = activityRows.map((row) => ({
      date: formatDayMonth(new Date(row.day)),
      count: parseInt(row.cnt, 10),
    }));

    const topRows = await this.wantedPersonRepo
      .createQueryBuilder('p')
      .leftJoin('p.locationWantedPersons', 'l')
      .select('p."Title"', 'name')
      .addSelect('COUNT(l."Id")', 'sightingsCount')
      .groupBy('p."Id"')
      .addGroupBy('p."Title"')
      .orderBy('COUNT(l."Id")', 'DESC')
      .limit(5)
      .getRawMany<{ name: string | null; sightingsCount: string }>();

    const topSuspects: TopSuspectDto[] = topRows.map((row) => ({
      name: row.name ?? 'Unknown',
      sightingsCount: parseInt(row.sightingsCount, 10),
    }));

    return {
      totalSuspects,
      totalSightings,
      activityLast7Days,
      topSuspects,
    };
  }

  async getAllReports(
    query: ParsedPaginatedQuery,
  ): Promise<PaginatedResponse<ReportDto>> {
    const qb = this.locationRepo
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.personMatchResults', 'm')
      .leftJoinAndSelect('r.wantedPerson', 'wp')
      .where("r.fileUrl <> ''");

    if (query.search) {
      const pattern = `%${query.search.toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(r.description) LIKE :pattern OR LOWER(r.username) LIKE :pattern)',
        { pattern },
      );
    }

    const totalCount = await qb.getCount();
    const items = await qb
      .orderBy('r.reportedAt', 'DESC')
      .skip((query.pageNumber - 1) * query.pageSize)
      .take(query.pageSize)
      .getMany();

    return new PaginatedResponse(totalCount, items.map(toReportDto));
  }
}
