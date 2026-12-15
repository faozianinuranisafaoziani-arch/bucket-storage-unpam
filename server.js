const express = require('express');
const multer = require('multer');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'bucket-storage-files';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.');
}

const supabase = createClient(SUPABASE_URL || '', SUPABASE_SERVICE_ROLE_KEY || '', {
  auth: { persistSession: false }
});

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.jpg', '.jpeg']);
const KEEPER_FILE = '.keep';

const DEFAULT_STRUCTURE = {
  'bucket-akademik': ['Mahasiswa', 'Nilai', 'KRS', 'Transkrip'],
  'bucket-dosen': ['Dosen', 'RPS', 'Materi'],
  'bucket-materi': ['Kuliah', 'Praktikum', 'Referensi'],
  'bucket-administrasi': ['SK', 'Umum', 'Keuangan'],
  'bucket-arsip': ['Semester', 'Mahasiswa', 'Administrasi']
};

let defaultSeeded = false;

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

function storage() {
  return supabase.storage.from(SUPABASE_BUCKET);
}

async function putKeeper(prefixPath) {
  const cleanPrefix = normalizeRelPath(prefixPath);
  const key = cleanPrefix ? `${cleanPrefix}/${KEEPER_FILE}` : KEEPER_FILE;
  const { error } = await storage().upload(key, Buffer.from(''), {
    contentType: 'application/octet-stream',
    upsert: true
  });
  if (error) throw new Error(error.message);
}

async function listPage(prefix, limit = 1000, offset = 0) {
  const { data, error } = await storage().list(prefix || '', {
    limit,
    offset,
    sortBy: { column: 'name', order: 'asc' }
  });
  if (error) throw new Error(error.message);
  return data || [];
}

async function listAllEntries(prefix) {
  const all = [];
  let offset = 0;
  const limit = 1000;
  while (true) {
    const batch = await listPage(prefix, limit, offset);
    all.push(...batch);
    if (batch.length < limit) break;
    offset += limit;
  }
  return all;
}

async function bucketExists(bucketName) {
  const clean = sanitizeSegment(bucketName);
  if (!clean) return false;
  const rootEntries = await listPage('', 1000, 0);
  return rootEntries.some((item) => item.name === clean && !item.id);
}

async function folderExists(bucketName, relFolder) {
  const cleanBucket = sanitizeSegment(bucketName);
  const cleanFolder = normalizeRelPath(relFolder);
  if (!cleanFolder) return bucketExists(cleanBucket);

  const parts = cleanFolder.split('/');
  const parentParts = parts.slice(0, -1);
  const targetName = parts[parts.length - 1];
  const parentPrefix = parentParts.length
    ? `${cleanBucket}/${parentParts.join('/')}`
    : cleanBucket;

  const entries = await listAllEntries(parentPrefix);
  return entries.some((item) => item.name === targetName && !item.id);
}

async function collectAllObjectKeys(prefix) {
  const keys = [];
  const entries = await listAllEntries(prefix);

  await Promise.all(
    entries.map(async (item) => {
      if (!item.id) {
        const childPrefix = prefix ? `${prefix}/${item.name}` : item.name;
        const nested = await collectAllObjectKeys(childPrefix);
        keys.push(...nested);
      } else {
        const fullKey = prefix ? `${prefix}/${item.name}` : item.name;
        keys.push(fullKey);
      }
    })
  );
  return keys;
}

async function getPrefixSize(prefix) {
  const entries = await listAllEntries(prefix);
  const sizes = await Promise.all(
    entries.map(async (item) => {
      if (!item.id) {
        const childPrefix = prefix ? `${prefix}/${item.name}` : item.name;
        return getPrefixSize(childPrefix);
      }
      if (item.name !== KEEPER_FILE) {
        return Number(item.metadata?.size || 0);
      }
      return 0;
    })
  );
  return sizes.reduce((acc, s) => acc + s, 0);
}

