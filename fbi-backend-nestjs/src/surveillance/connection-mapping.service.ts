import { Injectable } from '@nestjs/common';

@Injectable()
export class ConnectionMapping {
  private readonly connections = new Map<string, Set<string>>();

  add(userId: string, connectionId: string): void {
    let userConnections = this.connections.get(userId);
    if (!userConnections) {
      userConnections = new Set<string>();
      this.connections.set(userId, userConnections);
    }
    userConnections.add(connectionId);
  }

  getConnections(userId: string | null | undefined): string[] {
    if (!userId) return [];
    const userConnections = this.connections.get(userId);
    return userConnections ? Array.from(userConnections) : [];
  }

  /**
   * Sterge doar conexiunea deconectata (nu toate tab-urile utilizatorului).
   */
  remove(userId: string, connectionId?: string): void {
    if (!connectionId) {
      this.connections.delete(userId);
      return;
    }
    const userConnections = this.connections.get(userId);
    if (!userConnections) return;
    userConnections.delete(connectionId);
    if (userConnections.size === 0) {
      this.connections.delete(userId);
    }
  }
}
