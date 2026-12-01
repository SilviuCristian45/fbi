import { LocationWantedPerson, WantedPerson } from '../database/entities';
import {
  LocationReportDto,
  ReportDto,
  WantedPersonDetailDto,
  WantedPersonSummaryDto,
} from './dto/wanted-persons.dto';

export function toWantedPersonSummaryDto(
  person: WantedPerson,
): WantedPersonSummaryDto {
  const description =
    person.description && person.description.length > 100
      ? `${person.description.slice(0, 100)}...`
      : (person.description ?? null);

  return {
    id: person.id,
    title: person.title ?? 'Unknown',
    description,
    rewardText: person.rewardText ?? null,
    mainImageUrl:
      person.images?.[0]?.originalUrl ?? 'https://via.placeholder.com/300',
    publicationDate: person.publicationDate ?? null,
  };
}

export function toWantedPersonDetailDto(
  person: WantedPerson,
): WantedPersonDetailDto {
  return {
    id: person.id,
    title: person.title ?? 'Unknown',
    description: person.description ?? null,
    details: person.details ?? null,
    caution: person.caution ?? null,
    rewardText: person.rewardText ?? null,
    sex: person.sex ?? null,
    race: person.race ?? null,
    hair: person.hair ?? null,
    eyes: person.eyes ?? null,
    images: (person.images ?? [])
      .map((i) => i.originalUrl)
      .filter((u): u is string => Boolean(u)),
    aliases: (person.aliases ?? []).map((a) => a.name),
    subjects: (person.subjects ?? []).map((s) => s.name),
  };
}

export function toLocationReportDto(
  report: LocationWantedPerson,
): LocationReportDto {
  return {
    id: report.id,
    lat: report.latitude,
    lng: report.longitude,
    details: report.description,
    reportedBy: report.username,
    timestamp: report.reportedAt,
    wantedPersonId: report.wantedPersonId,
    fileUrl: report.fileUrl,
  };
}

export function toReportDto(report: LocationWantedPerson): ReportDto {
  return {
    id: report.id,
    name: report.wantedPerson?.title ?? 'Unknown',
    url: report.fileUrl,
    description: report.description,
    latitude: report.latitude,
    longitude: report.longitude,
    wantedId: report.wantedPersonId,
    status: report.status,
    matches: (report.personMatchResults ?? []).map((m) => ({
      url: m.imageUrl,
      confidence: m.confidence,
    })),
  };
}
