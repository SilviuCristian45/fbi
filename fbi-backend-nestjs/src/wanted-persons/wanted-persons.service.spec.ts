import { generateDossierPdf } from './pdf-dossier.generator';
import {
  calculateDistanceKm,
  WantedPersonsService,
} from './wanted-persons.service';

describe('WantedPersonsService & PDF Dossier', () => {
  it('calculates Haversine distance accurately', () => {
    // Same point -> 0 km
    expect(calculateDistanceKm(44.4268, 26.1025, 44.4268, 26.1025)).toBe(0);
    // Bucharest center to ~5km north
    const dist = calculateDistanceKm(44.4268, 26.1025, 44.4718, 26.1025);
    expect(dist).toBeGreaterThan(4.5);
    expect(dist).toBeLessThan(5.5);
  });

  it('generates a valid PDF buffer for a dossier with sightings', async () => {
    const buffer = await generateDossierPdf({
      name: 'John Doe',
      description: 'Wanted for testing.',
      sightings: [
        {
          reportedBy: 'agent01',
          time: new Date('2026-12-01T12:00:00Z'),
          details: 'Spotted downtown',
          lat: 44.4268,
          lng: 26.1025,
        },
      ],
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('normalizes "no image" placeholder and skips RabbitMQ when reporting without a photo', async () => {
    const locationRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 42 })),
    };
    const userRepo = {
      find: jest.fn(async () => [
        { id: 1, userId: 'nearby-user', latitude: 44.43, longitude: 26.1 },
        { id: 2, userId: 'far-user', latitude: 46.77, longitude: 23.62 },
      ]),
    };
    const gateway = {
      sendToAll: jest.fn(),
      sendToUser: jest.fn(() => 1),
      sendToGroup: jest.fn(),
    };
    const rabbitMq = {
      publishAnalyzeFace: jest.fn(),
    };

    const service = new WantedPersonsService(
      {} as any,
      {} as any,
      {} as any,
      locationRepo as any,
      userRepo as any,
      gateway as any,
      rabbitMq as any,
    );

    const res = await service.reportLocation(
      {
        wantedId: 7,
        lat: 44.4268,
        lng: 26.1025,
        details: 'Văzut pe stradă',
        fileUrl: 'no image',
      },
      'reporter-1',
      'agent1',
    );

    expect(res).toEqual({ isSuccess: true });
    expect(locationRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ fileUrl: '' }),
    );
    expect(gateway.sendToAll).toHaveBeenCalledWith(
      'ReceiveLocation',
      expect.objectContaining({ id: 42, fileUrl: '' }),
    );
    expect(gateway.sendToUser).toHaveBeenCalledTimes(1);
    expect(gateway.sendToUser).toHaveBeenCalledWith(
      'nearby-user',
      'ReceiveActivity',
      expect.stringContaining('ID-ul 7'),
    );
    expect(rabbitMq.publishAnalyzeFace).not.toHaveBeenCalled();
  });

  it('publishes AnalyzeFaceCommand to RabbitMQ when report includes a photo', async () => {
    const locationRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 99 })),
    };
    const userRepo = { find: jest.fn(async () => []) };
    const gateway = { sendToAll: jest.fn(), sendToUser: jest.fn() };
    const rabbitMq = { publishAnalyzeFace: jest.fn(async () => undefined) };

    const service = new WantedPersonsService(
      {} as any,
      {} as any,
      {} as any,
      locationRepo as any,
      userRepo as any,
      gateway as any,
      rabbitMq as any,
    );

    await service.reportLocation(
      {
        wantedId: 5,
        lat: 44.4268,
        lng: 26.1025,
        details: 'Cu poză',
        fileUrl: 'http://localhost:8088/files/test.jpg',
      },
      'reporter-1',
      'agent1',
    );

    expect(rabbitMq.publishAnalyzeFace).toHaveBeenCalledWith({
      reportId: 99,
      imageUrl: 'http://localhost:8088/files/test.jpg',
    });
  });
});
