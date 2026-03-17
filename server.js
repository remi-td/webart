'use strict';

const express = require('express');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || `localhost:${PORT}`;
const MAX_UPLOAD_SIZE = parseInt(process.env.MAX_UPLOAD_SIZE || '104857600', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const RATE_LIMIT_UPLOADS = parseInt(process.env.RATE_LIMIT_UPLOADS || '10', 10);
const RATE_LIMIT_CHECKS = parseInt(process.env.RATE_LIMIT_CHECKS || '100', 10);

const SITES_DIR = path.join(DATA_DIR, 'sites');
const METADATA_DIR = path.join(DATA_DIR, 'metadata');
const PROJECTS_FILE = path.join(METADATA_DIR, 'projects.json');

const ALLOWED_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.jpg', '.jpeg', '.png', '.gif',
  '.svg', '.webp', '.woff', '.woff2', '.ttf', '.json', '.ico',
  '.txt', '.xml', '.mp4', '.webm', '.pdf'
]);

const PROJECT_NAME_RE = /^[a-z0-9-]{3,50}$/;

// Ensure data directories exist
[SITES_DIR, METADATA_DIR].forEach(dir => {
  fs.mkdirSync(dir, { recursive: true });
});

// Initialize projects file
if (!fs.existsSync(PROJECTS_FILE)) {
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify({}), 'utf8');
}

// ── Helpers ────────────────────────────────────────────────────────────────

function readProjects() {
  try {
    return JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeProjects(projects) {
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2), 'utf8');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function safeTimingEqual(a, b) {
  if (a.length !== b.length) {
    // Still do a comparison to avoid timing differences
    crypto.timingSafeEqual(Buffer.alloc(32), Buffer.alloc(32));
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function sanitizeFilename(filename) {
  // Remove any path components, keep only the basename
  const base = path.basename(filename);
  // Remove null bytes and other dangerous characters
  return base.replace(/[^\w\s.\-]/g, '_').replace(/\.{2,}/g, '_');
}

function sanitizeRelativePath(relPath) {
  // Normalize and ensure it doesn't escape the target dir
  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  // Split and sanitize each component
  const parts = normalized.split(path.sep).map(part => {
    if (part === '.' || part === '..') return '_';
    return part.replace(/[^\w\s.\-]/g, '_');
  });
  return parts.join(path.sep);
}

function deleteDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return;
  fs.rmSync(dirPath, { recursive: true, force: true });
}

function baseUrl(req) {
  const proto = process.env.PROTO
    || (req && req.headers['x-forwarded-proto'])
    || 'http';
  const host = process.env.HOST
    || (req && req.headers['host'])
    || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

// ── Multer setup ───────────────────────────────────────────────────────────

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_SIZE },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error(`File type not allowed: ${ext}`));
    }
    cb(null, true);
  }
});

// ── Rate limiters ──────────────────────────────────────────────────────────

const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: RATE_LIMIT_UPLOADS,
  message: { success: false, error: 'Too many uploads. Try again later.' }
});

const checkLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: RATE_LIMIT_CHECKS,
  message: { available: false, error: 'Too many requests. Try again later.' }
});

// ── Middleware ─────────────────────────────────────────────────────────────

app.use(express.json());

// Serve frontend static files
app.use(express.static(path.join(__dirname, 'public')));

// Serve uploaded sites: GET /:projectName/*
app.use('/:projectName', (req, res, next) => {
  const projectName = req.params.projectName;

  // Skip API and manage routes
  if (projectName === 'api' || projectName === 'manage') return next();

  if (!PROJECT_NAME_RE.test(projectName)) return next();

  const projects = readProjects();
  if (!projects[projectName]) return next();

  const siteDir = path.join(SITES_DIR, projectName);
  express.static(siteDir, { index: 'index.html' })(req, res, next);
});

// ── API Routes ─────────────────────────────────────────────────────────────

// GET /api/check-name/:name
app.get('/api/check-name/:name', checkLimiter, (req, res) => {
  const name = req.params.name.toLowerCase();
  if (!PROJECT_NAME_RE.test(name)) {
    return res.json({ available: false, error: 'Invalid project name. Use 3-50 lowercase alphanumeric characters or hyphens.' });
  }
  const projects = readProjects();
  res.json({ available: !projects[name] });
});

