# MyInfraWiki

<p align="center">
  <img src="frontend/public/logo-icon.png" alt="MyInfraWiki" width="160">
</p>

**MyInfraWiki** is a self-hosted wiki application designed for documenting infrastructure. Built on [TipTap](https://tiptap.dev/), with a modern rich-text editor, dark mode support, and full hierarchical page structures.

---

## Features

- **Rich text editor** – formatting, headings, lists, tables, blockquotes, task lists and more
- **Code blocks** – syntax highlighting for 190+ languages, line numbers, copy button and language selector
- **Callout blocks** – info, warning and error styles
- **Hierarchical pages** – nest pages under other pages via drag-and-drop
- **Internal page links** – link directly to other wiki pages
- **Deep links** – every page has its own URL (`#/page/<id>`), so you can bookmark pages and link to them from runbooks, tickets or monitoring alerts; browser back/forward works too
- **Attachments** – attach files (PDF, configs, archives, and more) to a page via the paperclip button
- **Wiki export** – download the entire wiki as a zip of Markdown files (organised by page hierarchy, uploads included) via the download button in the sidebar
- **Table of Contents** – automatically generated from headings
- **Page tree** – display child pages of the current page
- **Images** – upload via drag-and-drop or paste from clipboard
- **Dark mode** – fully supported, defaults to system preference
- **Mobile-friendly** – responsive layout with slide-in sidebar, touch-optimised toolbar and scrollable tables
- **Full-text search** – fast SQLite FTS5 search across all page titles and content
- **Page history** – every save creates a version snapshot; restore any previous version with a word-level diff view
- **Backlinks** – see which pages link to the current page
- **Trash** – deleted pages (with their sub-pages) go to the trash first, with an Undo right after deleting; restore them from the trash button in the sidebar, or they are permanently deleted after 30 days
- **Mermaid diagrams** – render flowcharts, sequence diagrams, pie charts and more inside code blocks
- **PDF export** – print-ready layout (always light, long code lines wrapped); choose *Save as PDF* in the print dialog for a PDF with selectable text
- **Drafts** – unsaved edits are kept in the browser, so a crashed or closed tab doesn't lose your work
- **Backups** – one-click consistent backup of the database and all uploads, restorable as-is

## Screenshots

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-formatting-dark.png">
    <img src="docs/screenshot-formatting-light.png" alt="Markdown & Formatting" width="720">
  </picture>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-server-docs-dark.png">
    <img src="docs/screenshot-server-docs-light.png" alt="Example: Server Documentation" width="720">
  </picture>
</p>

---

## Getting started

### With Docker Compose (recommended)

Create a `docker-compose.yml`:

```yaml
services:
  myinfrawiki:
    image: ghcr.io/worlockm/myinfrawiki:latest
    ports:
      - "3000:3000"
    volumes:
      - wiki-data:/data
    restart: unless-stopped

volumes:
  wiki-data:
```

Start the container:

```bash
docker compose up -d
```

MyInfraWiki is now available at [http://localhost:3000](http://localhost:3000).

Images are published for `linux/amd64` and `linux/arm64` (e.g. Raspberry Pi 4/5).

| Tag      | Contents                                     |
|----------|----------------------------------------------|
| `latest` | The most recent release                      |
| `YYYY.N` | A specific release, e.g. `2026.7.1`          |
| `dev`    | The current development build, for testing   |

---

### With Docker Run

```bash
docker run -d \
  --name myinfrawiki \
  -p 3000:3000 \
  -v wiki-data:/data \
  --restart unless-stopped \
  ghcr.io/worlockm/myinfrawiki:latest
```

---

## Authentication & security

MyInfraWiki has **no built-in authentication** — anyone who can reach the port can read and edit every page. Run it on a trusted network only, or put it behind something that handles authentication for you:

- a reverse proxy with authentication (e.g. Nginx with basic auth, Caddy, Authelia, or an OAuth proxy),
- a VPN or overlay network such as WireGuard or Tailscale,
- or at minimum a firewall rule restricting access to trusted hosts.

The wiki refuses to be embedded in a frame on another site (`X-Frame-Options` / CSP `frame-ancestors`), so a hostile page can't overlay it and trick you into clicking buttons. To embed it on purpose — for example in a Home Assistant dashboard — set `FRAME_ANCESTORS` to the origin(s) allowed to frame it.

State-changing API requests that the browser marks as cross-site (`Sec-Fetch-Site`) are rejected, so another website cannot make your browser modify the wiki — also relevant when an auth proxy keeps you logged in with a cookie. Scripts and `curl` (which send no such header) are unaffected.

Uploaded files are served with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, so they download instead of executing in the browser. The app itself runs as the unprivileged `node` user: the entrypoint starts as root only to make `/data` writable for that user (including volumes created by older versions), then drops privileges. A liveness endpoint is available at `GET /api/health`.

> **Note:** if you override the container user with `user:` in your compose file, the entrypoint cannot fix ownership for you — make sure `/data` is writable by that user.

---

## Environment variables

All variables are optional. The defaults work out of the box with the example compose files above.

| Variable        | Default           | Description                              |
|-----------------|-------------------|------------------------------------------|
| `PORT`          | `3000`            | Port the server listens on               |
| `DATABASE_PATH` | `/data/wiki.db`   | Path to the SQLite database file         |
| `UPLOADS_PATH`  | `/data/uploads`   | Directory for uploaded images and attachments |
| `NODE_ENV`      | `production`      | Environment (`production` / `development`) |
| `FRAME_ANCESTORS` | *(empty)*       | Origins allowed to embed the wiki in a frame, space-separated, e.g. `https://ha.example.com`. Empty: framing is not allowed |

---

## Backup

All data is stored in the Docker volume `wiki-data`, mounted at `/data` inside the container:

| Path             | Contents                              |
|------------------|---------------------------------------|
| `/data/wiki.db`  | Database with all pages and history   |
| `/data/uploads/` | Uploaded images and attachments       |

> **Don't back up by copying `wiki.db` while the wiki is running.** The database runs in WAL mode: recent changes live in `wiki.db-wal` until SQLite merges them into `wiki.db`, so a copy of `wiki.db` alone can be days behind — or even empty.

### Create a backup

The wiki makes a consistent snapshot of itself while it keeps running: `GET /api/backup` returns a zip with `wiki.db` and `uploads/`. Download it from the browser at `http://<host>:3000/api/backup`, or schedule it with cron:

```bash
# /etc/cron.d/myinfrawiki-backup — nightly at 03:30, keep 14 days
30 3 * * * backup curl -sf -o /backups/myinfrawiki-$(date +\%F).zip http://localhost:3000/api/backup && find /backups -name 'myinfrawiki-*.zip' -mtime +14 -delete
```

Store backups outside the Docker host, so they survive a disk failure.

### Restore a backup

Stop the wiki first, then replace the contents of the volume with the backup. The old `wiki.db-wal` and `wiki.db-shm` files must go: SQLite would otherwise apply them to the restored database.

```bash
docker compose stop myinfrawiki

docker run --rm \
  -v wiki-data:/data \
  -v $(pwd):/backup \
  alpine sh -c 'rm -rf /data/wiki.db /data/wiki.db-wal /data/wiki.db-shm /data/uploads && unzip -q /backup/myinfrawiki-2026-12-11.zip -d /data'

docker compose start myinfrawiki
```

### Markdown export

Besides backups, the wiki can export itself as a zip of Markdown files (including all uploads) via the download button in the sidebar or `GET /api/export` — human-readable without a MyInfraWiki install. An export is not a backup: it can't be restored, and page history and the trash are not included.

---

## Tech stack

| Layer     | Technology                         |
|-----------|------------------------------------|
| Frontend  | React, TypeScript, TipTap v2       |
| Backend   | Node.js 24, Express, TypeScript    |
| Database  | SQLite (via `better-sqlite3`)      |
| Bundler   | Vite                               |
| Container | Docker (multi-stage build, amd64 + arm64) |

---

## Development

```bash
# Backend API on port 3001 (restarts on changes)
cd backend && npm install && npm run dev

# Frontend on port 3000, proxying /api to the backend
cd frontend && npm install && npm run dev

# Backend API tests and type checks
cd backend && npm test && npm run typecheck
```

GitHub Actions runs the type checks, the backend tests and a frontend build on every push and pull request (`ci.yml`). Dependabot opens weekly pull requests for npm packages, GitHub Actions and the Docker base image. Pushing a tag builds and publishes the image (`docker.yml`): `dev` for test builds, `YYYY.N` for releases (which also become `latest`).

Database schema changes are numbered migrations in `backend/src/db.ts`, tracked with SQLite's `PRAGMA user_version`; existing databases are upgraded automatically on startup.
