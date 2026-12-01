import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { WantedPerson } from './wanted-person.entity';

@Entity({ name: 'WantedAliases' })
export class WantedAlias {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'Name', type: 'text' })
  name: string;

  @Index()
  @Column({ name: 'WantedPersonId', type: 'integer' })
  wantedPersonId: number;

  @ManyToOne(() => WantedPerson, (person) => person.aliases, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'WantedPersonId' })
  wantedPerson: WantedPerson;
}
