import { Column, Entity, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { WantedImage } from './wanted-image.entity';
import { WantedAlias } from './wanted-alias.entity';
import { WantedSubject } from './wanted-subject.entity';
import { WantedFile } from './wanted-file.entity';
import { SaveWantedPerson } from './save-wanted-person.entity';
import { LocationWantedPerson } from './location-wanted-person.entity';

@Entity({ name: 'WantedPersons' })
export class WantedPerson {
  @PrimaryGeneratedColumn('identity', { name: 'Id' })
  id: number;

  @Column({ name: 'ExternalId', type: 'text' })
  externalId: string;

  @Column({ name: 'PathId', type: 'text' })
  pathId: string;

  @Column({ name: 'Title', type: 'text', nullable: true })
  title: string | null;

  @Column({ name: 'Description', type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'Details', type: 'text', nullable: true })
  details: string | null;

  @Column({ name: 'Caution', type: 'text', nullable: true })
  caution: string | null;

  @Column({ name: 'Remarks', type: 'text', nullable: true })
  remarks: string | null;

  @Column({ name: 'Status', type: 'text', nullable: true })
  status: string | null;

  @Column({ name: 'PersonClassification', type: 'text', nullable: true })
  personClassification: string | null;

  @Column({ name: 'PosterClassification', type: 'text', nullable: true })
  posterClassification: string | null;

  @Column({ name: 'WarningMessage', type: 'text', nullable: true })
  warningMessage: string | null;

  @Column({ name: 'RewardText', type: 'text', nullable: true })
  rewardText: string | null;

  @Column({ name: 'RewardMin', type: 'integer', nullable: true })
  rewardMin: number | null;

  @Column({ name: 'RewardMax', type: 'integer', nullable: true })
  rewardMax: number | null;

  @Column({ name: 'Sex', type: 'text', nullable: true })
  sex: string | null;

  @Column({ name: 'Race', type: 'text', nullable: true })
  race: string | null;

  @Column({ name: 'Hair', type: 'text', nullable: true })
  hair: string | null;

  @Column({ name: 'Eyes', type: 'text', nullable: true })
  eyes: string | null;

  @Column({ name: 'HeightMin', type: 'integer', nullable: true })
  heightMin: number | null;

  @Column({ name: 'HeightMax', type: 'integer', nullable: true })
  heightMax: number | null;

  @Column({ name: 'WeightMin', type: 'integer', nullable: true })
  weightMin: number | null;

  @Column({ name: 'WeightMax', type: 'integer', nullable: true })
  weightMax: number | null;

  @Column({ name: 'ScarsAndMarks', type: 'text', nullable: true })
  scarsAndMarks: string | null;

  @Column({ name: 'Complexion', type: 'text', nullable: true })
  complexion: string | null;

  @Column({ name: 'Build', type: 'text', nullable: true })
  build: string | null;

  @Column({ name: 'Nationality', type: 'text', nullable: true })
  nationality: string | null;

  @Column({ name: 'PlaceOfBirth', type: 'text', nullable: true })
  placeOfBirth: string | null;

  @Column({ name: 'Ncic', type: 'text', nullable: true })
  ncic: string | null;

  @Column({
    name: 'PublicationDate',
    type: 'timestamp without time zone',
    nullable: true,
  })
  publicationDate: Date | null;

  @Column({
    name: 'ModifiedDate',
    type: 'timestamp without time zone',
    nullable: true,
  })
  modifiedDate: Date | null;

  @OneToMany(() => WantedImage, (img) => img.wantedPerson, { cascade: true })
  images: WantedImage[];

  @OneToMany(() => WantedAlias, (alias) => alias.wantedPerson, { cascade: true })
  aliases: WantedAlias[];

  @OneToMany(() => WantedSubject, (subject) => subject.wantedPerson, {
    cascade: true,
  })
  subjects: WantedSubject[];

  @OneToMany(() => WantedFile, (file) => file.wantedPerson, { cascade: true })
  files: WantedFile[];

  @OneToMany(() => SaveWantedPerson, (saved) => saved.wantedPerson)
  saveWantedPersons: SaveWantedPerson[];

  @OneToMany(() => LocationWantedPerson, (loc) => loc.wantedPerson)
  locationWantedPersons: LocationWantedPerson[];
}
