import { randomUUID } from 'crypto';
import type { DB } from './db';

export const TRASH_RETENTION_DAYS = 30;
export const MAX_VERSIONS_PER_PAGE = 50;

export interface PageRow {
  id: string;
  title: string;
  content: string;
  parent_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// Strip HTML tags and decode common entities to plain text
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Build a safe FTS5 MATCH expression from user input. Each word is wrapped
// in double quotes so tokens with punctuation (10.0.5.32, e-mail, srv-prod-01)
// are treated as phrases instead of causing FTS5 syntax errors.
export function buildFtsQuery(q: string): string {
  const words = q.replace(/["'*^(){}[\]|\\]/g, ' ').trim().split(/\s+/).filter(Boolean);
  return words.map((w) => `"${w}"*`).join(' ');
}

// ─── Full-text index ──────────────────────────────────────────────────────────

export function ftsUpdate(db: DB, pageId: string, title: string, content: string): void {
  db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(pageId);
  db.prepare('INSERT INTO pages_fts(page_id, title, body) VALUES (?, ?, ?)').run(pageId, title, stripHtml(content));
}

export function ftsDelete(db: DB, pageId: string): void {
  db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(pageId);
}

// Rebuild the index from the pages table (on startup)
export function rebuildFts(db: DB): void {
  const ftsInsert = db.prepare('INSERT INTO pages_fts(page_id, title, body) VALUES (?, ?, ?)');
  const pages = db
    .prepare('SELECT id, title, content FROM pages WHERE deleted_at IS NULL')
    .all() as Pick<PageRow, 'id' | 'title' | 'content'>[];
  db.transaction(() => {
    db.exec('DELETE FROM pages_fts');
    for (const p of pages) ftsInsert.run(p.id, p.title, stripHtml(p.content));
  })();
}

// ─── Pages ────────────────────────────────────────────────────────────────────

export function getActivePage(db: DB, pageId: string): PageRow | undefined {
  return db.prepare('SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL').get(pageId) as PageRow | undefined;
}

export function isActivePage(db: DB, pageId: string): boolean {
  return !!db.prepare('SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL').get(pageId);
}

export function nextSiblingPosition(db: DB, parentId: string | null): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM pages WHERE parent_id IS ? AND deleted_at IS NULL')
    .get(parentId) as { max_pos: number };
  return row.max_pos + 1;
}

// Ids of a page and its descendants that share its deleted_at: the live
// subtree for an active page (deletedAt null), the deletion batch for a page
// in the trash. `IS` compares both NULL and string values.
export function getSubtreeIds(db: DB, pageId: string, deletedAt: string | null): string[] {
  const rows = db
    .prepare(
      `WITH RECURSIVE subtree(id) AS (
         SELECT id FROM pages WHERE id = ?
         UNION ALL
         SELECT p.id FROM pages p JOIN subtree s ON p.parent_id = s.id WHERE p.deleted_at IS ?
       )
       SELECT id FROM subtree`
    )
    .all(pageId, deletedAt) as { id: string }[];
  return rows.map((r) => r.id);
}

// Save a version snapshot (before overwriting page content), keeping at most
// MAX_VERSIONS_PER_PAGE per page
export function saveVersion(db: DB, pageId: string, title: string, content: string): void {
  const row = db
    .prepare('SELECT COALESCE(MAX(version_number), 0) AS max_v FROM page_versions WHERE page_id = ?')
    .get(pageId) as { max_v: number };

  db.prepare(
    'INSERT INTO page_versions (id, page_id, title, content, saved_at, version_number) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(randomUUID(), pageId, title, content, new Date().toISOString(), row.max_v + 1);

  db.prepare(
    `DELETE FROM page_versions WHERE id IN (
       SELECT id FROM page_versions WHERE page_id = ? ORDER BY version_number DESC LIMIT -1 OFFSET ?
     )`
  ).run(pageId, MAX_VERSIONS_PER_PAGE);
}

// Permanently delete trashed pages older than the retention period. Returns
// the number of pages deleted.
export function purgeExpiredTrash(db: DB, now = Date.now()): number {
  const cutoff = new Date(now - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return db.prepare('DELETE FROM pages WHERE deleted_at IS NOT NULL AND deleted_at < ?').run(cutoff).changes;
}
