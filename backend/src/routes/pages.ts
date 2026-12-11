import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import type { AppContext } from '../app';
import { createUploaders, originalName } from '../uploads';
import {
  PageRow,
  buildFtsQuery,
  ftsDelete,
  ftsUpdate,
  getActivePage,
  getSubtreeIds,
  isActivePage,
  nextSiblingPosition,
  saveVersion,
} from '../store';

const MAX_TITLE_LENGTH = 500;

class ValidationError extends Error {}

// Request body validation. Each helper returns undefined when the field is
// absent and throws a ValidationError when it has the wrong type.
function optString(body: Record<string, unknown>, key: string): string | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ValidationError(`${key} must be a string`);
  return v;
}

function optTitle(body: Record<string, unknown>): string | undefined {
  const v = optString(body, 'title');
  if (v === undefined) return undefined;
  const title = v.trim();
  if (!title) throw new ValidationError('title cannot be empty');
  if (title.length > MAX_TITLE_LENGTH) throw new ValidationError(`title is longer than ${MAX_TITLE_LENGTH} characters`);
  return title;
}

function optParentId(body: Record<string, unknown>): string | null | undefined {
  const v = body.parent_id;
  if (v === undefined || v === null) return v;
  if (typeof v !== 'string') throw new ValidationError('parent_id must be a string or null');
  return v;
}

function optPosition(body: Record<string, unknown>): number | undefined {
  const v = body.position;
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new ValidationError('position must be an integer');
  return v;
}

