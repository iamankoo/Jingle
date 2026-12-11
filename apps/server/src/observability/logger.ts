/**
 * Structured JSON logger (Fastify's built-in logger, pino) with the redaction
 * layer applied to every record, and the correlation ID attached automatically.
 */
import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { currentCorrelationId } from './correlation.js';
import { isSensitiveValue, REDACTED, redact } from './redact.js';

export type { Logger } from 'pino';

export interface LoggerSettings {
  readonly level: string;
  readonly role: string;
  readonly instanceId: string;
}

export function loggerOptions(settings: LoggerSettings): LoggerOptions {
  return {
    level: settings.level,
    base: { role: settings.role, instance: settings.instanceId },
    messageKey: 'msg',
    errorKey: 'err',
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      log(object) {
        const correlationId = currentCorrelationId();
        const safe = redact(object) as Record<string, unknown>;
        return correlationId && safe.correlationId === undefined ? { ...safe, correlationId } : safe;
      },
    },
    // Errors are reduced to class and code by the redaction layer; no default serializers.
    serializers: {},
    hooks: {
      // Message strings and interpolation arguments pass the same value checks.
      logMethod(args, method) {
        const safe = args.map((arg) =>
          typeof arg === 'string' ? (isSensitiveValue(arg) ? REDACTED : arg) : arg,
        ) as Parameters<typeof method>;
        method.apply(this, safe);
      },
    },
  };
}

export function createLogger(settings: LoggerSettings, destination?: DestinationStream): Logger {
  return destination ? pino(loggerOptions(settings), destination) : pino(loggerOptions(settings));
}
