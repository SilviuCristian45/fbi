import { WantedPerson } from './wanted-person.entity';
import { WantedImage } from './wanted-image.entity';
import { WantedFile } from './wanted-file.entity';
import { WantedAlias } from './wanted-alias.entity';
import { WantedSubject } from './wanted-subject.entity';
import { SaveWantedPerson } from './save-wanted-person.entity';
import { LocationWantedPerson } from './location-wanted-person.entity';
import { PersonMatchResult } from './person-match-result.entity';
import { User } from './user.entity';

export {
  WantedPerson,
  WantedImage,
  WantedFile,
  WantedAlias,
  WantedSubject,
  SaveWantedPerson,
  LocationWantedPerson,
  PersonMatchResult,
  User,
};

export const ALL_ENTITIES = [
  WantedPerson,
  WantedImage,
  WantedFile,
  WantedAlias,
  WantedSubject,
  SaveWantedPerson,
  LocationWantedPerson,
  PersonMatchResult,
  User,
];
