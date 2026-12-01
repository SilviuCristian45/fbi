import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as amqp from 'amqplib';
import { RabbitMqConfig } from '../config/configuration';
import { SurveillanceGateway } from '../surveillance/surveillance.gateway';

export interface AnalyzeFaceCommandPayload {
  reportId: number;
  imageUrl: string;
}

export interface AnalysisFinishedEventPayload {
  reportId?: number;
  ReportId?: number;
  success?: boolean;
  Success?: boolean;
}

@Injectable()
export class RabbitMqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqService.name);
  private readonly config: RabbitMqConfig;
  private connection: amqp.ChannelModel | null = null;
  private channel: amqp.Channel | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly surveillanceGateway: SurveillanceGateway,
  ) {
    this.config = this.configService.get<RabbitMqConfig>('rabbitMq')!;
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    void this.connectWithRetry();
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      await this.channel?.close();
    } catch {
      // ignore
    }
    try {
      await this.connection?.close();
    } catch {
      // ignore
    }
    this.channel = null;
    this.connection = null;
  }

  private async connectWithRetry(): Promise<void> {
    if (this.isShuttingDown) return;

    try {
      const { host, port, username, password, analysisQueue, finishedQueue } =
        this.config;
      const url = `amqp://${encodeURIComponent(username)}:${encodeURIComponent(
        password,
      )}@${host}:${port}/`;

      this.logger.log(
        `Conectare RabbitMQ la ${host}:${port} (send=${analysisQueue}, receive=${finishedQueue})...`,
      );

      const connection = await amqp.connect(url, { heartbeat: 60 });
      this.connection = connection;

      connection.on('error', (err) => {
        this.logger.error(`Eroare conexiune RabbitMQ: ${err.message}`);
      });

      connection.on('close', () => {
        this.channel = null;
        this.connection = null;
        if (!this.isShuttingDown) {
          this.logger.warn(
            'Conexiunea RabbitMQ s-a închis. Reîncerc în 5 secunde...',
          );
          this.scheduleReconnect();
        }
      });

      const channel = await connection.createChannel();
      this.channel = channel;

      await channel.assertQueue(analysisQueue, { durable: true });
      await channel.assertQueue(finishedQueue, { durable: true });

      await channel.consume(
        finishedQueue,
        (msg) => {
          if (!msg) return;
          this.handleAnalysisFinished(msg);
        },
        { noAck: false },
      );

      this.logger.log(
        `RabbitMQ conectat. Ascult coada "${finishedQueue}" pentru rezultate AI.`,
      );
    } catch (err) {
      this.logger.warn(
        `Nu am putut conecta la RabbitMQ (${
          err instanceof Error ? err.message : String(err)
        }). Reîncerc în 5 secunde...`,
      );
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectWithRetry();
    }, 5000);
  }

  private handleAnalysisFinished(msg: amqp.ConsumeMessage): void {
    try {
      const parsed = JSON.parse(
        msg.content.toString('utf8'),
      ) as AnalysisFinishedEventPayload;
      const reportId = parsed.reportId ?? parsed.ReportId;

      if (reportId === undefined || reportId === null) {
        this.logger.warn(
          `Mesaj invalid pe ${this.config.finishedQueue}: ${msg.content.toString('utf8')}`,
        );
        this.channel?.ack(msg);
        return;
      }

      this.logger.log(
        `⚡ [SignalR] Notifying clients about Report #${reportId}`,
      );

      this.surveillanceGateway.sendToAll('ReportProcessed', {
        reportId,
        status: 'COMPLETED',
      });

      this.channel?.ack(msg);
    } catch (err) {
      this.logger.error(
        `Eroare procesare mesaj ${this.config.finishedQueue}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      this.channel?.ack(msg);
    }
  }

  /**
   * Publica comanda AnalyzeFace in formatul envelope MassTransit asteptat de
   * `face-recog-microservice/main.py` (`json.loads(body)["message"]`).
   */
  async publishAnalyzeFace(payload: AnalyzeFaceCommandPayload): Promise<void> {
    if (!this.channel) {
      throw new Error('RabbitMQ nu este conectat.');
    }

    const envelope = {
      message: {
        reportId: payload.reportId,
        imageUrl: payload.imageUrl,
      },
    };

    await this.channel.assertQueue(this.config.analysisQueue, {
      durable: true,
    });

    const sent = this.channel.sendToQueue(
      this.config.analysisQueue,
      Buffer.from(JSON.stringify(envelope), 'utf8'),
      {
        persistent: true,
        contentType: 'application/json',
      },
    );

    if (!sent) {
      this.logger.warn(
        `Buffer-ul RabbitMQ este plin la trimiterea raportului #${payload.reportId}.`,
      );
    }
  }
}
