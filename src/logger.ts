export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function resolveLevel(): LogLevel {
  const fromEnv = (process.env.LOG_LEVEL ?? '').toLowerCase();
  if (fromEnv === 'debug' || fromEnv === 'info' || fromEnv === 'warn' || fromEnv === 'error') {
    return fromEnv;
  }
  return 'info';
}

/**
 * Minimal, dependency-free structured logger. Errors and warnings go to stderr;
 * everything else to stdout. The active level is read once from LOG_LEVEL.
 */
export class Logger {
  constructor(
    private readonly scope: string,
    private readonly level: LogLevel = resolveLevel(),
  ) {}

  child(childScope: string): Logger {
    return new Logger(`${this.scope}:${childScope}`, this.level);
  }

  debug(message: string, meta?: unknown): void {
    this.emit('debug', message, meta);
  }

  info(message: string, meta?: unknown): void {
    this.emit('info', message, meta);
  }

  warn(message: string, meta?: unknown): void {
    this.emit('warn', message, meta);
  }

  error(message: string, meta?: unknown): void {
    this.emit('error', message, meta);
  }

  private emit(level: LogLevel, message: string, meta?: unknown): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) {
      return;
    }
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] (${this.scope}) ${message}`;
    const sink = level === 'warn' || level === 'error' ? console.error : console.log;
    if (meta === undefined) {
      sink(line);
    } else {
      sink(line, meta);
    }
  }
}

export const rootLogger = new Logger('jito-mev-protect');
