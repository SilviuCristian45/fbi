import {
  parseNpgsqlConnectionString,
  stripQueuePrefix,
} from './configuration';

describe('Configuration helpers', () => {
  it('parses Npgsql connection strings from docker-compose.yaml', () => {
    const parsed = parseNpgsqlConnectionString(
      'Host=db;Port=5432;Database=fbi;Username=fbi;Password=secret_pass',
    );
    expect(parsed).toEqual({
      host: 'db',
      port: 5432,
      database: 'fbi',
      username: 'fbi',
      password: 'secret_pass',
    });
  });

  it('strips MassTransit queue: prefix when present', () => {
    expect(stripQueuePrefix('queue:face-analysis-queue')).toBe(
      'face-analysis-queue',
    );
    expect(stripQueuePrefix('analysis-finished-queue')).toBe(
      'analysis-finished-queue',
    );
  });
});
