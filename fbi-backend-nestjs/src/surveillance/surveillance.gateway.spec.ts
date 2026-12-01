import { EventEmitter } from 'events';
import { IncomingMessage } from 'http';
import WebSocket from 'ws';
import { KeycloakJwtService } from '../auth/keycloak-jwt.service';
import { ConnectionMapping } from './connection-mapping.service';
import { SurveillanceGateway } from './surveillance.gateway';

class MockSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: string[] = [];
  closedWith?: { code: number; reason: string };

  send(data: string) {
    this.sent.push(data);
  }

  close(code: number, reason: string) {
    this.readyState = WebSocket.CLOSED;
    this.closedWith = { code, reason };
  }
}

describe('SurveillanceGateway (SignalR JSON protocol)', () => {
  let gateway: SurveillanceGateway;
  let connectionMapping: ConnectionMapping;
  let jwtService: jest.Mocked<KeycloakJwtService>;

  beforeEach(() => {
    connectionMapping = new ConnectionMapping();
    jwtService = {
      verifyToken: jest.fn(),
    } as any;
    gateway = new SurveillanceGateway(jwtService, connectionMapping);
  });

  afterEach(() => {
    gateway.onModuleDestroy();
  });

  it('rejects connections without a token', async () => {
    const socket = new MockSocket();
    await gateway.handleConnection(
      socket as any,
      { url: '/hubs/surveillance', headers: {} } as IncomingMessage,
    );
    expect(socket.closedWith?.code).toBe(4001);
  });

  it('completes SignalR handshake and routes events by group, user, and all', async () => {
    jwtService.verifyToken.mockResolvedValue({
      sub: 'user-1',
      preferredUsername: 'agent1',
      roles: ['ADMIN', 'USER'],
    });

    const tab1 = new MockSocket();
    const tab2 = new MockSocket();

    await gateway.handleConnection(
      tab1 as any,
      {
        url: '/hubs/surveillance?access_token=valid-token',
        headers: {},
      } as IncomingMessage,
    );
    await gateway.handleConnection(
      tab2 as any,
      {
        url: '/hubs/surveillance?access_token=valid-token',
        headers: {},
      } as IncomingMessage,
    );

    // SignalR client handshake
    tab1.emit('message', '{"protocol":"json","version":1}\x1e');
    tab2.emit('message', '{"protocol":"json","version":1}\x1e');

    expect(tab1.sent[0]).toBe('{}\x1e');
    expect(tab2.sent[0]).toBe('{}\x1e');

    // Group broadcast
    gateway.sendToGroup('Admins', 'ReceiveActivity', 'Hello admin');
    expect(tab1.sent[1]).toBe(
      JSON.stringify({
        type: 1,
        target: 'ReceiveActivity',
        arguments: ['Hello admin'],
      }) + '\x1e',
    );

    // Disconnecting one tab must keep the second tab receiving alerts
    gateway.handleDisconnect(tab1 as any);
    expect(connectionMapping.getConnections('user-1')).toHaveLength(1);

    const sentCount = gateway.sendToUser('user-1', 'ReceiveActivity', 'Nearby!');
    expect(sentCount).toBe(1);
    expect(tab2.sent[tab2.sent.length - 1]).toContain('Nearby!');
  });
});
