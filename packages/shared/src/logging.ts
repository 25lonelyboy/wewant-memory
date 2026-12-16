import pino from 'pino';

const LOG_REDACTED = '[REDACTED]';
const LOG_CIRCULAR = '[Circular]';

const SENSITIVE_KEY_SUFFIXES = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'cookie',
  'credential',
  'credentials',
  'privatekey',
] as const;

const KNOWLEDGE_BODY_KEY_SUFFIXES = ['content', 'body', 'markdown'] as const;

const EXACT_KNOWLEDGE_BODY_KEYS = new Set(['text', 'knowledgebody']);

function normalizeLogKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isRedactedLogKey(key: string): boolean {
  const normalized = normalizeLogKey(key);
  if (EXACT_KNOWLEDGE_BODY_KEYS.has(normalized)) {
    return true;
  }
  return [...SENSITIVE_KEY_SUFFIXES, ...KNOWLEDGE_BODY_KEY_SUFFIXES].some(
    (suffix) => normalized === suffix || normalized.endsWith(suffix),
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function redactLogObject(
  record: Record<string, unknown>,
  seen: WeakSet<object>,
): Record<string, unknown> {
  seen.add(record);
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    redacted[key] = isRedactedLogKey(key) ? LOG_REDACTED : redactLogValue(value, seen);
  }
  seen.delete(record);
  return redacted;
}

function redactLogValue(value: unknown, seen: WeakSet<object>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return LOG_CIRCULAR;
    }
    seen.add(value);
    const redacted = value.map((item) => redactLogValue(item, seen));
    seen.delete(value);
    return redacted;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) {
      return LOG_CIRCULAR;
    }
    return redactLogObject(value, seen);
  }
  return value;
}

function redactLogRecord(record: Record<string, unknown>): Record<string, unknown> {
  return redactLogObject(record, new WeakSet());
}

function withRedactedChildren(logger: pino.Logger): pino.Logger {
  const originalChild = logger.child.bind(logger);
  logger.child = ((bindings: unknown, options?: pino.ChildLoggerOptions) => {
    const source =
      bindings !== null && typeof bindings === 'object'
        ? (bindings as Record<string, unknown>)
        : {};
    const child = originalChild(redactLogRecord(source) as pino.Bindings, options);
    return withRedactedChildren(child);
  }) as unknown as pino.Logger['child'];
  return logger;
}

export type LogDestination = pino.DestinationStream;

export interface CreateLoggerOptions {
  level?: string;
  destination?: LogDestination;
}

export function createLogger(options: CreateLoggerOptions = {}): pino.Logger {
  const logger = pino(
    {
      level: options.level ?? 'info',
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        log: redactLogRecord,
        bindings: redactLogRecord,
      },
    },
    options.destination,
  );
  return withRedactedChildren(logger);
}