// POST /api/publish
app.post('/api/publish', uploadLimiter, upload.array('files'), (req, res) => {
  try {
    const projectName = (req.body.projectName || '').toLowerCase().trim();

    if (!PROJECT_NAME_RE.test(projectName)) {
      return res.status(400).json({ success: false, error: 'Invalid project name. Use 3-50 lowercase alphanumeric characters or hyphens.' });
    }

    const projects = readProjects();
    if (projects[projectName]) {
      return res.status(409).json({ success: false, error: 'Project name already exists.' });
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded.' });
    }

    const savedFiles = saveFiles(req.files, req.body, projectName);
    if (!savedFiles.hasIndex) {
      return res.status(400).json({ success: false, error: 'Project must contain an index.html file.' });
    }

    // Generate and store token
    const token = uuidv4();
    const tokenHash = hashToken(token);
    const now = new Date().toISOString();

    projects[projectName] = { tokenHash, createdAt: now, updatedAt: now };
    writeProjects(projects);

    const base = baseUrl(req);
    res.json({
      success: true,
      publicUrl: `${base}/${projectName}/`,
      ownerUrl: `${base}/manage/${token}/${projectName}`,
      token
    });
  } catch (err) {
    handleUploadError(err, res);
  }
});

// POST /api/update/:token
app.post('/api/update/:token', uploadLimiter, upload.array('files'), (req, res) => {
  try {
    const { token } = req.params;
    const projectName = (req.body.projectName || '').toLowerCase().trim();

    if (!PROJECT_NAME_RE.test(projectName)) {
      return res.status(400).json({ success: false, error: 'Invalid project name.' });
    }

    const projects = readProjects();
    if (!projects[projectName]) {
      return res.status(404).json({ success: false, error: 'Project not found.' });
    }

    const tokenHash = hashToken(token);
    if (!safeTimingEqual(tokenHash, projects[projectName].tokenHash)) {
      return res.status(403).json({ success: false, error: 'Invalid token.' });
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded.' });
    }

    // Delete old site files
    deleteDirectory(path.join(SITES_DIR, projectName));

    const savedFiles = saveFiles(req.files, req.body, projectName);
    if (!savedFiles.hasIndex) {
      // Roll back — no files after failed update, let user retry
      return res.status(400).json({ success: false, error: 'Project must contain an index.html file.' });
    }

    projects[projectName].updatedAt = new Date().toISOString();
    writeProjects(projects);

    res.json({ success: true, message: 'Project updated successfully.' });
  } catch (err) {
    handleUploadError(err, res);
  }
});

// GET /api/project/:name — metadata (for manage page)
app.get('/api/project/:name', (req, res) => {
  const name = req.params.name.toLowerCase();
  const projects = readProjects();
  if (!projects[name]) return res.status(404).json({ error: 'Project not found.' });
  const { createdAt, updatedAt } = projects[name];
  res.json({ name, createdAt, updatedAt });
});

// Serve manage.html for /manage/* routes
app.get('/manage/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'manage.html'));
});

// ── File saving ────────────────────────────────────────────────────────────

function saveFiles(files, body, projectName) {
  const siteDir = path.join(SITES_DIR, projectName);
  fs.mkdirSync(siteDir, { recursive: true });

  // If there's a single .html file and no index.html among uploads, treat it as index.html
  const hasExplicitIndex = files.some(f => {
    const rel = sanitizeRelativePath(f.originalname);
    return rel === 'index.html';
  });
  const singleHtml = !hasExplicitIndex && files.length === 1 &&
    path.extname(files[0].originalname).toLowerCase() === '.html';

  let hasIndex = false;

  for (const file of files) {
    let relativePath = file.originalname;

    // Sanitize path
    relativePath = sanitizeRelativePath(relativePath);

    if (!relativePath || relativePath === '') {
      relativePath = sanitizeFilename(file.originalname);
    }

    // Single .html file → serve it as index.html
    if (singleHtml) relativePath = 'index.html';

    const destPath = path.join(siteDir, relativePath);

    // Ensure destination is within siteDir (double-check)
    if (!destPath.startsWith(siteDir + path.sep) && destPath !== siteDir) {
      continue; // Skip unsafe paths
    }

    // Create parent directories
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, file.buffer);

    if (relativePath === 'index.html' || relativePath.endsWith(`${path.sep}index.html`)) {
      if (relativePath === 'index.html') hasIndex = true;
    }
  }

  // Also check if index.html exists at root after writing
  if (fs.existsSync(path.join(siteDir, 'index.html'))) {
    hasIndex = true;
  }

  return { hasIndex };
}

function handleUploadError(err, res) {
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ success: false, error: 'File too large. Maximum size is 100MB.' });
  }
  if (err.code === 'ENOSPC') {
    return res.status(507).json({ success: false, error: 'Insufficient storage.' });
  }
  console.error(err);
  res.status(500).json({ success: false, error: 'Internal server error.' });
}

// ── Start server ───────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`Webart running at http://localhost:${PORT}`);
});
