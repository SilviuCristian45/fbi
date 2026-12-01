import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { WantedPerson } from './wanted-person.entity';

@Entity({ name: 'SaveWantedPersons' })
export class SaveWantedPerson {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'UserId', type: 'text' })
  userId: string;

  @Index()
  @Column({ name: 'WantedPersonId', type: 'integer' })
  wantedPersonId: number;

  @ManyToOne(() => WantedPerson, (person) => person.saveWantedPersons, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'WantedPersonId' })
  wantedPerson: WantedPerson;
}
