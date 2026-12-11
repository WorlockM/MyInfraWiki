import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import type { DB } from './db';
import { UploadCleaner, UploadRejectedError } from './uploads';
import { pagesRouter } from './routes/pages';
import { trashRouter } from './routes/trash';
import { exportRouter } from './routes/export';

export interface AppContext {
  db: DB;
  uploadsPath: string;
  cleaner: UploadCleaner;
}

export interface AppOptions extends AppContext {
  // Directory with the built frontend to serve, or null (development)
  frontendDist: string | null;
  // Allow cross-origin requests (development, where Vite runs on another port)
  enableCors: boolean;
  // Origins allowed to embed the wiki in a frame (CSP frame-ancestors), e.g.
  // "https://homeassistant.example.com". Empty: no framing at all.
  frameAncestors: string;
}

export function createApp(options: AppOptions): express.Express {
  const { db, frontendDist, enableCors, frameAncestors } = options;
  const app = express();
  app.disable('x-powered-by');

  // Security headers. Framing is denied by default: the app has no login, so
  // a hostile page that frames it could trick a click on "Empty trash" (the
  // cross-site check below does not help, as framed requests are same-origin).
  app.use((_req: Request, res: Response, next: NextFunction) => {
    if (frameAncestors) {
      res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${frameAncestors}`);
    } else {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  // CORS is only needed in development, where the Vite dev server proxies
  // from another port. In production the backend serves the frontend
  // same-origin, and an open CORS policy would let any website read and
  // modify the wiki.
  if (enableCors) app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  // Reject state-changing API requests that the browser marks as coming from
  // another site. The app has no authentication of its own, so without this
  // any web page could make the browser submit a form to the wiki (creating
  // pages, restoring versions, uploading files) — and behind a cookie-based
  // auth proxy the browser would even attach the login session.
  // Sec-Fetch-Site is sent by all current browsers; requests without it
  // (curl, scripts) are not browser-initiated and are allowed.
  const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const site = req.get('Sec-Fetch-Site');
    if (site && site !== 'same-origin' && site !== 'none') {
      return res.status(403).json({ error: 'Cross-site requests are not allowed' });
    }
    next();
  });

  // Serve uploaded files. nosniff + attachment keep uploads inert: a crafted
  // SVG or HTML file downloads instead of executing scripts same-origin.
  // <img> tags render images regardless of Content-Disposition.
  app.use(
    '/uploads',
    express.static(options.uploadsPath, {
      setHeaders: (res) => res.setHeader('Content-Disposition', 'attachment'),
    })
  );

  // GET /api/health - liveness check for Docker healthchecks and monitoring
  app.get('/api/health', (_req: Request, res: Response) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ status: 'ok' });
    } catch {
      res.status(500).json({ status: 'error' });
    }
  });

  app.use('/api', pagesRouter(options));
  app.use('/api', trashRouter(options));
  app.use('/api', exportRouter(options));

  // Unknown API routes must return 404 instead of falling through to index.html
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  if (frontendDist && fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  // Error handling middleware
  app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    // Upload validation errors (file too large, disallowed type) and
    // malformed JSON bodies are client errors
    if (err instanceof multer.MulterError || err instanceof UploadRejectedError) {
      return res.status(400).json({ error: err.message });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
