import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { loadAppConfig } from '../config/configuration';
import { ALL_ENTITIES } from './entities';
import { InitialFbiSchema1700000000000 } from './migrations/1700000000000-InitialFbiSchema';

const config = loadAppConfig();

export default new DataSource({
  type: 'postgres',
  host: config.db.host,
  port: config.db.port,
  username: config.db.username,
  password: config.db.password,
  database: config.db.database,
  entities: ALL_ENTITIES,
  migrations: [InitialFbiSchema1700000000000],
  synchronize: false,
});
