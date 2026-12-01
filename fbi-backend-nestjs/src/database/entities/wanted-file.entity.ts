import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { WantedPerson } from './wanted-person.entity';

@Entity({ name: 'WantedFiles' })
export class WantedFile {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'Name', type: 'text', nullable: true })
  name: string | null;

  @Column({ name: 'Url', type: 'text', nullable: true })
  url: string | null;

  @Index()
  @Column({ name: 'WantedPersonId', type: 'integer' })
  wantedPersonId: number;

  @ManyToOne(() => WantedPerson, (person) => person.files, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'WantedPersonId' })
  wantedPerson: WantedPerson;
}
