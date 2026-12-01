import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { WantedPerson } from './wanted-person.entity';

@Entity({ name: 'WantedSubjects' })
export class WantedSubject {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'Name', type: 'text' })
  name: string;

  @Index()
  @Column({ name: 'WantedPersonId', type: 'integer' })
  wantedPersonId: number;

  @ManyToOne(() => WantedPerson, (person) => person.subjects, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'WantedPersonId' })
  wantedPerson: WantedPerson;
}
