import express from 'express';
import cookieParser from 'cookie-parser';
import { authRouter, authenticate } from './auth.js';
import { errorHandler } from './errors.js';
import { documentsRouter } from './routes/documents.js';
import { adminRouter, directoryRouter } from './routes/admin.js';
import { publicRouter } from './routes/public.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Unauthenticated surface: login, and token-scoped public links. Nothing else.
  app.use('/api/auth', authRouter);
  app.use('/api/public', publicRouter);

  // Everything below requires a session; the user and groups are reloaded on every request.
  app.use('/api', authenticate);
  app.use('/api/documents', documentsRouter);
  app.use('/api/directory', directoryRouter);
  app.use('/api/admin', adminRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(errorHandler);
  return app;
}
