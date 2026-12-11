import { Router, Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { ZipArchive } from 'archiver';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { AppContext } from '../app';

// Make a page title safe to use as a file or directory name in the zip
function safeFilename(title: string): string {
  const cleaned = title
    .replace(/[/\\:*?"<>|#%]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'Untitled';
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// Start a zip download; errors after the headers are sent abort the response
function startZip(res: Response, filename: string): ZipArchive {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  const archive = new ZipArchive({ zlib: { level: 9 } });
  archive.on('warning', (err) => console.warn('Zip warning:', err));
  archive.on('error', (err) => {
    console.error('Zip failed:', err);
    res.destroy(err);
  });
  archive.pipe(res);
  return archive;
}

export function exportRouter({ db, uploadsPath }: AppContext): Router {
  const router = Router();

  // GET /api/export - the entire wiki as a zip of Markdown files, organised
  // in directories following the page hierarchy, plus all uploads. Readable
  // without MyInfraWiki, but not a restorable backup: see /api/backup.
  router.get('/export', (_req: Request, res: Response) => {
    try {
      const pages = db
        .prepare(
          'SELECT id, title, content, parent_id FROM pages WHERE deleted_at IS NULL ORDER BY position ASC, created_at ASC'
        )
        .all() as { id: string; title: string; content: string; parent_id: string | null }[];

      // Group pages by parent; pages with a missing parent become root pages
      const ids = new Set(pages.map((p) => p.id));
      const childrenOf = new Map<string | null, typeof pages>();
      for (const p of pages) {
        const key = p.parent_id && ids.has(p.parent_id) ? p.parent_id : null;
        const list = childrenOf.get(key) ?? [];
        list.push(p);
        childrenOf.set(key, list);
      }

      // Assign each page a zip path; children live in a directory named after
      // their parent page. Duplicate titles get a numeric suffix.
      const exportPath = new Map<string, string>();
      const assignPaths = (parentId: string | null, dir: string) => {
        const used = new Set<string>();
        for (const p of childrenOf.get(parentId) ?? []) {
          const base = safeFilename(p.title);
          let name = base;
          let i = 2;
          while (used.has(name.toLowerCase())) name = `${base} (${i++})`;
          used.add(name.toLowerCase());
          const full = dir ? `${dir}/${name}` : name;
          exportPath.set(p.id, full);
          assignPaths(p.id, full);
        }
      };
      assignPaths(null, '');

      const turndown = new TurndownService({
        headingStyle: 'atx',
        codeBlockStyle: 'fenced',
        bulletListMarker: '-',
      });
      turndown.use(gfm);

      // Directory depth of the page currently being converted, so links to
      // other pages and uploads can be made relative
      const ctx = { depth: 0 };
      const rel = (target: string) => '../'.repeat(ctx.depth) + target;

      turndown.addRule('wikiLink', {
        filter: (node) => node.nodeName === 'SPAN' && !!node.getAttribute('data-page-id'),
        replacement: (content, node) => {
          const pageId = (node as HTMLElement).getAttribute('data-page-id') ?? '';
          const target = exportPath.get(pageId);
          return target ? `[${content}](<${rel(target)}.md>)` : content;
        },
      });
      turndown.addRule('callout', {
        filter: (node) => node.nodeName === 'DIV' && node.getAttribute('data-type') === 'callout',
        replacement: (content, node) => {
          const type = (node as HTMLElement).getAttribute('data-callout-type') ?? 'info';
          const body = content.trim().replace(/\n/g, '\n> ');
          return `\n\n> **${type.toUpperCase()}:** ${body}\n\n`;
        },
      });
      // Interactive widgets (table of contents, child-page list) have no
      // meaning outside the app
      turndown.addRule('dropWidgets', {
        filter: (node) =>
          node.nodeName === 'DIV' && ['table-of-contents', 'page-tree'].includes(node.getAttribute('data-type') ?? ''),
        replacement: () => '',
      });

      const archive = startZip(res, `myinfrawiki-export-${today()}.zip`);
      for (const p of pages) {
        const pagePath = exportPath.get(p.id)!;
        ctx.depth = pagePath.split('/').length - 1;
        // Point upload references at the uploads/ directory in the zip
        const html = p.content.split('"/uploads/').join(`"${rel('uploads/')}`);
        archive.append(`# ${p.title}\n\n${turndown.turndown(html)}\n`, { name: `${pagePath}.md` });
      }
      if (fs.existsSync(uploadsPath)) archive.directory(uploadsPath, 'uploads');
      archive.finalize();
    } catch (err) {
      console.error('Error exporting wiki:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Export failed' });
    }
  });

  // GET /api/backup - a complete, restorable backup: a consistent snapshot of
  // the database (SQLite online backup, safe while the wiki is in use) plus
  // all uploads, as a zip. Copying wiki.db by hand is NOT safe: in WAL mode
  // recent changes live in wiki.db-wal until a checkpoint.
  router.get('/backup', async (_req: Request, res: Response) => {
    const snapshot = path.join(os.tmpdir(), `myinfrawiki-backup-${randomUUID()}.db`);
    const removeSnapshot = () => fs.rm(snapshot, { force: true }, () => {});
    try {
      await db.backup(snapshot);
      res.on('close', removeSnapshot);
      const archive = startZip(res, `myinfrawiki-backup-${today()}.zip`);
      archive.file(snapshot, { name: 'wiki.db' });
      if (fs.existsSync(uploadsPath)) archive.directory(uploadsPath, 'uploads');
      await archive.finalize();
    } catch (err) {
      console.error('Error creating backup:', err);
      removeSnapshot();
      if (!res.headersSent) res.status(500).json({ error: 'Backup failed' });
    }
  });

  return router;
}
