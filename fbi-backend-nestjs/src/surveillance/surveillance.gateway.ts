import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
} from '@nestjs/websockets';
import { randomUUID } from 'crypto';
import { IncomingMessage } from 'http';
import WebSocket from 'ws';
import { KeycloakJwtService } from '../auth/keycloak-jwt.service';
import { ConnectionMapping } from './connection-mapping.service';

const SIGNALR_RECORD_SEPARATOR = '\x1e';
const SIGNALR_PING_MESSAGE = JSON.stringify({ type: 6 }) + SIGNALR_RECORD_SEPARATOR;
const SIGNALR_HANDSHAKE_ACK = '{}' + SIGNALR_RECORD_SEPARATOR;
const KEEP_ALIVE_INTERVAL_MS = 15_000;

interface ClientSession {
  connectionId: string;
  userId: string;
  roles: string[];
  socket: WebSocket;
  handshakeCompleted: boolean;
}

/**
 * WebSocket gateway pe `/hubs/surveillance` compatibil cu protocolul
 * SignalR JSON Hub Protocol v1 (folosit de `@microsoft/signalr` in fbi-frontend
 * cu `skipNegotiation: true, transport: WebSockets`).
 */
@WebSocketGateway({ path: '/hubs/surveillance' })
@Injectable()
export class SurveillanceGateway
  implements
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  private readonly logger = new Logger(SurveillanceGateway.name);
  private readonly sessionsBySocket = new Map<WebSocket, ClientSession>();
  private readonly sessionsById = new Map<string, ClientSession>();
  private readonly groups = new Map<string, Set<string>>();
  private keepAliveTimer?: NodeJS.Timeout;

  constructor(
    private readonly keycloakJwtService: KeycloakJwtService,
    private readonly connectionMapping: ConnectionMapping,
  ) {}

  onModuleInit(): void {
    this.keepAliveTimer = setInterval(() => {
      for (const session of this.sessionsById.values()) {
        if (
          session.handshakeCompleted &&
          session.socket.readyState === WebSocket.OPEN
        ) {
          session.socket.send(SIGNALR_PING_MESSAGE);
        }
      }
    }, KEEP_ALIVE_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
    }
    for (const session of this.sessionsById.values()) {
      try {
        session.socket.close(1001, 'Server shutting down');
      } catch {
        // ignore close errors on shutdown
      }
    }
    this.sessionsById.clear();
    this.sessionsBySocket.clear();
    this.groups.clear();
  }

  async handleConnection(
    client: WebSocket,
    req: IncomingMessage,
  ): Promise<void> {
    const token = this.extractToken(req);
    if (!token) {
      this.logger.warn('Conexiune WebSocket respinsă: lipsește access_token.');
      client.close(4001, 'Unauthorized');
      return;
    }

    let user;
    try {
      user = await this.keycloakJwtService.verifyToken(token);
    } catch (err) {
      this.logger.warn(
        `Conexiune WebSocket respinsă: token invalid (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
      client.close(4001, 'Unauthorized');
      return;
    }

    const connectionId = randomUUID();
    const session: ClientSession = {
      connectionId,
      userId: user.sub,
      roles: user.roles,
      socket: client,
      handshakeCompleted: false,
    };

    this.sessionsBySocket.set(client, session);
    this.sessionsById.set(connectionId, session);
    this.connectionMapping.add(user.sub, connectionId);

    if (user.roles.includes('USER')) {
      this.addToGroup('Users', connectionId);
    }
    if (user.roles.includes('ADMIN')) {
      this.addToGroup('Admins', connectionId);
    }

    this.logger.log(
      `Client SignalR conectat: userId=${user.sub} connId=${connectionId}`,
    );

    client.on('message', (raw: WebSocket.RawData) => {
      this.handleRawMessage(session, raw);
    });
  }

  handleDisconnect(client: WebSocket): void {
    const session = this.sessionsBySocket.get(client);
    if (!session) return;

    this.sessionsBySocket.delete(client);
    this.sessionsById.delete(session.connectionId);
    this.connectionMapping.remove(session.userId, session.connectionId);

    for (const groupMembers of this.groups.values()) {
      groupMembers.delete(session.connectionId);
    }

    this.logger.log(
      `User deconectat: userId=${session.userId} connId=${session.connectionId}`,
    );
  }

  sendToAll(target: string, ...args: unknown[]): void {
    const payload = this.buildInvocationFrame(target, args);
    for (const session of this.sessionsById.values()) {
      this.sendFrame(session, payload);
    }
  }

  sendToGroup(groupName: string, target: string, ...args: unknown[]): void {
    const members = this.groups.get(groupName);
    if (!members || members.size === 0) return;

    const payload = this.buildInvocationFrame(target, args);
    for (const connectionId of members) {
      const session = this.sessionsById.get(connectionId);
      if (session) {
        this.sendFrame(session, payload);
      }
    }
  }

  sendToUser(userId: string, target: string, ...args: unknown[]): number {
    const connectionIds = this.connectionMapping.getConnections(userId);
    if (connectionIds.length === 0) return 0;

    const payload = this.buildInvocationFrame(target, args);
    let sent = 0;
    for (const connectionId of connectionIds) {
      const session = this.sessionsById.get(connectionId);
      if (session && this.sendFrame(session, payload)) {
        sent++;
      }
    }
    return sent;
  }

  private handleRawMessage(
    session: ClientSession,
    raw: WebSocket.RawData,
  ): void {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    const frames = text.split(SIGNALR_RECORD_SEPARATOR).filter((f) => f.length > 0);

    for (const frameText of frames) {
      let frame: Record<string, any>;
      try {
        frame = JSON.parse(frameText);
      } catch {
        continue;
      }

      if (!session.handshakeCompleted) {
        if (frame.protocol === 'json' && frame.version === 1) {
          session.handshakeCompleted = true;
          if (session.socket.readyState === WebSocket.OPEN) {
            session.socket.send(SIGNALR_HANDSHAKE_ACK);
          }
        } else {
          if (session.socket.readyState === WebSocket.OPEN) {
            session.socket.send(
              JSON.stringify({
                error: `Unsupported protocol: ${String(frame.protocol)}`,
              }) + SIGNALR_RECORD_SEPARATOR,
            );
            session.socket.close(1002, 'Unsupported SignalR protocol');
          }
        }
        continue;
      }

      // Type 6 = Ping, Type 7 = Close
      if (frame.type === 6) {
        if (session.socket.readyState === WebSocket.OPEN) {
          session.socket.send(SIGNALR_PING_MESSAGE);
        }
      } else if (frame.type === 7) {
        session.socket.close(1000, 'Closed by client');
      }
    }
  }

  private buildInvocationFrame(target: string, args: unknown[]): string {
    return (
      JSON.stringify({
        type: 1,
        target,
        arguments: args,
      }) + SIGNALR_RECORD_SEPARATOR
    );
  }

  private sendFrame(session: ClientSession, frame: string): boolean {
    if (
      !session.handshakeCompleted ||
      session.socket.readyState !== WebSocket.OPEN
    ) {
      return false;
    }
    try {
      session.socket.send(frame);
      return true;
    } catch (err) {
      this.logger.warn(
        `Eroare trimitere frame SignalR catre ${session.connectionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  private addToGroup(groupName: string, connectionId: string): void {
    let members = this.groups.get(groupName);
    if (!members) {
      members = new Set<string>();
      this.groups.set(groupName, members);
    }
    members.add(connectionId);
  }

  private extractToken(req: IncomingMessage): string | null {
    if (req.url) {
      try {
        const parsed = new URL(req.url, 'http://localhost');
        const queryToken = parsed.searchParams.get('access_token');
        if (queryToken) return queryToken;
      } catch {
        // ignore invalid URL
      }
    }

    const authHeader = req.headers['authorization'];
    if (typeof authHeader === 'string') {
      const [scheme, token] = authHeader.split(' ');
      if (scheme?.toLowerCase() === 'bearer' && token) {
        return token;
      }
    }

    return null;
  }
}
