import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { openDatabase, DB } from '../src/db';
import { createApp, AppOptions } from '../src/app';
import { createUploadCleaner } from '../src/uploads';

export interface TestWiki {
  db: DB;
  dir: string;
  dbPath: string;
  uploadsPath: string;
  url: string;
  // JSON request helper; returns status and parsed body
  api<T = any>(method: string, route: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T; headers: Headers }>;
  createPage(fields?: Record<string, unknown>): Promise<any>;
  close(): Promise<void>;
}

export async function startWiki(options: Partial<AppOptions> = {}): Promise<TestWiki> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myinfrawiki-test-'));
  const dbPath = path.join(dir, 'wiki.db');
  const uploadsPath = path.join(dir, 'uploads');
  fs.mkdirSync(uploadsPath);

  const db = openDatabase(dbPath);
  const cleaner = createUploadCleaner(db, uploadsPath);
  const app = createApp({
    db,
    uploadsPath,
    cleaner,
    frontendDist: null,
    enableCors: false,
    frameAncestors: '',
    ...options,
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const api: TestWiki['api'] = async (method, route, body, headers = {}) => {
    const res = await fetch(url + route, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, body: parsed, headers: res.headers };
  };

  return {
    db,
    dir,
    dbPath,
    uploadsPath,
    url,
    api,
    async createPage(fields = {}) {
      const res = await api('POST', '/api/pages', { title: 'Page', content: '<p>x</p>', ...fields });
      if (res.status !== 201) throw new Error(`createPage failed: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body;
    },
    async close() {
      cleaner.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
