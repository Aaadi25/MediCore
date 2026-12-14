import pino from 'pino';
// Structured JSON logs. Never log bodies, tokens or patient content.
export const log = pino({ level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'), redact: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.token'] });
