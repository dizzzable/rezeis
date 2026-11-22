import { ArgumentsHost, Catch, Logger, type WsExceptionFilter } from '@nestjs/common';

@Catch()
export class LoggingWsExceptionFilter implements WsExceptionFilter {
  private readonly logger = new Logger('RealtimeWs');

  public catch(exception: unknown, host: ArgumentsHost): void {
    const ws = host.switchToWs();
    const pattern = attempt(() => ws.getPattern());
    const client = attempt(() => ws.getClient<{ readonly id?: unknown } | undefined>());
    const event = typeof pattern === 'string' || typeof pattern === 'number' ? String(pattern) : 'connection';
    const socket = typeof client?.id === 'string' ? client.id : 'unknown';
    this.logger.error(`Realtime exception (event=${event}, socket=${socket}): ${describeError(exception)}`);
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ''}`;
  }
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
