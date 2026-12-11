import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startWiki, TestWiki } from './helpers';

let wiki: TestWiki;
beforeEach(async () => {
  wiki = await startWiki();
});
afterEach(async () => {
  await wiki.close();
});

describe('security headers', () => {
  test('framing is denied and Express is not advertised', async () => {
    const res = await wiki.api('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'");
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('FRAME_ANCESTORS allows the configured origin', async () => {
    const framed = await startWiki({ frameAncestors: 'https://ha.example.com' });
    try {
      const res = await framed.api('GET', '/api/health');
      assert.equal(res.headers.get('x-frame-options'), null);
      assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self' https://ha.example.com");
    } finally {
      await framed.close();
    }
  });

  test('cross-site state-changing requests are rejected, scripts are not', async () => {
    const crossSite = await wiki.api('POST', '/api/pages', { title: 'x' }, { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(crossSite.status, 403);
    const sameOrigin = await wiki.api('POST', '/api/pages', { title: 'x' }, { 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(sameOrigin.status, 201);
    const script = await wiki.api('POST', '/api/pages', { title: 'x' });
    assert.equal(script.status, 201);
  });

  test('unknown API routes are 404 JSON', async () => {
    const res = await wiki.api('GET', '/api/nope');
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { error: 'Not found' });
  });
});

describe('pages', () => {
  test('input validation returns 400 instead of 500', async () => {
    const page = await wiki.createPage();
    for (const body of [{ title: { a: 1 } }, { title: '   ' }, { content: 42 }, { parent_id: 5 }, { position: 1.5 }]) {
      const res = await wiki.api('PUT', `/api/pages/${page.id}`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal((await wiki.api('POST', '/api/pages', { title: '' })).status, 400);
    assert.equal((await wiki.api('POST', '/api/pages', { title: 'x'.repeat(501) })).status, 400);
  });

  test('malformed JSON is a 400', async () => {
    const res = await fetch(`${wiki.url}/api/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{nope',
    });
    assert.equal(res.status, 400);
  });

  test('editing snapshots the previous version; moving does not count as an edit', async () => {
    const parent = await wiki.createPage({ title: 'Parent' });
    const page = await wiki.createPage({ title: 'Original', content: '<p>v1</p>' });

    const edited = await wiki.api('PUT', `/api/pages/${page.id}`, { content: '<p>v2</p>' });
    assert.equal(edited.status, 200);
    assert.notEqual(edited.body.updated_at, page.updated_at);

    const versions = await wiki.api('GET', `/api/pages/${page.id}/versions`);
    assert.equal(versions.body.length, 1);
    const v1 = await wiki.api('GET', `/api/pages/${page.id}/versions/${versions.body[0].id}`);
    assert.equal(v1.body.content, '<p>v1</p>');

    const moved = await wiki.api('PUT', `/api/pages/${page.id}`, { parent_id: parent.id });
    assert.equal(moved.body.parent_id, parent.id);
    assert.equal(moved.body.updated_at, edited.body.updated_at);
    assert.equal((await wiki.api('GET', `/api/pages/${page.id}/versions`)).body.length, 1);
  });

  test('saving with a stale updated_at is a conflict', async () => {
    const page = await wiki.createPage();
    await wiki.api('PUT', `/api/pages/${page.id}`, { content: '<p>other tab</p>' });
    const res = await wiki.api('PUT', `/api/pages/${page.id}`, {
      content: '<p>mine</p>',
      last_known_updated_at: page.updated_at,
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'conflict');
  });

  test('restoring a version keeps the current state as a new version', async () => {
    const page = await wiki.createPage({ content: '<p>v1</p>' });
    await wiki.api('PUT', `/api/pages/${page.id}`, { content: '<p>v2</p>' });
    const [v1] = (await wiki.api('GET', `/api/pages/${page.id}/versions`)).body;

    const restored = await wiki.api('POST', `/api/pages/${page.id}/restore/${v1.id}`);
    assert.equal(restored.body.content, '<p>v1</p>');
    const versions = (await wiki.api('GET', `/api/pages/${page.id}/versions`)).body;
    assert.equal(versions.length, 2);
    assert.equal((await wiki.api('GET', `/api/pages/${page.id}/versions/${versions[0].id}`)).body.content, '<p>v2</p>');
  });

  test('history is capped at 50 versions per page', async () => {
    const page = await wiki.createPage();
    for (let i = 0; i < 55; i++) await wiki.api('PUT', `/api/pages/${page.id}`, { content: `<p>${i}</p>` });
    const versions = (await wiki.api('GET', `/api/pages/${page.id}/versions`)).body;
    assert.equal(versions.length, 50);
    assert.equal(versions[0].version_number, 55);
  });

  test('a page cannot be moved under its own descendant or a missing parent', async () => {
    const a = await wiki.createPage({ title: 'A' });
    const b = await wiki.createPage({ title: 'B', parent_id: a.id });
    assert.equal((await wiki.api('PUT', `/api/pages/${a.id}`, { parent_id: b.id })).status, 400);
    assert.equal((await wiki.api('PUT', `/api/pages/${a.id}`, { parent_id: a.id })).status, 400);
    assert.equal((await wiki.api('PUT', `/api/pages/${a.id}`, { parent_id: 'missing' })).status, 400);
  });

  test('a moved page goes to the end of its new siblings', async () => {
    const parent = await wiki.createPage({ title: 'Parent' });
    await wiki.createPage({ title: 'C1', parent_id: parent.id });
    await wiki.createPage({ title: 'C2', parent_id: parent.id });
    const loose = await wiki.createPage({ title: 'Loose' });
    const moved = await wiki.api('PUT', `/api/pages/${loose.id}`, { parent_id: parent.id });
    assert.equal(moved.body.position, 2);
  });

  test('reorder sets sibling positions and rejects ids from different parents', async () => {
    const a = await wiki.createPage({ title: 'A' });
    const b = await wiki.createPage({ title: 'B' });
    const child = await wiki.createPage({ title: 'Child', parent_id: a.id });

    assert.equal((await wiki.api('PUT', '/api/pages/reorder', { ordered_ids: [b.id, a.id] })).status, 200);
    const pages = (await wiki.api('GET', '/api/pages')).body as { id: string; position: number }[];
    assert.equal(pages.find((p) => p.id === b.id)!.position, 0);
    assert.equal(pages.find((p) => p.id === a.id)!.position, 1);

    assert.equal((await wiki.api('PUT', '/api/pages/reorder', { ordered_ids: [a.id, child.id] })).status, 400);
    assert.equal((await wiki.api('PUT', '/api/pages/reorder', { ordered_ids: [a.id, 'missing'] })).status, 400);
    assert.equal((await wiki.api('PUT', '/api/pages/reorder', { ordered_ids: [a.id, a.id] })).status, 400);
  });

  test('backlinks list pages that link to a page', async () => {
    const target = await wiki.createPage({ title: 'Target' });
    const source = await wiki.createPage({
      title: 'Source',
      content: `<p><span class="wiki-link" data-page-id="${target.id}">link</span></p>`,
    });
    const res = await wiki.api('GET', `/api/pages/${target.id}/backlinks`);
    assert.deepEqual(res.body, [{ id: source.id, title: 'Source' }]);
  });
});

describe('search', () => {
  test('finds punctuated terms (IPs, hostnames) and skips trashed pages', async () => {
    const page = await wiki.createPage({ title: 'Router', content: '<p>Gateway 10.0.5.32 on srv-prod-01</p>' });
    const ip = await wiki.api('GET', `/api/search?q=${encodeURIComponent('10.0.5.32')}`);
    assert.equal(ip.status, 200);
    assert.deepEqual(ip.body.map((r: { id: string }) => r.id), [page.id]);

    const host = await wiki.api('GET', `/api/search?q=${encodeURIComponent('srv-prod')}`);
    assert.equal(host.body.length, 1);

    const syntax = await wiki.api('GET', `/api/search?q=${encodeURIComponent('"(*^ AND OR')}`);
    assert.equal(syntax.status, 200);

    await wiki.api('DELETE', `/api/pages/${page.id}`);
    assert.equal((await wiki.api('GET', '/api/search?q=Gateway')).body.length, 0);
  });
});

describe('trash', () => {
  test('deleting a page trashes its subtree as one entry, restore brings it all back', async () => {
    const parent = await wiki.createPage({ title: 'Parent' });
    const child = await wiki.createPage({ title: 'Child', parent_id: parent.id });
    await wiki.createPage({ title: 'Grandchild', parent_id: child.id });

    const del = await wiki.api('DELETE', `/api/pages/${parent.id}`);
    assert.equal(del.body.deleted, 3);
    assert.equal((await wiki.api('GET', `/api/pages/${child.id}`)).status, 404);

    const trash = await wiki.api('GET', '/api/trash');
    assert.equal(trash.body.items.length, 1);
    assert.equal(trash.body.items[0].subpage_count, 2);

    const restore = await wiki.api('POST', `/api/trash/${parent.id}/restore`);
    assert.equal(restore.body.restored, 3);
    assert.equal((await wiki.api('GET', `/api/pages/${child.id}`)).body.parent_id, parent.id);
    assert.equal((await wiki.api('GET', '/api/trash')).body.items.length, 0);
  });

  test('a page whose parent is still trashed is restored at the top level', async () => {
    const parent = await wiki.createPage({ title: 'Parent' });
    const child = await wiki.createPage({ title: 'Child', parent_id: parent.id });
    await wiki.api('DELETE', `/api/pages/${child.id}`);
    await new Promise((r) => setTimeout(r, 5)); // distinct deleted_at
    await wiki.api('DELETE', `/api/pages/${parent.id}`);

    assert.equal((await wiki.api('GET', '/api/trash')).body.items.length, 2);
    await wiki.api('POST', `/api/trash/${child.id}/restore`);
    assert.equal((await wiki.api('GET', `/api/pages/${child.id}`)).body.parent_id, null);
  });

  test('permanent delete removes pages and their versions', async () => {
    const page = await wiki.createPage();
    await wiki.api('PUT', `/api/pages/${page.id}`, { content: '<p>v2</p>' });
    await wiki.api('DELETE', `/api/pages/${page.id}`);
    assert.equal((await wiki.api('DELETE', `/api/trash/${page.id}`)).status, 200);
    const versions = wiki.db.prepare('SELECT COUNT(*) AS c FROM page_versions WHERE page_id = ?').get(page.id) as { c: number };
    assert.equal(versions.c, 0);

    await wiki.createPage();
    const other = await wiki.createPage();
    await wiki.api('DELETE', `/api/pages/${other.id}`);
    assert.equal((await wiki.api('DELETE', '/api/trash')).body.deleted, 1);
  });

  test('a trashed page cannot be edited or used as parent', async () => {
    const page = await wiki.createPage();
    await wiki.api('DELETE', `/api/pages/${page.id}`);
    assert.equal((await wiki.api('PUT', `/api/pages/${page.id}`, { title: 'x' })).status, 404);
    assert.equal((await wiki.api('POST', '/api/pages', { title: 'x', parent_id: page.id })).status, 400);
  });
});
