import { Router, Request, Response } from 'express';
import type { AppContext } from '../app';
import {
  PageRow,
  TRASH_RETENTION_DAYS,
  ftsUpdate,
  getSubtreeIds,
  isActivePage,
  nextSiblingPosition,
} from '../store';

type TrashedPage = Pick<PageRow, 'id' | 'title' | 'parent_id'> & { deleted_at: string };

export function trashRouter({ db, cleaner }: AppContext): Router {
  const router = Router();

  const getTrashedPage = (pageId: string) =>
    db
      .prepare('SELECT id, title, parent_id, deleted_at FROM pages WHERE id = ? AND deleted_at IS NOT NULL')
      .get(pageId) as TrashedPage | undefined;

  const fail = (res: Response, action: string, err: unknown) => {
    console.error(`Error: ${action}:`, err);
    res.status(500).json({ error: `Failed to ${action}` });
  };

  // GET /api/trash - deleted pages, one entry per delete action (sub-pages
  // that were deleted along with their parent are counted, not listed)
  router.get('/trash', (_req: Request, res: Response) => {
    try {
      const rows = db
        .prepare(
          `SELECT p.id, p.title, p.deleted_at FROM pages p
           LEFT JOIN pages parent ON parent.id = p.parent_id
           WHERE p.deleted_at IS NOT NULL
             AND (parent.id IS NULL OR parent.deleted_at IS NOT p.deleted_at)
           ORDER BY p.deleted_at DESC`
        )
        .all() as { id: string; title: string; deleted_at: string }[];
      res.json({
        retention_days: TRASH_RETENTION_DAYS,
        items: rows.map((r) => ({ ...r, subpage_count: getSubtreeIds(db, r.id, r.deleted_at).length - 1 })),
      });
    } catch (err) {
      fail(res, 'fetch trash', err);
    }
  });

  // POST /api/trash/:id/restore - restore a deleted page with the sub-pages
  // that were deleted along with it. If its parent is gone or still in the
  // trash, the page is restored at the top level.
  router.post('/trash/:id/restore', (req: Request, res: Response) => {
    try {
      const page = getTrashedPage(req.params.id);
      if (!page) return res.status(404).json({ error: 'Page not found in trash' });

      const ids = getSubtreeIds(db, page.id, page.deleted_at);
      const parentId = page.parent_id && isActivePage(db, page.parent_id) ? page.parent_id : null;
      const restoreStmt = db.prepare('UPDATE pages SET deleted_at = NULL WHERE id = ?');
      const getStmt = db.prepare('SELECT title, content FROM pages WHERE id = ?');

      db.transaction(() => {
        db.prepare('UPDATE pages SET parent_id = ?, position = ? WHERE id = ?').run(
          parentId,
          nextSiblingPosition(db, parentId),
          page.id
        );
        for (const id of ids) {
          restoreStmt.run(id);
          const p = getStmt.get(id) as Pick<PageRow, 'title' | 'content'>;
          ftsUpdate(db, id, p.title, p.content);
        }
      })();

      res.json({ success: true, id: page.id, restored: ids.length });
    } catch (err) {
      fail(res, 'restore page', err);
    }
  });

  // DELETE /api/trash/:id - permanently delete a trashed page and the
  // sub-pages that were deleted along with it
  router.delete('/trash/:id', (req: Request, res: Response) => {
    try {
      const page = getTrashedPage(req.params.id);
      if (!page) return res.status(404).json({ error: 'Page not found in trash' });

      const ids = getSubtreeIds(db, page.id, page.deleted_at);
      const deleteStmt = db.prepare('DELETE FROM pages WHERE id = ?');
      db.transaction(() => {
        for (const id of ids) deleteStmt.run(id);
      })();
      cleaner.schedule();

      res.json({ success: true, deleted: ids.length });
    } catch (err) {
      fail(res, 'delete page', err);
    }
  });

  // DELETE /api/trash - empty the trash
  router.delete('/trash', (_req: Request, res: Response) => {
    try {
      const result = db.prepare('DELETE FROM pages WHERE deleted_at IS NOT NULL').run();
      cleaner.schedule();
      res.json({ success: true, deleted: result.changes });
    } catch (err) {
      fail(res, 'empty trash', err);
    }
  });

  return router;
}