function parseEntriesToDirectory(entries, cleanBucket, cleanFolder) {
  const folders = [];
  const files = [];
  let totalBytes = 0;

  for (const item of entries) {
    if (!item.id) {
      const childRel = cleanFolder ? `${cleanFolder}/${item.name}` : item.name;
      folders.push({ name: item.name, path: childRel });
    } else if (item.name !== KEEPER_FILE) {
      const size = Number(item.metadata?.size || 0);
      totalBytes += size;
      const encodedParts = [
        encodeURIComponent(cleanBucket),
        ...(cleanFolder ? cleanFolder.split('/').map(encodeURIComponent) : []),
        encodeURIComponent(item.name)
      ];
      files.push({
        name: item.name,
        size,
        folder: cleanFolder || '',
        modifiedAt: item.updated_at || item.created_at || null,
        url: `/files/${encodedParts.join('/')}`
      });
    }
  }

  return { folders, files, totalBytes };
}

async function searchRecursive(prefix, bucketName, relFolder, keyword, matches) {
  const entries = await listAllEntries(prefix);
  const subPromises = [];

  for (const item of entries) {
    const childRel = relFolder ? `${relFolder}/${item.name}` : item.name;
    if (!item.id) {
      subPromises.push(
        searchRecursive(`${prefix}/${item.name}`, bucketName, childRel, keyword, matches)
      );
    } else if (item.name !== KEEPER_FILE && item.name.toLowerCase().includes(keyword)) {
      const parts = childRel.split('/');
      const fileName = parts[parts.length - 1];
      const folderPart = parts.slice(0, -1).join('/');
      const encodedParts = [
        encodeURIComponent(bucketName),
        ...childRel.split('/').map(encodeURIComponent)
      ];
      matches.push({
        bucket: bucketName,
        folder: folderPart || '(root)',
        name: fileName,
        size: Number(item.metadata?.size || 0),
        url: `/files/${encodedParts.join('/')}`
      });
    }
  }

  await Promise.all(subPromises);
}

