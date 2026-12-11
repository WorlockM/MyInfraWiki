import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import multer from 'multer';
import type { DB } from './db';

// The client controls both the MIME type and the filename, so uploads are
// validated on the stored extension (which determines how the file is later
// served) rather than on the MIME type alone.
export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'];
export const ATTACHMENT_EXTENSIONS = [
  ...IMAGE_EXTENSIONS,
  '.pdf', '.txt', '.md', '.log', '.conf', '.cfg', '.ini', '.example',
  '.json', '.yaml', '.yml', '.toml', '.xml', '.csv', '.tsv',
  '.zip', '.gz', '.tgz', '.tar', '.7z',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.pem', '.crt', '.pub', '.sql', '.ps1', '.sh', '.bak',
];

// Thrown for a rejected file type; the error handler turns it into a 400
export class UploadRejectedError extends Error {}

// Multer decodes the original filename as latin1; restore UTF-8
export function originalName(file: Express.Multer.File): string {
  return Buffer.from(file.originalname, 'latin1').toString('utf8');
}

function extensionFilter(allowed: string[]): multer.Options['fileFilter'] {
  return (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new UploadRejectedError(`File type "${ext || 'none'}" is not allowed`));
    }
  };
}

export function createUploaders(uploadsPath: string) {
  const image = multer({
    storage: multer.diskStorage({
      destination: uploadsPath,
      filename: (_req, file, cb) => cb(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: extensionFilter(IMAGE_EXTENSIONS),
  });

  // Attachments keep a readable filename so downloads aren't just a UUID.
  // The sanitised charset is URL-safe, the random prefix prevents collisions.
  const attachment = multer({
    storage: multer.diskStorage({
      destination: uploadsPath,
      filename: (_req, file, cb) => {
        const base = path
          .basename(originalName(file))
          .replace(/[^A-Za-z0-9._-]+/g, '_')
          .slice(-80)
          .toLowerCase();
        cb(null, `${randomUUID().slice(0, 8)}_${base}`);
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024 },
    fileFilter: extensionFilter(ATTACHMENT_EXTENSIONS),
  });

  return { image, attachment };
}

// Files younger than this are always kept: an upload that is still being
// edited into a page has no reference yet.
export const UPLOAD_GRACE_MS = 24 * 60 * 60 * 1000;

// Delay between a change that may orphan uploads and the cleanup run, so a
// burst of saves leads to a single scan
const CLEANUP_DEBOUNCE_MS = 60 * 1000;

// Deliberately broad: anything up to a quote, whitespace or URL delimiter
// counts as a reference, so an unusual file name is kept rather than deleted
const UPLOAD_REF = /\/uploads\/([^"'\s<>?#)]+)/g;

export interface UploadCleaner {
  // Delete unreferenced uploads now; returns the deleted file names
  run(): string[];
  // Run soon, after a quiet period
  schedule(): void;
  stop(): void;
}

// Deletes uploaded files that are no longer referenced by any page (trashed
// pages included) or any version snapshot
export function createUploadCleaner(db: DB, uploadsPath: string): UploadCleaner {
  let timer: NodeJS.Timeout | null = null;

  const run = (): string[] => {
    const deleted: string[] = [];
    try {
      const files = fs.readdirSync(uploadsPath);
      if (files.length === 0) return deleted;

      const referenced = new Set<string>();
      const collect = (sql: string) => {
        for (const row of db.prepare(sql).iterate() as Iterable<{ content: string }>) {
          for (const m of row.content.matchAll(UPLOAD_REF)) {
            referenced.add(m[1]);
            try {
              referenced.add(decodeURIComponent(m[1]));
            } catch {
              // not URI-encoded
            }
          }
        }
      };
      collect("SELECT content FROM pages WHERE content LIKE '%/uploads/%'");
      collect("SELECT content FROM page_versions WHERE content LIKE '%/uploads/%'");

      const now = Date.now();
      for (const file of files) {
        if (referenced.has(file)) continue;
        const filePath = path.join(uploadsPath, file);
        try {
          const stat = fs.statSync(filePath);
          if (!stat.isFile() || now - stat.mtimeMs < UPLOAD_GRACE_MS) continue;
          fs.unlinkSync(filePath);
          deleted.push(file);
        } catch (err) {
          console.error(`Failed to delete orphaned upload ${file}:`, err);
        }
      }
    } catch (err) {
      console.error('Error during upload cleanup:', err);
    }
    return deleted;
  };

  return {
    run,
    schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        run();
      }, CLEANUP_DEBOUNCE_MS);
      timer.unref();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
