import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ReportStatus } from '../../common/enums/report-status.enum';
import { numericTransformer } from '../transformers/numeric.transformer';
import { WantedPerson } from './wanted-person.entity';
import { PersonMatchResult } from './person-match-result.entity';

@Entity({ name: 'LocationWantedPersons' })
export class LocationWantedPerson {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({
    name: 'Latitude',
    type: 'numeric',
    transformer: numericTransformer,
  })
  latitude: number;

  @Column({
    name: 'Longitude',
    type: 'numeric',
    transformer: numericTransformer,
  })
  longitude: number;

  @Column({ name: 'Description', type: 'text' })
  description: string;

  @Column({ name: 'UserId', type: 'text' })
  userId: string;

  @Column({ name: 'Username', type: 'text' })
  username: string;

  @Column({ name: 'ReportedAt', type: 'timestamp without time zone' })
  reportedAt: Date;

  @Column({ name: 'FileUrl', type: 'text' })
  fileUrl: string;

  @Index()
  @Column({ name: 'WantedPersonId', type: 'integer' })
  wantedPersonId: number;

  @ManyToOne(() => WantedPerson, (person) => person.locationWantedPersons, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'WantedPersonId' })
  wantedPerson: WantedPerson;

  @OneToMany(() => PersonMatchResult, (match) => match.locationWantedPerson)
  personMatchResults: PersonMatchResult[];

  @Column({ name: 'Status', type: 'integer', default: ReportStatus.Pending })
  status: ReportStatus;
}
