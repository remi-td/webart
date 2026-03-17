# Site Publisher

A self-hosted platform to publish static HTML sites with a drag-and-drop interface.
No accounts required — upload a file, get a shareable URL in seconds.

---

## Quick start

### Option A — Node.js (development)

**Prerequisites:** Node.js 18+

```bash
# 1. Install dependencies
npm install

# 2. Start the server
node server.js

# 3. Open your browser
open http://localhost:8080
```

### Option B — Docker (recommended for production)

**Prerequisites:** Docker + Docker Compose

```bash
# 1. Build and start
docker-compose up --build -d

# 2. Open your browser
open http://localhost:8080

# Stop the service
docker-compose down
```

> Sites are persisted in `./data/` on your host machine and survive container restarts.

---

## User guide

### Publishing a new site

1. Open `http://localhost:8080`
2. Enter a **project name** (3–50 characters, lowercase letters, numbers and hyphens only — e.g. `my-demo`)
3. Click **Check** to confirm the name is available
4. Drag and drop your files into the drop zone, or click it to browse:
   - **Single `.html` file** — automatically served as the site root
   - **Folder with `index.html`** — full structure is preserved (CSS, JS, images, etc.)
5. Click **Publish site**

On success you receive two URLs:

| URL | Purpose |
|-----|---------|
| **Public URL** `http://localhost:8080/my-demo/` | Share with anyone — no authentication needed |
| **Owner URL** `http://localhost:8080/manage/<token>/my-demo` | Save this privately — required to update your site |

> ⚠️ The owner URL is shown only once. Store it somewhere safe (a password manager, notes app, etc.).

---

### Updating an existing site

1. Open your **Owner URL** (e.g. `http://localhost:8080/manage/<token>/my-demo`)
2. The project name is pre-filled and locked
3. Drop your updated files into the drop zone
4. Click **Update site**

All previous files are replaced and the public URL continues to work immediately.

---

### File support

| Type | Extensions |
|------|-----------|
| Web | `.html` `.css` `.js` |
| Images | `.jpg` `.jpeg` `.png` `.gif` `.svg` `.webp` |
| Fonts | `.woff` `.woff2` `.ttf` |
| Data / config | `.json` `.xml` `.txt` |
| Media | `.mp4` `.webm` `.pdf` |
| Other | `.ico` |

**Limits:**
- Maximum total upload size: **100 MB** per project
- Every project must contain at least one `.html` file
- A single `.html` file is treated as `index.html` automatically

---

## Configuration

Copy `.env.example` to `.env` (or set environment variables directly) before starting:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8080` | Port the server listens on |
| `HOST` | `localhost:8080` | Hostname used when generating public URLs |
| `PROTO` | `http` | Protocol prefix (`http` or `https`) |
| `MAX_UPLOAD_SIZE` | `104857600` | Maximum upload size in bytes (100 MB) |
| `DATA_DIR` | `./data` | Directory where sites and metadata are stored |
| `RATE_LIMIT_UPLOADS` | `10` | Maximum uploads per IP per hour |
| `RATE_LIMIT_CHECKS` | `100` | Maximum name-availability checks per IP per hour |

### Exposing to a network / production server

Change `HOST` and `PROTO` to match your actual domain:

```yaml
# docker-compose.yml
environment:
  - HOST=sites.example.com
  - PROTO=https
```

---

## Data storage

All data lives inside `./data/`:

```
data/
  sites/
    my-demo/          ← one folder per project
      index.html
      style.css
      assets/
        logo.png
  metadata/
    projects.json     ← project registry (names + hashed tokens + timestamps)
```

**Backup:** copy the entire `data/` folder.
**Restore:** paste it back and restart the server.

---

## API reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/check-name/:name` | Check if a project name is available |
| `POST` | `/api/publish` | Create a new project (multipart/form-data) |
| `POST` | `/api/update/:token` | Update an existing project |
| `GET` | `/:projectName/` | Serve a published site |
| `GET` | `/manage/:token/:projectName` | Owner update page |

### `POST /api/publish`

```bash
curl -X POST http://localhost:8080/api/publish \
  -F "projectName=my-demo" \
  -F "files=@index.html"
```

```json
{
  "success": true,
  "publicUrl": "http://localhost:8080/my-demo/",
  "ownerUrl": "http://localhost:8080/manage/550e8400-e29b-41d4-a716-446655440000/my-demo",
  "token": "550e8400-e29b-41d4-a716-446655440000"
}
```

### `POST /api/update/:token`

```bash
curl -X POST http://localhost:8080/api/update/550e8400-e29b-41d4-a716-446655440000 \
  -F "projectName=my-demo" \
  -F "files=@index.html"
```

---

## Security

- **Tokens** are UUID v4 (128-bit cryptographically random), stored as SHA-256 hashes — never in plaintext
- **Token validation** uses constant-time comparison to prevent timing attacks
- **Filenames** are sanitised to block path traversal (`../`, absolute paths)
- **File types** are validated against an allowlist (no executable uploads)
- **Rate limiting** on both uploads and name checks per IP
