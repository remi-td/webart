'use strict';

// ── Shared utilities ──────────────────────────────────────────────────────

function copyUrl(elementId) {
  const text = document.getElementById(elementId).textContent.trim();
  const btn = document.querySelector(`[onclick="copyUrl('${elementId}')"]`);

  function flash() {
    if (!btn) return;
    const orig = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = orig; }, 1500);
  }

  // Modern clipboard API (requires HTTPS or localhost)
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(flash);
    return;
  }

  // Fallback for plain HTTP on remote hosts
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try { document.execCommand('copy'); flash(); } catch (_) {}
  document.body.removeChild(ta);
}

function resetForm() {
  location.reload();
}

// ── Drop zone ─────────────────────────────────────────────────────────────

class DropZone {
  constructor({ zoneEl, inputEl, listEl, onChange }) {
    this.zoneEl = zoneEl;
    this.inputEl = inputEl;
    this.listEl = listEl;
    this.onChange = onChange;
    this.files = [];
    this._bind();
  }

  _bind() {
    const zone = this.zoneEl;
    const input = this.inputEl;

    zone.addEventListener('dragover', e => {
      e.preventDefault();
      zone.classList.add('drag-over');
    });

    zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));

    zone.addEventListener('drop', e => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      this._handleDrop(e.dataTransfer);
    });

    input.addEventListener('change', () => {
      this._setFiles(Array.from(input.files));
    });
  }

  async _handleDrop(dataTransfer) {
    const items = Array.from(dataTransfer.items || []);
    if (items.length === 0) return;

    const files = [];

    const readEntry = (entry) => new Promise((resolve) => {
      if (entry.isFile) {
        entry.file(f => {
          // Preserve relative path via webkitRelativePath equivalent
          Object.defineProperty(f, 'webkitRelativePath', {
            value: entry.fullPath.replace(/^\//, ''),
            writable: false,
          });
          files.push(f);
          resolve();
        });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readAll = () => new Promise((res) => {
          const results = [];
          const read = () => {
            reader.readEntries(entries => {
              if (!entries.length) {
                res(results);
              } else {
                results.push(...entries);
                read();
              }
            });
          };
          read();
        });
        readAll().then(async entries => {
          for (const e of entries) await readEntry(e);
          resolve();
        });
      } else {
        resolve();
      }
    });

    for (const item of items) {
      if (item.kind === 'file') {
        const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
        if (entry) {
          await readEntry(entry);
        } else {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }

    this._setFiles(files);
  }

  _setFiles(files) {
    this.files = files;
    this._renderList();
    this.onChange(files);
  }

  _renderList() {
    const list = this.listEl;
    list.innerHTML = '';
    if (!this.files.length) return;
    for (const f of this.files) {
      const div = document.createElement('div');
      div.className = 'file-item';
      const relPath = f.webkitRelativePath || f.name;
      div.textContent = relPath;
      list.appendChild(div);
    }
  }
}

// ── Publish page ──────────────────────────────────────────────────────────

function initPublishPage() {
  const projectNameInput = document.getElementById('projectName');
  const checkBtn = document.getElementById('checkBtn');
  const nameStatus = document.getElementById('nameStatus');
  const publishBtn = document.getElementById('publishBtn');
  const publishLabel = document.getElementById('publishLabel');
  const spinner = document.getElementById('spinner');
  const errorBanner = document.getElementById('errorBanner');
  const progressWrap = document.getElementById('progressWrap');
  const progressBar = document.getElementById('progressBar');
  const successScreen = document.getElementById('successScreen');
  const uploadForm = document.getElementById('uploadForm');

  let selectedFiles = [];
  let nameAvailable = false;
  let checkTimeout = null;

  const dropZone = new DropZone({
    zoneEl: document.getElementById('dropZone'),
    inputEl: document.getElementById('fileInput'),
    listEl: document.getElementById('fileList'),
    onChange(files) {
      selectedFiles = files;
      updatePublishBtn();
    }
  });

  function updatePublishBtn() {
    publishBtn.disabled = !(nameAvailable && selectedFiles.length > 0);
  }

  async function checkName(name) {
    if (!name) {
      nameStatus.textContent = '';
      nameStatus.className = 'name-status';
      nameAvailable = false;
      updatePublishBtn();
      return;
    }

    const valid = /^[a-z0-9-]{3,50}$/.test(name);
    if (!valid) {
      nameStatus.textContent = '✗ Use 3-50 lowercase letters, numbers, or hyphens';
      nameStatus.className = 'name-status taken';
      nameAvailable = false;
      updatePublishBtn();
      return;
    }

    nameStatus.textContent = 'Checking…';
    nameStatus.className = 'name-status checking';

    try {
      const res = await fetch(`/api/check-name/${encodeURIComponent(name)}`);
      const data = await res.json();
      if (data.available) {
        nameStatus.textContent = '✓ Available';
        nameStatus.className = 'name-status available';
        nameAvailable = true;
      } else {
        nameStatus.textContent = '✗ Already taken';
        nameStatus.className = 'name-status taken';
        nameAvailable = false;
      }
    } catch {
      nameStatus.textContent = 'Could not check availability';
      nameStatus.className = 'name-status taken';
      nameAvailable = false;
    }
    updatePublishBtn();
  }

  projectNameInput.addEventListener('input', () => {
    projectNameInput.value = projectNameInput.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
    nameAvailable = false;
    updatePublishBtn();
    clearTimeout(checkTimeout);
    checkTimeout = setTimeout(() => checkName(projectNameInput.value), 400);
  });

  checkBtn.addEventListener('click', () => checkName(projectNameInput.value));

  publishBtn.addEventListener('click', async () => {
    const name = projectNameInput.value.toLowerCase().trim();
    if (!nameAvailable || selectedFiles.length === 0) return;

    setLoading(true);
    errorBanner.classList.remove('show');

    const form = new FormData();
    form.append('projectName', name);

    for (const file of selectedFiles) {
      const relPath = file.webkitRelativePath || file.name;
      // Strip leading folder component so root files land at top level
      const parts = relPath.split('/');
      const storePath = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
      form.append('files', file, storePath || file.name);
    }

    try {
      const res = await fetch('/api/publish', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();

      if (data.success) {
        document.getElementById('publicUrl').textContent = data.publicUrl;
        document.getElementById('ownerUrl').textContent = data.ownerUrl;
        uploadForm.classList.add('hide');
        successScreen.classList.add('show');
      } else {
        showError(data.error || 'Upload failed');
      }
    } catch (err) {
      showError('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  });

  function setLoading(on) {
    publishBtn.disabled = on;
    spinner.classList.toggle('show', on);
    publishLabel.textContent = on ? 'Publishing…' : 'Publish Site';
    progressWrap.classList.toggle('show', on);
    if (on) animateProgress();
  }

  function animateProgress() {
    let p = 0;
    progressBar.style.width = '0%';
    const iv = setInterval(() => {
      p = Math.min(p + Math.random() * 8, 90);
      progressBar.style.width = p + '%';
      if (p >= 90) clearInterval(iv);
    }, 200);
  }

  function showError(msg) {
    errorBanner.textContent = msg;
    errorBanner.classList.add('show');
    progressWrap.classList.remove('show');
  }
}

// ── Manage page ───────────────────────────────────────────────────────────

async function initManagePage() {
  // URL format: /manage/:token/:projectName
  const parts = location.pathname.split('/').filter(Boolean);
  // parts[0] = 'manage', parts[1] = token, parts[2] = projectName
  const token = parts[1];
  const projectName = parts[2];

  const invalidEl = document.getElementById('invalidToken');
  const manageContent = document.getElementById('manageContent');
  const metaInfo = document.getElementById('metaInfo');
  const publishBtn = document.getElementById('publishBtn');
  const publishLabel = document.getElementById('publishLabel');
  const spinner = document.getElementById('spinner');
  const errorBanner = document.getElementById('errorBanner');
  const progressWrap = document.getElementById('progressWrap');
  const progressBar = document.getElementById('progressBar');
  const successScreen = document.getElementById('successScreen');
  const uploadForm = document.getElementById('uploadForm');

  if (!token || !projectName) {
    invalidEl.style.display = 'block';
    return;
  }

  // Load project metadata
  try {
    const res = await fetch(`/api/project/${encodeURIComponent(projectName)}`);
    if (!res.ok) throw new Error('not found');
    const data = await res.json();

    document.getElementById('projectName').value = projectName;
    document.getElementById('metaName').textContent = projectName;
    document.getElementById('metaUpdated').textContent = new Date(data.updatedAt).toLocaleString();
    metaInfo.style.display = 'block';
    manageContent.style.display = 'block';
  } catch {
    invalidEl.style.display = 'block';
    return;
  }

  let selectedFiles = [];

  const dropZone = new DropZone({
    zoneEl: document.getElementById('dropZone'),
    inputEl: document.getElementById('fileInput'),
    listEl: document.getElementById('fileList'),
    onChange(files) {
      selectedFiles = files;
      publishBtn.disabled = files.length === 0;
    }
  });

  publishBtn.addEventListener('click', async () => {
    if (selectedFiles.length === 0) return;

    setLoading(true);
    errorBanner.classList.remove('show');

    const form = new FormData();
    form.append('projectName', projectName);

    for (const file of selectedFiles) {
      const relPath = file.webkitRelativePath || file.name;
      const parts = relPath.split('/');
      const storePath = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
      form.append('files', file, storePath || file.name);
    }

    try {
      const res = await fetch(`/api/update/${encodeURIComponent(token)}`, {
        method: 'POST',
        body: form,
      });
      const data = await res.json();

      if (data.success) {
        const base = location.origin;
        document.getElementById('publicUrl').textContent = `${base}/${projectName}/`;
        uploadForm.classList.add('hide');
        successScreen.classList.add('show');
      } else {
        showError(data.error || 'Update failed');
      }
    } catch {
      showError('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  });

  function setLoading(on) {
    publishBtn.disabled = on;
    spinner.classList.toggle('show', on);
    publishLabel.textContent = on ? 'Updating…' : 'Update Site';
    progressWrap.classList.toggle('show', on);
    if (on) animateProgress();
  }

  function animateProgress() {
    let p = 0;
    progressBar.style.width = '0%';
    const iv = setInterval(() => {
      p = Math.min(p + Math.random() * 8, 90);
      progressBar.style.width = p + '%';
      if (p >= 90) clearInterval(iv);
    }, 200);
  }

  function showError(msg) {
    errorBanner.textContent = msg;
    errorBanner.classList.add('show');
    progressWrap.classList.remove('show');
  }
}

// ── Entry point ───────────────────────────────────────────────────────────

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

function init() {
  if (window.MANAGE_MODE) {
    initManagePage();
  } else {
    initPublishPage();
  }
}