function bodyOf(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

// Wraps a handler: validation errors become 400, anything else a logged 500
function handle(action: string, fn: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response) => {
    try {
      fn(req, res);
    } catch (err) {
      if (err instanceof ValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      console.error(`Error: ${action}:`, err);
      res.status(500).json({ error: `Failed to ${action}` });
    }
  };
}

export function pagesRouter({ db, uploadsPath, cleaner }: AppContext): Router {
  const router = Router();
  const uploaders = createUploaders(uploadsPath);

  // GET /api/pages - all pages without content (for the sidebar tree)
  router.get(
    '/pages',
    handle('fetch pages', (_req, res) => {
      res.json(
        db
          .prepare(
            'SELECT id, title, parent_id, position, created_at, updated_at FROM pages WHERE deleted_at IS NULL ORDER BY position ASC, created_at ASC'
          )
          .all()
      );
    })
  );

  // GET /api/pages/:id - a single page with content
  router.get(
    '/pages/:id',
    handle('fetch page', (req, res) => {
      const page = getActivePage(db, req.params.id);
      if (!page) return res.status(404).json({ error: 'Page not found' });
      res.json(page);
    })
  );

  // POST /api/pages - create a page
  router.post(
    '/pages',
    handle('create page', (req, res) => {
      const body = bodyOf(req);
      const title = optTitle(body) ?? 'Untitled';
      const content = optString(body, 'content') ?? '';
      const parentId = optParentId(body) ?? null;

      if (parentId !== null && !isActivePage(db, parentId)) {
        return res.status(400).json({ error: 'Parent page not found' });
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      db.transaction(() => {
        db.prepare(
          'INSERT INTO pages (id, title, content, parent_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(id, title, content, parentId, nextSiblingPosition(db, parentId), now, now);
        ftsUpdate(db, id, title, content);
      })();

      res.status(201).json(getActivePage(db, id));
    })
  );

  // PUT /api/pages/reorder - set the order of one set of siblings atomically.
  // Registered before /pages/:id so "reorder" is not matched as a page id.
  // updated_at is intentionally left untouched: moving a page around is not a
  // content change and must not trigger edit-conflict detection.
  router.put(
    '/pages/reorder',
    handle('reorder pages', (req, res) => {
      const { ordered_ids } = bodyOf(req);
      if (!Array.isArray(ordered_ids) || ordered_ids.some((id) => typeof id !== 'string')) {
        return res.status(400).json({ error: 'ordered_ids must be an array of page ids' });
      }
      const ids = ordered_ids as string[];
      if (new Set(ids).size !== ids.length) {
        return res.status(400).json({ error: 'ordered_ids contains duplicates' });
      }

      const parents = ids.map(
        (id) =>
          db.prepare('SELECT parent_id FROM pages WHERE id = ? AND deleted_at IS NULL').get(id) as
            | { parent_id: string | null }
            | undefined
      );
      if (parents.some((p) => !p)) {
        return res.status(400).json({ error: 'ordered_ids contains an unknown page' });
      }
      if (new Set(parents.map((p) => p!.parent_id)).size > 1) {
        return res.status(400).json({ error: 'ordered_ids must all have the same parent' });
      }

      const stmt = db.prepare('UPDATE pages SET position = ? WHERE id = ?');
      db.transaction(() => ids.forEach((id, index) => stmt.run(index, id)))();
      res.json({ success: true });
    })
  );

  // PUT /api/pages/:id - update a page (title/content edit, or a move)
  router.put(
    '/pages/:id',
    handle('update page', (req, res) => {
      const body = bodyOf(req);
      const title = optTitle(body);
      const content = optString(body, 'content');
      const parentId = optParentId(body);
      const position = optPosition(body);
      const lastKnownUpdatedAt = optString(body, 'last_known_updated_at');

      const existing = getActivePage(db, req.params.id);
      if (!existing) return res.status(404).json({ error: 'Page not found' });

      // Concurrent edit detection
      if (lastKnownUpdatedAt !== undefined && existing.updated_at !== lastKnownUpdatedAt) {
        return res.status(409).json({ error: 'conflict', server_updated_at: existing.updated_at });
      }

      const newTitle = title ?? existing.title;
      const newContent = content ?? existing.content;
      const newParentId = parentId !== undefined ? parentId : existing.parent_id;
      let newPosition = position ?? existing.position;

      // The new parent must exist, and a page cannot be moved under itself or
      // one of its own descendants
      if (newParentId !== existing.parent_id) {
        if (newParentId !== null) {
          if (!isActivePage(db, newParentId)) {
            return res.status(400).json({ error: 'Parent page not found' });
          }
          if (getSubtreeIds(db, existing.id, null).includes(newParentId)) {
            return res.status(400).json({ error: 'Cannot move a page under its own descendant' });
          }
        }
        // A moved page goes to the end of its new siblings unless told otherwise
        if (position === undefined) newPosition = nextSiblingPosition(db, newParentId);
      }

      // Only a real title/content change counts as an edit: it triggers a
      // version snapshot and bumps updated_at. Moving a page leaves updated_at
      // alone so it doesn't trigger edit-conflict detection or pollute the
      // "recently updated" list.
      const isEdited = newTitle !== existing.title || newContent !== existing.content;
      const isNewPage = existing.title === 'Untitled' && existing.content === '';
      const newUpdatedAt = isEdited ? new Date().toISOString() : existing.updated_at;

      db.transaction(() => {
        if (isEdited && !isNewPage) saveVersion(db, existing.id, existing.title, existing.content);
        db.prepare(
          'UPDATE pages SET title = ?, content = ?, parent_id = ?, position = ?, updated_at = ? WHERE id = ?'
        ).run(newTitle, newContent, newParentId, newPosition, newUpdatedAt, existing.id);
        if (isEdited) ftsUpdate(db, existing.id, newTitle, newContent);
      })();

      if (isEdited) cleaner.schedule();
      res.json(getActivePage(db, existing.id));
    })
  );

  // DELETE /api/pages/:id - move a page and all its descendants to the trash
  router.delete(
    '/pages/:id',
    handle('delete page', (req, res) => {
      if (!isActivePage(db, req.params.id)) return res.status(404).json({ error: 'Page not found' });

      const ids = getSubtreeIds(db, req.params.id, null);
      const now = new Date().toISOString();
      const markStmt = db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?');
      db.transaction(() => {
        for (const id of ids) {
          markStmt.run(now, id);
          ftsDelete(db, id);
        }
      })();

      res.json({ success: true, deleted: ids.length });
    })
  );

  // GET /api/pages/:id/versions - list the versions of a page
  router.get(
    '/pages/:id/versions',
    handle('fetch versions', (req, res) => {
      if (!isActivePage(db, req.params.id)) return res.status(404).json({ error: 'Page not found' });
      res.json(
        db
          .prepare(
            'SELECT id, title, saved_at, version_number FROM page_versions WHERE page_id = ? ORDER BY version_number DESC'
          )
          .all(req.params.id)
      );
    })
  );

  // GET /api/pages/:id/versions/:versionId - a specific version with content
  router.get(
    '/pages/:id/versions/:versionId',
    handle('fetch version', (req, res) => {
      const version = db
        .prepare('SELECT * FROM page_versions WHERE id = ? AND page_id = ?')
        .get(req.params.versionId, req.params.id);
      if (!version) return res.status(404).json({ error: 'Version not found' });
      res.json(version);
    })
  );

  // POST /api/pages/:id/restore/:versionId - restore a page to a previous version
  router.post(
    '/pages/:id/restore/:versionId',
    handle('restore version', (req, res) => {
      const existing = getActivePage(db, req.params.id);
      if (!existing) return res.status(404).json({ error: 'Page not found' });

      const version = db
        .prepare('SELECT title, content FROM page_versions WHERE id = ? AND page_id = ?')
        .get(req.params.versionId, req.params.id) as Pick<PageRow, 'title' | 'content'> | undefined;
      if (!version) return res.status(404).json({ error: 'Version not found' });

      db.transaction(() => {
        // Keep the current state, so the restore itself can be undone
        saveVersion(db, existing.id, existing.title, existing.content);
        db.prepare('UPDATE pages SET title = ?, content = ?, updated_at = ? WHERE id = ?').run(
          version.title,
          version.content,
          new Date().toISOString(),
          existing.id
        );
        ftsUpdate(db, existing.id, version.title, version.content);
      })();

      res.json(getActivePage(db, existing.id));
    })
  );

  // GET /api/pages/:id/backlinks - pages that link to this page
  router.get(
    '/pages/:id/backlinks',
    handle('fetch backlinks', (req, res) => {
      if (!isActivePage(db, req.params.id)) return res.status(404).json({ error: 'Page not found' });

      // Escape LIKE wildcards; the id comes from the URL and is not guaranteed
      // to be a well-formed uuid
      const idEscaped = req.params.id.replace(/[\\%_]/g, (c) => `\\${c}`);
      res.json(
        db
          .prepare(`SELECT id, title FROM pages WHERE content LIKE ? ESCAPE '\\' AND id != ? AND deleted_at IS NULL`)
          .all(`%data-page-id="${idEscaped}"%`, req.params.id)
      );
    })
  );

  // GET /api/search?q=query - full-text search
  router.get(
    '/search',
    handle('search', (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const ftsQ = buildFtsQuery(q);
      if (!ftsQ) return res.json([]);

      res.json(
        db
          .prepare(
            `SELECT page_id AS id, title,
               snippet(pages_fts, 2, '', '', '...', 30) AS snippet
             FROM pages_fts
             WHERE pages_fts MATCH ?
             ORDER BY rank
             LIMIT 20`
          )
          .all(ftsQ)
      );
    })
  );

  // POST /api/upload - upload an image
  router.post('/upload', uploaders.image.single('file'), (req: Request, res: Response) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    res.json({ url: `/uploads/${req.file.filename}` });
  });

  // POST /api/upload-attachment - upload a non-image attachment
  router.post('/upload-attachment', uploaders.attachment.single('file'), (req: Request, res: Response) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    res.json({ url: `/uploads/${req.file.filename}`, name: originalName(req.file) });
  });

  return router;
}
