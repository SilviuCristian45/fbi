import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { randomUUID } from 'crypto';

/**
 * Suport optional pentru clientii SignalR care nu seteaza `skipNegotiation: true`.
 */
@ApiExcludeController()
@Controller('hubs/surveillance')
export class SurveillanceNegotiateController {
  @Post('negotiate')
  @HttpCode(HttpStatus.OK)
  negotiate() {
    const connectionId = randomUUID();
    return {
      negotiateVersion: 1,
      connectionId,
      connectionToken: connectionId,
      availableTransports: [
        {
          transport: 'WebSockets',
          transferFormats: ['Text'],
        },
      ],
    };
  }
}
