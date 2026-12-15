const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const STORAGE_ROOT = process.env.VERCEL
  ? path.join('/tmp', 'storage')
  : path.join(__dirname, 'storage');

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.jpg', '.jpeg']);

const DEFAULT_STRUCTURE = {
  'bucket-akademik': ['Mahasiswa', 'Nilai', 'KRS', 'Transkrip'],
  'bucket-dosen': ['Dosen', 'RPS', 'Materi'],
  'bucket-materi': ['Kuliah', 'Praktikum', 'Referensi'],
  'bucket-administrasi': ['SK', 'Umum', 'Keuangan'],
  'bucket-arsip': ['Semester', 'Mahasiswa', 'Administrasi']
};

function sanitizeSegment(raw) {
  return String(raw || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_');
}

function normalizeRelPath(relPath) {
  return String(relPath || '')
    .split('/')
    .map(sanitizeSegment)
    .filter(Boolean)
    .join('/');
}

function initStorage() {
  if (!fs.existsSync(STORAGE_ROOT)) {
    fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  }

  for (const [bucketName, folders] of Object.entries(DEFAULT_STRUCTURE)) {
    const bucketPath = path.join(STORAGE_ROOT, bucketName);
    if (!fs.existsSync(bucketPath)) {
      fs.mkdirSync(bucketPath, { recursive: true });
    }
    for (const folderName of folders) {
      const folderPath = path.join(bucketPath, folderName);
      if (!fs.existsSync(folderPath)) {
        fs.mkdirSync(folderPath, { recursive: true });
      }
    }
  }
}

function getBucketSize(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const item of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, item.name);
    if (item.isDirectory()) total += getBucketSize(full);
    else if (item.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function listDirectory(dirPath, bucketName, relFolder) {
  const folders = [];
  const files = [];
  let totalBytes = 0;

  for (const item of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, item.name);
    if (item.isDirectory()) {
      const childRel = relFolder ? `${relFolder}/${item.name}` : item.name;
      folders.push({ name: item.name, path: childRel });
    } else if (item.isFile()) {
      const stat = fs.statSync(full);
      totalBytes += stat.size;
      const encodedParts = [
        encodeURIComponent(bucketName),
        ...(relFolder ? relFolder.split('/').map(encodeURIComponent) : []),
        encodeURIComponent(item.name)
      ];
      files.push({
        name: item.name,
        size: stat.size,
        folder: relFolder || '',
        modifiedAt: stat.mtime,
        url: `/files/${encodedParts.join('/')}`
      });
    }
  }

  return { folders, files, totalBytes };
}

function searchRecursive(dirPath, bucketName, relFolder, keyword, matches) {
  if (!fs.existsSync(dirPath)) return;
  for (const item of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, item.name);
    const childRel = relFolder ? `${relFolder}/${item.name}` : item.name;
    if (item.isDirectory()) {
      searchRecursive(full, bucketName, childRel, keyword, matches);
    } else if (item.isFile() && item.name.toLowerCase().includes(keyword)) {
      const stat = fs.statSync(full);
      const encodedParts = [
        encodeURIComponent(bucketName),
        ...(relFolder ? relFolder.split('/').map(encodeURIComponent) : []),
        encodeURIComponent(item.name)
      ];
      matches.push({
        bucket: bucketName,
        folder: relFolder || '(root)',
        name: item.name,
        size: stat.size,
        url: `/files/${encodedParts.join('/')}`
      });
    }
  }
}

initStorage();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/files', express.static(STORAGE_ROOT));

app.get('/api/buckets', (req, res) => {
  const dirs = fs
    .readdirSync(STORAGE_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory());

  let totalBytes = 0;
  const buckets = dirs.map((d) => {
    const size = getBucketSize(path.join(STORAGE_ROOT, d.name));
    totalBytes += size;
    return { name: d.name, size };
  });

  res.json({ buckets, totalBytes });
});

