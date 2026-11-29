import path from 'node:path';

const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';

const jwtSecret = process.env.JWT_SECRET ?? (isTest ? 'test-secret-not-for-production' : '');
if (!jwtSecret || (jwtSecret === 'change-me' && process.env.NODE_ENV === 'production')) {
  throw new Error('JWT_SECRET must be set (see server/.env.example)');
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  mongoUrl: process.env.MONGO_URL ?? 'mongodb://localhost:27017/sdw',
  jwtSecret,
  uploadDir: path.resolve(process.env.UPLOAD_DIR ?? 'uploads'),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  seedOnStart: process.env.SEED_ON_START !== 'false',
  purgeIntervalMs: Number(process.env.PURGE_INTERVAL_MS ?? 10 * 60 * 1000),
  maxFileBytes: 5 * 1024 * 1024,
  trashRetentionMs: 7 * 24 * 60 * 60 * 1000,
  sessionMaxAgeMs: 8 * 60 * 60 * 1000,
  maxLinkMinutes: 7 * 24 * 60,
};