async function ensureDefaultStructure() {
  if (defaultSeeded || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return;
  defaultSeeded = true;

  try {
    const rootEntries = await listAllEntries('');
    const existingBuckets = new Set(rootEntries.filter((i) => !i.id).map((i) => i.name));

    await Promise.all(
      Object.entries(DEFAULT_STRUCTURE).map(async ([bucketName, folders]) => {
        const cleanBucket = sanitizeSegment(bucketName);
        if (!existingBuckets.has(cleanBucket)) {
          await putKeeper(cleanBucket);
        }
        const subEntries = await listAllEntries(cleanBucket);
        const existingFolders = new Set(subEntries.filter((i) => !i.id).map((i) => i.name));

        await Promise.all(
          folders.map(async (folderName) => {
            const cleanFolder = sanitizeSegment(folderName);
            if (!existingFolders.has(cleanFolder)) {
              await putKeeper(`${cleanBucket}/${cleanFolder}`);
            }
          })
        );
      })
    );
  } catch (err) {
    defaultSeeded = false;
    throw err;
  }
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/files/*', async (req, res, next) => {
  try {
    const rawWildcard = req.params[0] || '';
    const segments = rawWildcard
      .split('/')
      .map((s) => sanitizeSegment(decodeURIComponent(s)))
      .filter(Boolean);

    if (segments.length < 2) {
      return res.status(400).json({ error: 'Jalur file tidak valid.' });
    }

    const objectKey = segments.join('/');
    const { data, error } = await storage().download(objectKey);
    if (error || !data) {
      return res.status(404).json({ error: 'File tidak ditemukan.' });
    }

    const arrayBuffer = await data.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (data.type) res.type(data.type);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

app.get('/api/buckets', async (req, res, next) => {
  try {
    await ensureDefaultStructure();
    const rootEntries = await listAllEntries('');
    const bucketDirs = rootEntries.filter((d) => !d.id);

    const buckets = await Promise.all(
      bucketDirs.map(async (d) => {
        const size = await getPrefixSize(d.name);
        return { name: d.name, size };
      })
    );

    const totalBytes = buckets.reduce((acc, b) => acc + b.size, 0);
    res.json({ buckets, totalBytes });
  } catch (err) {
    next(err);
  }
});

app.post('/api/buckets', async (req, res, next) => {
  try {
    const name = sanitizeSegment(req.body.name);
    if (!name) return res.status(400).json({ error: 'Nama bucket tidak boleh kosong.' });

    if (await bucketExists(name)) {
      return res.status(409).json({ error: 'Bucket sudah ada.' });
    }

    await putKeeper(name);
    res.status(201).json({ name });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/buckets/:bucket', async (req, res, next) => {
  try {
    const bucket = sanitizeSegment(req.params.bucket);
    if (!(await bucketExists(bucket))) {
      return res.status(404).json({ error: 'Bucket tidak ditemukan.' });
    }

    const keys = await collectAllObjectKeys(bucket);
    if (keys.length > 0) {
      const { error } = await storage().remove(keys);
      if (error) return res.status(500).json({ error: error.message });
    }

    res.json({ deleted: bucket });
  } catch (err) {
    next(err);
  }
});

app.get('/api/buckets/:bucket/contents', async (req, res, next) => {
  try {
    const bucket = sanitizeSegment(req.params.bucket);
    const relFolder = normalizeRelPath(req.query.folder);
    const prefix = relFolder ? `${bucket}/${relFolder}` : bucket;

    const entries = await listAllEntries(prefix);

    if (entries.length === 0) {
      if (relFolder) {
        if (!(await folderExists(bucket, relFolder))) {
          return res.status(404).json({ error: 'Folder tidak ditemukan.' });
        }
      } else if (!(await bucketExists(bucket))) {
        return res.status(404).json({ error: 'Bucket tidak ditemukan.' });
      }
    }

    const data = parseEntriesToDirectory(entries, bucket, relFolder);
    res.json({ bucket, folder: relFolder, ...data });
  } catch (err) {
    next(err);
  }
});

app.post('/api/buckets/:bucket/folders', async (req, res, next) => {
  try {
    const bucket = sanitizeSegment(req.params.bucket);
    const parentFolder = normalizeRelPath(req.body.parentFolder);
    const folderName = sanitizeSegment(req.body.folderName);

    if (!folderName) return res.status(400).json({ error: 'Nama folder wajib diisi.' });
    if (!bucket) return res.status(400).json({ error: 'Nama bucket tidak valid.' });

    const parentPrefix = parentFolder ? `${bucket}/${parentFolder}` : bucket;
    const siblingEntries = await listAllEntries(parentPrefix);

    if (siblingEntries.length === 0) {
      const exists = parentFolder
        ? await folderExists(bucket, parentFolder)
        : await bucketExists(bucket);
      if (!exists) {
        return res.status(404).json({
          error: parentFolder ? 'Folder induk tidak ditemukan.' : 'Bucket tidak ditemukan.'
        });
      }
    }

    if (siblingEntries.some((item) => item.name === folderName && !item.id)) {
      return res.status(409).json({ error: 'Folder sudah ada.' });
    }

    await putKeeper(`${parentPrefix}/${folderName}`);
    res.status(201).json({ folder: folderName });
  } catch (err) {
    next(err);
  }
});

const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error('Format file harus PDF, DOCX, XLSX, atau JPG.'));
    }
    cb(null, true);
  }
});

app.post('/api/buckets/:bucket/upload', upload.array('files'), async (req, res, next) => {
  try {
    const bucket = sanitizeSegment(req.params.bucket);
    const relFolder = normalizeRelPath(req.body.folder);

    if (!bucket) {
      return res.status(400).json({ error: 'Nama bucket tidak valid.' });
    }

    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ error: 'Pilih minimal satu file untuk diunggah.' });
    }

    const prefix = relFolder ? `${bucket}/${relFolder}` : bucket;

    const uploadedNames = await Promise.all(
      files.map(async (file) => {
        const safeName = sanitizeSegment(file.originalname);
        const objectKey = `${prefix}/${safeName}`;
        const { error } = await storage().upload(objectKey, file.buffer, {
          contentType: file.mimetype || 'application/octet-stream',
          upsert: true
        });
        if (error) throw new Error(error.message);
        return safeName;
      })
    );

    res.json({ uploaded: uploadedNames });
  } catch (err) {
    next(err);
  }
});

app.get('/api/search', async (req, res, next) => {
  try {
    const keyword = String(req.query.q || '').trim().toLowerCase();
    if (!keyword) return res.json({ query: '', results: [] });

    const matches = [];
    const rootEntries = await listAllEntries('');
    const bucketDirs = rootEntries.filter((d) => !d.id);

    await Promise.all(
      bucketDirs.map((b) => searchRecursive(b.name, b.name, '', keyword, matches))
    );

    res.json({ query: keyword, results: matches });
  } catch (err) {
    next(err);
  }
});

app.use((err, req, res, next) => {
  res.status(400).json({ error: err.message || 'Permintaan tidak dapat diproses.' });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server Bucket Storage aktif di http://localhost:${PORT}`);
  });
}

module.exports = app;