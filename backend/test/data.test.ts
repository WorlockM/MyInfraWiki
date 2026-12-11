import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import Database from 'better-sqlite3';
import { startWiki } from './helpers';
import { openDatabase, SCHEMA_VERSION } from '../src/db';
import { purgeExpiredTrash, TRASH_RETENTION_DAYS } from '../src/store';
import { createUploadCleaner, UPLOAD_GRACE_MS } from '../src/uploads';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'myinfrawiki-test-'));
}

describe('backup', () => {
  test('the backup zip holds a consistent database with recent changes, plus uploads', async () => {
    const wiki = await startWiki();
    const out = tmpDir();
    try {
      const page = await wiki.createPage({ title: 'Recent', content: '<p><img src="/uploads/pic.png"></p>' });
      fs.writeFileSync(path.join(wiki.uploadsPath, 'pic.png'), 'png');
      // The change is still in the WAL file: wiki.db alone would miss it
      assert.ok(fs.statSync(`${wiki.dbPath}-wal`).size > 0);

      const res = await fetch(`${wiki.url}/api/backup`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-disposition') ?? '', /myinfrawiki-backup-\d{4}-\d{2}-\d{2}\.zip/);
      fs.writeFileSync(path.join(out, 'backup.zip'), Buffer.from(await res.arrayBuffer()));
      execFileSync('unzip', ['-q', 'backup.zip'], { cwd: out });

      assert.equal(fs.readFileSync(path.join(out, 'uploads', 'pic.png'), 'utf8'), 'png');
      const restored = new Database(path.join(out, 'wiki.db'), { readonly: true });
      const row = restored.prepare('SELECT title FROM pages WHERE id = ?').get(page.id) as { title: string };
      assert.equal(row.title, 'Recent');
      assert.equal(restored.pragma('user_version', { simple: true }), SCHEMA_VERSION);
      restored.close();
      // The snapshot is removed once the response has closed
      const leftovers = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('myinfrawiki-backup-'));
      for (let i = 0; i < 50 && leftovers().length > 0; i++) await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(leftovers(), []);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
      await wiki.close();
    }
  });

  test('the Markdown export contains pages in their hierarchy', async () => {
    const wiki = await startWiki();
    const out = tmpDir();
    try {
      const parent = await wiki.createPage({ title: 'Servers' });
      await wiki.createPage({ title: 'srv/01', parent_id: parent.id, content: '<h2>Disk</h2><p>ok</p>' });
      const res = await fetch(`${wiki.url}/api/export`);
      fs.writeFileSync(path.join(out, 'export.zip'), Buffer.from(await res.arrayBuffer()));
      execFileSync('unzip', ['-q', 'export.zip'], { cwd: out });
      const md = fs.readFileSync(path.join(out, 'Servers', 'srv-01.md'), 'utf8');
      assert.match(md, /^# srv\/01\n\n## Disk\n\nok/);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
      await wiki.close();
    }
  });
});

describe('migrations', () => {
  test('a database from before versioned migrations is upgraded in place', () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'wiki.db');
    try {
      // Schema of the first releases: no deleted_at, user_version 0
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE pages (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'Untitled', content TEXT NOT NULL DEFAULT '',
          parent_id TEXT REFERENCES pages(id) ON DELETE SET NULL, position INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE page_versions (id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
          title TEXT NOT NULL, content TEXT NOT NULL, saved_at TEXT NOT NULL, version_number INTEGER NOT NULL);
        INSERT INTO pages VALUES ('p1', 'Old page', '<p>hi</p>', NULL, 0, '2026-01-01', '2026-01-01');
      `);
      legacy.close();

      const db = openDatabase(dbPath);
      assert.equal(db.pragma('user_version', { simple: true }), SCHEMA_VERSION);
      const columns = (db.prepare('PRAGMA table_info(pages)').all() as { name: string }[]).map((c) => c.name);
      assert.ok(columns.includes('deleted_at'));
      assert.equal((db.prepare('SELECT title FROM pages').get() as { title: string }).title, 'Old page');
      db.close();

      // Opening again is a no-op
      openDatabase(dbPath).close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('maintenance', () => {
  test('trash older than the retention period is purged', async () => {
    const wiki = await startWiki();
    try {
      const old = await wiki.createPage({ title: 'Old' });
      const recent = await wiki.createPage({ title: 'Recent' });
      await wiki.api('DELETE', `/api/pages/${old.id}`);
      await wiki.api('DELETE', `/api/pages/${recent.id}`);
      const longAgo = new Date(Date.now() - (TRASH_RETENTION_DAYS + 1) * 86400000).toISOString();
      wiki.db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?').run(longAgo, old.id);

      assert.equal(purgeExpiredTrash(wiki.db), 1);
      const items = (await wiki.api('GET', '/api/trash')).body.items as { id: string }[];
      assert.deepEqual(items.map((i) => i.id), [recent.id]);
    } finally {
      await wiki.close();
    }
  });

  test('only old, unreferenced uploads are deleted', async () => {
    const wiki = await startWiki();
    try {
      const write = (name: string, ageMs: number) => {
        const file = path.join(wiki.uploadsPath, name);
        fs.writeFileSync(file, 'x');
        const t = (Date.now() - ageMs) / 1000;
        fs.utimesSync(file, t, t);
      };
      const old = UPLOAD_GRACE_MS + 60_000;
      write('in-page.png', old);
      write('in-version.png', old);
      write('in-trash.png', old);
      write('orphan.png', old);
      write('fresh-orphan.png', 0);
      write('ab12cd34_my_notes.txt', old);

      const page = await wiki.createPage({
        content: '<img src="/uploads/in-version.png"><a href="/uploads/ab12cd34_my_notes.txt">notes</a>',
      });
      await wiki.api('PUT', `/api/pages/${page.id}`, {
        content: '<img src="/uploads/in-page.png"><a href="/uploads/ab12cd34_my_notes.txt">notes</a>',
      });
      const trashed = await wiki.createPage({ content: '<img src="/uploads/in-trash.png">' });
      await wiki.api('DELETE', `/api/pages/${trashed.id}`);

      const deleted = createUploadCleaner(wiki.db, wiki.uploadsPath).run();
      assert.deepEqual(deleted, ['orphan.png']);
      assert.deepEqual(fs.readdirSync(wiki.uploadsPath).sort(), [
        'ab12cd34_my_notes.txt',
        'fresh-orphan.png',
        'in-page.png',
        'in-trash.png',
        'in-version.png',
      ]);
    } finally {
      await wiki.close();
    }
  });

  test('uploads reject disallowed file types', async () => {
    const wiki = await startWiki();
    try {
      const form = new FormData();
      form.append('file', new Blob(['<script>']), 'evil.html');
      const res = await fetch(`${wiki.url}/api/upload`, { method: 'POST', body: form });
      assert.equal(res.status, 400);

      const ok = new FormData();
      ok.append('file', new Blob(['png']), 'Pic.PNG');
      const okRes = await fetch(`${wiki.url}/api/upload`, { method: 'POST', body: ok });
      const { url } = (await okRes.json()) as { url: string };
      assert.match(url, /^\/uploads\/[0-9a-f-]{36}\.png$/);

      const served = await fetch(wiki.url + url);
      assert.equal(served.headers.get('content-disposition'), 'attachment');
      assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
    } finally {
      await wiki.close();
    }
  });
});
