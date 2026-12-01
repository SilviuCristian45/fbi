import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ScraperConfig } from '../config/configuration';
import {
  WantedAlias,
  WantedFile,
  WantedImage,
  WantedPerson,
  WantedSubject,
} from '../database/entities';

interface FbiImageDto {
  caption?: string | null;
  original?: string | null;
  large?: string | null;
  thumb?: string | null;
}

interface FbiFileDto {
  url?: string | null;
  name?: string | null;
}

interface FbiItemDto {
  uid: string;
  pathId?: string | null;
  ncic?: string | null;
  title?: string | null;
  description?: string | null;
  details?: string | null;
  caution?: string | null;
  remarks?: string | null;
  warning_message?: string | null;
  reward_text?: string | null;
  reward_min?: number | null;
  reward_max?: number | null;
  sex?: string | null;
  race?: string | null;
  hair?: string | null;
  eyes?: string | null;
  complexion?: string | null;
  build?: string | null;
  scars_and_marks?: string | null;
  height_min?: number | null;
  height_max?: number | null;
  weight_min?: number | null;
  weight_max?: number | null;
  nationality?: string | null;
  place_of_birth?: string | null;
  aliases?: string[] | null;
  subjects?: string[] | null;
  images?: FbiImageDto[] | null;
  files?: FbiFileDto[] | null;
  modified?: string | null;
  publication?: string | null;
  status?: string | null;
  person_classification?: string | null;
  poster_classification?: string | null;
}