app.post('/api/buckets', (req, res) => {
  const name = sanitizeSegment(req.body.name);
  if (!name) return res.status(400).json({ error: 'Nama bucket tidak boleh kosong.' });

  const target = path.join(STORAGE_ROOT, name);
  if (fs.existsSync(target)) return res.status(409).json({ error: 'Bucket sudah ada.' });

  fs.mkdirSync(target, { recursive: true });
  res.status(201).json({ name });
});

app.delete('/api/buckets/:bucket', (req, res) => {
  const bucket = sanitizeSegment(req.params.bucket);
  const target = path.join(STORAGE_ROOT, bucket);
  if (!fs.existsSync(target)) return res.status(404).json({ error: 'Bucket tidak ditemukan.' });

  fs.rmSync(target, { recursive: true, force: true });
  res.json({ deleted: bucket });
});

app.get('/api/buckets/:bucket/contents', (req, res) => {
  const bucket = sanitizeSegment(req.params.bucket);
  const relFolder = normalizeRelPath(req.query.folder);
  const bucketPath = path.join(STORAGE_ROOT, bucket);

  if (!fs.existsSync(bucketPath)) return res.status(404).json({ error: 'Bucket tidak ditemukan.' });

  const resolvedTarget = path.resolve(bucketPath, relFolder);
  if (!resolvedTarget.startsWith(path.resolve(bucketPath))) {
    return res.status(400).json({ error: 'Jalur folder tidak valid.' });
  }
  if (!fs.existsSync(resolvedTarget)) {
    return res.status(404).json({ error: 'Folder tidak ditemukan.' });
  }

  const data = listDirectory(resolvedTarget, bucket, relFolder);
  res.json({ bucket, folder: relFolder, ...data });
});

app.post('/api/buckets/:bucket/folders', (req, res) => {
  const bucket = sanitizeSegment(req.params.bucket);
  const parentFolder = normalizeRelPath(req.body.parentFolder);
  const folderName = sanitizeSegment(req.body.folderName);

  if (!folderName) return res.status(400).json({ error: 'Nama folder wajib diisi.' });

  const bucketPath = path.join(STORAGE_ROOT, bucket);
  if (!fs.existsSync(bucketPath)) return res.status(404).json({ error: 'Bucket tidak ditemukan.' });

  const newFolderPath = path.resolve(bucketPath, parentFolder, folderName);
  if (!newFolderPath.startsWith(path.resolve(bucketPath))) {
    return res.status(400).json({ error: 'Jalur folder tidak valid.' });
  }
  if (fs.existsSync(newFolderPath)) {
    return res.status(409).json({ error: 'Folder sudah ada.' });
  }

  fs.mkdirSync(newFolderPath, { recursive: true });
  res.status(201).json({ folder: folderName });
});

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const bucket = sanitizeSegment(req.params.bucket);
      const relFolder = normalizeRelPath(req.body.folder);
      const dest = path.resolve(STORAGE_ROOT, bucket, relFolder);
      if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
      cb(null, dest);
    },
    filename: (req, file, cb) => {
      cb(null, sanitizeSegment(file.originalname));
    }
  }),
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error('Format file harus PDF, DOCX, XLSX, atau JPG.'));
    }
    cb(null, true);
  }
});

app.post('/api/buckets/:bucket/upload', upload.array('files'), (req, res) => {
  res.json({
    uploaded: (req.files || []).map((f) => f.filename)
  });
});

app.get('/api/search', (req, res) => {
  const keyword = String(req.query.q || '').trim().toLowerCase();
  if (!keyword) return res.json({ query: '', results: [] });

  const matches = [];
  const buckets = fs
    .readdirSync(STORAGE_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory());

  for (const b of buckets) {
    searchRecursive(path.join(STORAGE_ROOT, b.name), b.name, '', keyword, matches);
  }

  res.json({ query: keyword, results: matches });
});

app.use((err, req, res, next) => {
  res.status(400).json({ error: err.message || 'Permintaan tidak dapat diproses.' });
});

app.listen(PORT, () => {
  console.log(`Server Bucket Storage aktif di http://localhost:${PORT}`);
});