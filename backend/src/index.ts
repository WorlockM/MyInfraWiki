import fs from 'fs';
import path from 'path';
import { openDatabase } from './db';
import { seedDemoContent } from './seed';
import { purgeExpiredTrash, rebuildFts } from './store';
import { createUploadCleaner } from './uploads';
import { createApp } from './app';

const PORT = Number(process.env.PORT) || 3001;
const NODE_ENV = process.env.NODE_ENV || 'development';
const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, '..', 'wiki.db');
const UPLOADS_PATH = process.env.UPLOADS_PATH || path.join(__dirname, '..', 'uploads');
const FRAME_ANCESTORS = (process.env.FRAME_ANCESTORS || '').trim();

fs.mkdirSync(UPLOADS_PATH, { recursive: true });

const db = openDatabase(DB_PATH);
seedDemoContent(db);
rebuildFts(db);

const cleaner = createUploadCleaner(db, UPLOADS_PATH);

// Hourly: purge trash past its retention period and delete unreferenced uploads
function maintenance() {
  try {
    purgeExpiredTrash(db);
  } catch (err) {
    console.error('Error purging trash:', err);
  }
  cleaner.run();
}
maintenance();
const maintenanceTimer = setInterval(maintenance, 60 * 60 * 1000);
maintenanceTimer.unref();

const app = createApp({
  db,
  uploadsPath: UPLOADS_PATH,
  cleaner,
  frontendDist: NODE_ENV === 'production' ? path.join(__dirname, '..', 'frontend', 'dist') : null,
  enableCors: NODE_ENV !== 'production',
  frameAncestors: FRAME_ANCESTORS,
});

const server = app.listen(PORT, () => {
  console.log(`MyInfraWiki backend running on port ${PORT} (${NODE_ENV})`);
  console.log(`Database: ${DB_PATH}`);
  console.log(`Uploads: ${UPLOADS_PATH}`);
});

// Graceful shutdown: finish open requests, then close the database (which
// also checkpoints the WAL into wiki.db)
function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  clearInterval(maintenanceTimer);
  cleaner.stop();
  const exit = () => {
    if (db.open) db.close();
    process.exit(0);
  };
  server.close(exit);
  server.closeIdleConnections();
  // Don't hang on lingering keep-alive connections (Docker kills after 10s)
  setTimeout(exit, 8000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
