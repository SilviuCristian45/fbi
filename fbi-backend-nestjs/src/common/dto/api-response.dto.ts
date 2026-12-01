export type ResponseType = 'Success' | 'Warn' | 'Error';

export class ApiResponse<T> {
  data: T | null;
  message: string[];
  type: ResponseType;

  constructor(data: T | null, message: string[], type: ResponseType) {
    this.data = data;
    this.message = message;
    this.type = type;
  }

  static success<T>(
    data: T,
    message: string | string[] = 'Operațiune reușită',
  ): ApiResponse<T> {
    const messages = Array.isArray(message) ? message : [message];
    return new ApiResponse<T>(data, messages, 'Success');
  }

  static error<T = null>(error: string | string[]): ApiResponse<T> {
    const messages = Array.isArray(error) ? error : [error];
    return new ApiResponse<T>(null, messages, 'Error');
  }

  static warn<T>(data: T, message: string): ApiResponse<T> {
    return new ApiResponse<T>(data, [message], 'Warn');
  }
}
