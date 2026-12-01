import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, Max, Min } from 'class-validator';

export class GetUserLocationDto {
  latitude: number;
  longitude: number;

  constructor(latitude: number, longitude: number) {
    this.latitude = latitude;
    this.longitude = longitude;
  }
}

export class SetUserLocationRequestDto {
  @ApiProperty({ example: 44.4268 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude: number;

  @ApiProperty({ example: 26.1025 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude: number;
}