interface FbiResponseDto {
  total: number;
  page: number;
  items?: FbiItemDto[] | null;
}

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class FbiScraperService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FbiScraperService.name);
  private readonly config: ScraperConfig;
  private readonly abortController = new AbortController();
  private isRunning = false;

  constructor(
    @InjectRepository(WantedPerson)
    private readonly wantedPersonRepo: Repository<WantedPerson>,
    private readonly configService: ConfigService,
  ) {
    this.config = this.configService.get<ScraperConfig>('scraper')!;
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    // Pornim in background ca sa nu blocam bootstrap-ul HTTP (la fel ca BackgroundService in .NET)
    void this.runAtStartupIfNeeded();
  }

  onModuleDestroy(): void {
    this.abortController.abort();
  }

  @Interval(TWENTY_FOUR_HOURS_MS)
  async scheduledSync(): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    await this.fetchAndSaveFbiData();
  }

  private async runAtStartupIfNeeded(): Promise<void> {
    const shouldRun = await this.shouldRunAtStartup();
    if (shouldRun) {
      await this.fetchAndSaveFbiData();
    }
  }

  private async shouldRunAtStartup(): Promise<boolean> {
    const mode = this.config.runAtStartup;
    if (mode === 'always') {
      this.logger.log('Scraper:RunAtStartup=always -> sincronizare la pornire.');
      return true;
    }
    if (mode === 'never') {
      this.logger.log(
        'Scraper:RunAtStartup=never -> prima sincronizare peste 24h.',
      );
      return false;
    }

    try {
      const count = await this.wantedPersonRepo.count();
      const isEmpty = count === 0;
      this.logger.log(
        isEmpty
          ? 'Scraper:RunAtStartup=auto, WantedPersons e goală -> sincronizare la pornire.'
          : 'Scraper:RunAtStartup=auto, WantedPersons are date -> prima sincronizare peste 24h.',
      );
      return isEmpty;
    } catch (err) {
      this.logger.error(
        'Nu am putut verifica tabela WantedPersons; sar peste sincronizarea la pornire.',
        err instanceof Error ? err.stack : String(err),
      );
      return false;
    }
  }

  async fetchAndSaveFbiData(): Promise<void> {
    if (this.isRunning) {
      this.logger.warn('Sincronizarea FBI este deja în curs; sar peste rulare.');
      return;
    }

    this.isRunning = true;
    try {
      this.logger.log('--- Începe sincronizarea cu FBI API ---');

      let page = 1;
      let hasMoreData = true;

      while (hasMoreData && !this.abortController.signal.aborted) {
        this.logger.log(`Descarc pagina ${page}...`);

        const response = await fetch(
          `https://api.fbi.gov/wanted/v1/list?page=${page}`,
          {
            headers: {
              'User-Agent': 'MyDemoApp/1.0 (contact@example.com)',
            },
            signal: this.abortController.signal,
          },
        );

        if (!response.ok) {
          this.logger.error(
            `Eroare la apelul FBI (Pagina ${page}): ${response.status}`,
          );
          break;
        }

        const fbiData = (await response.json()) as FbiResponseDto | null;

        if (!fbiData || !fbiData.items || fbiData.items.length === 0) {
          this.logger.log('Nu mai sunt date. Sincronizare completă.');
          hasMoreData = false;
          break;
        }

        for (const itemDto of fbiData.items) {
          if (this.abortController.signal.aborted) break;

          const existingPerson = await this.wantedPersonRepo.findOne({
            where: { externalId: itemDto.uid },
          });

          if (!existingPerson) {
            const newPerson = this.wantedPersonRepo.create({
              externalId: itemDto.uid,
              pathId: itemDto.pathId ?? '',
              title: itemDto.title ?? null,
              description: itemDto.description ?? null,
              details: itemDto.details ?? null,
              caution: itemDto.caution ?? null,
              remarks: itemDto.remarks ?? null,
              warningMessage: itemDto.warning_message ?? null,
              rewardText: itemDto.reward_text ?? null,
              rewardMin: itemDto.reward_min ?? null,
              rewardMax: itemDto.reward_max ?? null,
              sex: itemDto.sex ?? null,
              race: itemDto.race ?? null,
              hair: itemDto.hair ?? null,
              eyes: itemDto.eyes ?? null,
              complexion: itemDto.complexion ?? null,
              build: itemDto.build ?? null,
              scarsAndMarks: itemDto.scars_and_marks ?? null,
              heightMin: itemDto.height_min ?? null,
              heightMax: itemDto.height_max ?? null,
              weightMin: itemDto.weight_min ?? null,
              weightMax: itemDto.weight_max ?? null,
              nationality: itemDto.nationality ?? null,
              placeOfBirth: itemDto.place_of_birth ?? null,
              publicationDate: itemDto.publication
                ? new Date(itemDto.publication)
                : null,
              modifiedDate: itemDto.modified ? new Date(itemDto.modified) : null,
              status: itemDto.status ?? null,
              ncic: itemDto.ncic ?? null,
              personClassification: itemDto.person_classification ?? null,
              posterClassification: itemDto.poster_classification ?? null,
              images: (itemDto.images ?? []).map((img) => {
                const entity = new WantedImage();
                entity.originalUrl = img.original ?? null;
                entity.largeUrl = img.large ?? null;
                entity.thumbUrl = img.thumb ?? null;
                entity.caption = img.caption ?? null;
                return entity;
              }),
              aliases: (itemDto.aliases ?? [])
                .filter((a): a is string => Boolean(a))
                .map((name) => {
                  const entity = new WantedAlias();
                  entity.name = name;
                  return entity;
                }),
              subjects: (itemDto.subjects ?? [])
                .filter((s): s is string => Boolean(s))
                .map((name) => {
                  const entity = new WantedSubject();
                  entity.name = name;
                  return entity;
                }),
              files: (itemDto.files ?? []).map((f) => {
                const entity = new WantedFile();
                entity.name = f.name ?? null;
                entity.url = f.url ?? null;
                return entity;
              }),
            });

            await this.wantedPersonRepo.save(newPerson);
          } else {
            existingPerson.modifiedDate = new Date();
            existingPerson.status = itemDto.status ?? existingPerson.status;
            existingPerson.personClassification =
              itemDto.person_classification ?? null;
            existingPerson.posterClassification =
              itemDto.poster_classification ?? null;
            await this.wantedPersonRepo.save(existingPerson);
          }
        }

        this.logger.log(
          `Salvat pagina ${page} (${fbiData.items.length} items).`,
        );

        page++;
        await this.delay(500);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        this.logger.log('Sincronizarea FBI a fost oprită (shutdown).');
      } else {
        this.logger.error(
          'A crăpat Scraper-ul FBI!',
          err instanceof Error ? err.stack : String(err),
        );
      }
    } finally {
      this.isRunning = false;
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.abortController.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
}
