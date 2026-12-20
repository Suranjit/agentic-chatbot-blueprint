import { pino, type Logger } from 'pino';

export type { Logger };

/** JSON logs to stdout. Never log message text, tokens or secrets. */
export const logger = (name: string): Logger =>
  pino({
    name,
    level: process.env.LOG_LEVEL ?? 'info',
    redact: ['req.headers.authorization', '*.password', '*.token'],
  });
