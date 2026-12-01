import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { numericTransformer } from '../transformers/numeric.transformer';

@Entity({ name: 'Users' })
export class User {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'UserId', type: 'text' })
  userId: string;

  @Column({
    name: 'Longitude',
    type: 'numeric',
    transformer: numericTransformer,
  })
  longitude: number;

  @Column({
    name: 'Latitude',
    type: 'numeric',
    transformer: numericTransformer,
  })
  latitude: number;
}
