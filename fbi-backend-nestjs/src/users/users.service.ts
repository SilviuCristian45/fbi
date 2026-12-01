import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../database/entities';
import { GetUserLocationDto, SetUserLocationRequestDto } from './dto/users.dto';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async getUserLocation(userId: string): Promise<GetUserLocationDto | null> {
    const user = await this.userRepo.findOne({ where: { userId } });
    // Randul din Users apare abia la primul setUserLocation; pana atunci nu exista locatie salvata
    if (!user) {
      return null;
    }
    return new GetUserLocationDto(user.latitude, user.longitude);
  }

  async setUserLocation(
    userId: string,
    dto: SetUserLocationRequestDto,
  ): Promise<{ isSuccess: boolean }> {
    let user = await this.userRepo.findOne({ where: { userId } });

    if (!user) {
      user = this.userRepo.create({
        userId,
        latitude: dto.latitude,
        longitude: dto.longitude,
      });
    } else {
      user.latitude = dto.latitude;
      user.longitude = dto.longitude;
    }

    await this.userRepo.save(user);
    this.logger.debug(
      `Locație actualizată pentru userId=${userId}: (${dto.latitude}, ${dto.longitude})`,
    );
    return { isSuccess: true };
  }
}
