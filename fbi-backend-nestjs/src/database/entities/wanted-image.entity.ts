import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { WantedPerson } from './wanted-person.entity';

@Entity({ name: 'WantedImages' })
export class WantedImage {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'Caption', type: 'text', nullable: true })
  caption: string | null;

  @Column({ name: 'OriginalUrl', type: 'text', nullable: true })
  originalUrl: string | null;

  @Column({ name: 'LargeUrl', type: 'text', nullable: true })
  largeUrl: string | null;

  @Column({ name: 'ThumbUrl', type: 'text', nullable: true })
  thumbUrl: string | null;

  @Index()
  @Column({ name: 'WantedPersonId', type: 'integer' })
  wantedPersonId: number;

  @ManyToOne(() => WantedPerson, (person) => person.images, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'WantedPersonId' })
  wantedPerson: WantedPerson;
}
