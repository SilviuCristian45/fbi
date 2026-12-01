import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiResponse } from '../dto/api-response.dto';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();

      // Daca raspunsul este deja in format ApiResponse, il trimitem direct
      if (
        body &&
        typeof body === 'object' &&
        'type' in body &&
        'message' in body &&
        Array.isArray((body as any).message)
      ) {
        response.status(status).json(body);
        return;
      }

      let messages: string[];
      if (typeof body === 'string') {
        messages = [body];
      } else if (body && typeof body === 'object' && 'message' in body) {
        const msg = (body as any).message;
        messages = Array.isArray(msg) ? msg.map(String) : [String(msg)];
      } else {
        messages = [exception.message || 'Eroare HTTP'];
      }

      response.status(status).json(ApiResponse.error(messages));
      return;
    }

    this.logger.error(
      'A apărut o eroare neașteptată.',
      exception instanceof Error ? exception.stack : String(exception),
    );

    const errorMessage =
      exception instanceof Error && exception.message
        ? exception.message
        : 'A apărut o eroare internă. Te rugăm să încerci mai târziu.';

    response
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json(ApiResponse.error(errorMessage));
  }
}
