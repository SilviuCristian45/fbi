import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { LocationWantedPerson } from './location-wanted-person.entity';

@Entity({ name: 'PersonMatchResults' })
export class PersonMatchResult {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'ImageUrl', type: 'text' })
  imageUrl: string;

  @Column({ name: 'Confidence', type: 'double precision' })
  confidence: number;

  @Index()
  @Column({ name: 'LocationWantedPersonId', type: 'integer' })
  locationWantedPersonId: number;

  @ManyToOne(
    () => LocationWantedPerson,
    (location) => location.personMatchResults,
    { onDelete: 'CASCADE' },
  )
  @JoinColumn({ name: 'LocationWantedPersonId' })
  locationWantedPerson: LocationWantedPerson;
}
